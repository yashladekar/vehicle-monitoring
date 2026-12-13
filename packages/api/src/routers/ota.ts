import { TRPCError } from "@trpc/server";
import { incidents, otaRollouts } from "@vehicle-monitoring/db/schema/voc";
import {
  CANARY_PERCENT,
  canaryHealthSchema,
  canarySize,
  checkFlashSafeState,
  districtCellSchema,
  districtFleet,
  evaluateCanary,
  OTA_TARGET_VERSION,
  vehicleMotionSchema,
} from "@vehicle-monitoring/voc-core";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";

import { demoProcedure, requireVehicle, vehicleProcedure } from "../demo";
import { router } from "../index";

export const otaRouter = router({
  /**
   * Starts a 5% canary, or records the refusal when the vehicle is not in a safe state.
   * Functions are stateless, so the browser reports motion and the rule is enforced here.
   */
  deployCanary: vehicleProcedure
    .input(
      z.object({
        district: districtCellSchema,
        incidentId: z.uuid().optional(),
        motion: vehicleMotionSchema,
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const vehicle = await requireVehicle(ctx.db, input.vehicleId);
      const zoneFleet = districtFleet(input.district);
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

      const check = checkFlashSafeState(input.motion);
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
