import { createHash } from "node:crypto";

import { TRPCError } from "@trpc/server";
import type { Database } from "@vehicle-monitoring/db";
import { incidents, otaApprovals, otaRollouts } from "@vehicle-monitoring/db/schema/voc";
import {
  APPROVAL_ROLES,
  approvalRoleSchema,
  CANARY_PERCENT,
  canaryHealthSchema,
  canarySize,
  checkFlashPreconditions,
  districtCellSchema,
  districtFleet,
  evaluateCanary,
  missingApprovals,
  OTA_TARGET_VERSION,
  RELEASE_MANIFEST,
  vehicleMotionSchema,
} from "@vehicle-monitoring/voc-core";
import { and, asc, desc, eq } from "drizzle-orm";
import { z } from "zod";

import { demoProcedure, isUniqueViolation, requireVehicle, vehicleProcedure } from "../demo";
import { router } from "../index";

const MANIFEST_SHA256 = createHash("sha256").update(JSON.stringify(RELEASE_MANIFEST)).digest("hex");

const currentApprovals = (db: Pick<Database, "select">, demoSessionId: string) =>
  db
    .select({
      role: otaApprovals.role,
      approver: otaApprovals.approver,
      createdAt: otaApprovals.createdAt,
    })
    .from(otaApprovals)
    .where(
      and(
        eq(otaApprovals.demoSessionId, demoSessionId),
        eq(otaApprovals.manifestSha256, MANIFEST_SHA256),
      ),
    )
    .orderBy(asc(otaApprovals.createdAt));

export const otaRouter = router({
  /** The release under review, its content digest, and who has signed it off. */
  governance: demoProcedure.query(async ({ ctx, input }) => ({
    manifest: RELEASE_MANIFEST,
    manifestSha256: MANIFEST_SHA256,
    approvals: await currentApprovals(ctx.db, input.demoSessionId),
  })),

  /** Two people must sign: one name cannot cover both roles. */
  approveRelease: demoProcedure
    .input(z.object({ role: approvalRoleSchema, approver: z.string().trim().min(2).max(60) }))
    .mutation(async ({ ctx, input }) => {
      const given = await currentApprovals(ctx.db, input.demoSessionId);
      const same = (name: string) => name.toLowerCase() === input.approver.toLowerCase();
      if (given.some((a) => a.role !== input.role && same(a.approver)))
        throw new TRPCError({
          code: "CONFLICT",
          message: `${input.approver} already signed for the other role. A second person must sign.`,
        });
      try {
        await ctx.db.insert(otaApprovals).values({
          demoSessionId: input.demoSessionId,
          version: OTA_TARGET_VERSION,
          manifestSha256: MANIFEST_SHA256,
          role: input.role,
          approver: input.approver,
        });
      } catch (error) {
        if (isUniqueViolation(error))
          throw new TRPCError({
            code: "CONFLICT",
            message: `${APPROVAL_ROLES[input.role].label} or ${input.approver} has already signed this release`,
          });
        throw error;
      }
      return currentApprovals(ctx.db, input.demoSessionId);
    }),

  /**
   * Starts a 5% canary, or records the refusal when the vehicle is not in a safe state.
   * Functions are stateless, so the browser reports motion and the rules are enforced here.
   */
  deployCanary: vehicleProcedure
    .input(
      z.object({
        district: districtCellSchema,
        /** District the fleet gathers around. Omitted for the demo city. */
        home: districtCellSchema.optional(),
        incidentId: z.uuid().optional(),
        motion: vehicleMotionSchema,
        socPct: z.number().min(0).max(100),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const vehicle = await requireVehicle(ctx.db, input.vehicleId);
      const zoneFleet = districtFleet(input.district, input.home);
      if (zoneFleet === 0)
        throw new TRPCError({ code: "BAD_REQUEST", message: "No fleet in that district" });

      // The incident is written by a separate request and may have failed; link it only if it exists.
      const [incident] = input.incidentId
        ? await ctx.db
            .select({ id: incidents.id })
            .from(incidents)
            .where(
              and(
                eq(incidents.id, input.incidentId),
                eq(incidents.demoSessionId, input.demoSessionId),
                eq(incidents.vehicleId, input.vehicleId),
              ),
            )
        : [];

      const check = checkFlashPreconditions({
        ...input.motion,
        powertrain: vehicle.powertrain,
        socPct: input.socPct,
      });
      // An unsafe car is refused and recorded either way; a safe one still needs a released package.
      if (check.safe) {
        const approvals = await currentApprovals(ctx.db, input.demoSessionId);
        const missing = missingApprovals(approvals.map((a) => a.role));
        if (missing.length > 0)
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message: `Release ${OTA_TARGET_VERSION} still needs sign-off from ${missing
              .map((r) => APPROVAL_ROLES[r].label.toLowerCase())
              .join(" and ")}`,
          });
      }
      const [rollout] = await ctx.db
        .insert(otaRollouts)
        .values({
          demoSessionId: input.demoSessionId,
          vehicleId: vehicle.id,
          incidentId: incident?.id,
          district: input.district,
          fromVersion: vehicle.firmware,
          toVersion: OTA_TARGET_VERSION,
          zoneFleet,
          gear: input.motion.gear,
          speedKph: input.motion.speedKph,
          ...(check.safe
            ? { stage: "canary" as const, percent: CANARY_PERCENT }
            : {
                stage: "blocked" as const,
                percent: 0,
                nrc: "0x22",
                reason: check.reason,
                finishedAt: new Date(),
              }),
        })
        .returning();
      return check.safe
        ? { accepted: true as const, rollout: rollout!, canarySize: canarySize(zoneFleet) }
        : { accepted: false as const, rollout: rollout!, nrc: "0x22" as const, reason: check.reason };
    }),

  /** Promotes a healthy canary to the whole zone, or rolls it back. */
  completeCanary: demoProcedure
    .input(z.object({ rolloutId: z.uuid(), health: canaryHealthSchema }))
    .mutation(({ ctx, input }) =>
      ctx.db.transaction(async (tx) => {
        const [rollout] = await tx
          .select()
          .from(otaRollouts)
          .where(
            and(
              eq(otaRollouts.id, input.rolloutId),
              eq(otaRollouts.demoSessionId, input.demoSessionId),
            ),
          )
          .for("update");
        if (!rollout) throw new TRPCError({ code: "NOT_FOUND", message: "Unknown rollout" });
        if (rollout.stage !== "canary")
          throw new TRPCError({ code: "CONFLICT", message: `Rollout is already ${rollout.stage}` });

        const verdict = evaluateCanary(input.health, rollout.zoneFleet);
        const finishedAt = new Date();
        const [updated] = await tx
          .update(otaRollouts)
          .set({
            stage: verdict.healthy ? "promoted" : "rolled_back",
            percent: verdict.healthy ? 100 : 0,
            canaryHealth: input.health,
            reason: verdict.reason,
            finishedAt,
          })
          .where(eq(otaRollouts.id, rollout.id))
          .returning();
        if (verdict.healthy && rollout.incidentId)
          await tx
            .update(incidents)
            .set({ status: "resolved", resolvedAt: finishedAt })
            .where(eq(incidents.id, rollout.incidentId));
        return updated!;
      }),
    ),

  list: demoProcedure.query(({ ctx, input }) =>
    ctx.db
      .select()
      .from(otaRollouts)
      .where(eq(otaRollouts.demoSessionId, input.demoSessionId))
      .orderBy(desc(otaRollouts.createdAt))
      .limit(20),
  ),
});
