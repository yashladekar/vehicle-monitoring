import { createHash } from "node:crypto";

import { TRPCError } from "@trpc/server";
import {
  garageOrders,
  healthPassports,
  incidents,
  liveTelemetry,
  otaRollouts,
} from "@vehicle-monitoring/db/schema/voc";
import { getHeroVehicle, healthScore, LIVE_STALE_MS, wearSchema } from "@vehicle-monitoring/voc-core";
import { dtcCodeSchema } from "@vehicle-monitoring/voc-core/dtc";
import { and, desc, eq, gt, notInArray, sql } from "drizzle-orm";
import { z } from "zod";

import { record } from "../events";
import { router } from "../index";
import { requireVehicle, scopedProcedure, vehicleProcedure } from "../scope";

/** Passports kept per car in a demo; issuing a new one drops the oldest. */
export const MAX_DEMO_PASSPORTS = 20;

export const vehicleRouter = router({
  /** Durable history for one vehicle. Live signals come from the simulation worker. */
  inspect: vehicleProcedure.query(async ({ ctx, input }) => {
    const vehicle = getHeroVehicle(input.vehicleId);
    if (!vehicle) throw new TRPCError({ code: "NOT_FOUND", message: "Unknown vehicle" });
    const scope = <T extends typeof incidents | typeof otaRollouts | typeof garageOrders>(t: T) =>
      and(eq(t.demoSessionId, input.demoSessionId), eq(t.vehicleId, input.vehicleId));
    const [incidentRows, rolloutRows, orderRows, passportRows] = await Promise.all([
      ctx.db
        .select()
        .from(incidents)
        .where(scope(incidents))
        .orderBy(desc(incidents.createdAt))
        .limit(20),
      ctx.db
        .select()
        .from(otaRollouts)
        .where(scope(otaRollouts))
        .orderBy(desc(otaRollouts.createdAt))
        .limit(20),
      ctx.db
        .select()
        .from(garageOrders)
        .where(scope(garageOrders))
        .orderBy(desc(garageOrders.createdAt))
        .limit(20),
      ctx.db
        .select()
        .from(healthPassports)
        .where(
          and(
            eq(healthPassports.demoSessionId, input.demoSessionId),
            eq(healthPassports.vehicleId, input.vehicleId),
          ),
        )
        .orderBy(desc(healthPassports.issuedAt))
        .limit(1),
    ]);
    return {
      vehicle,
      incidents: incidentRows,
      rollouts: rolloutRows,
      orders: orderRows,
      passport: passportRows[0] ?? null,
    };
  }),

  /** Fresh readings from real cars. Ages come from the database clock, so no other clock matters. */
  live: scopedProcedure.query(({ ctx, input }) =>
    ctx.db
      .select({
        vehicleId: liveTelemetry.vehicleId,
        sample: liveTelemetry.sample,
        ageMs: sql<number>`(extract(epoch from now() - ${liveTelemetry.receivedAt}) * 1000)::float8`,
      })
      .from(liveTelemetry)
      .where(
        and(
          eq(liveTelemetry.demoSessionId, input.demoSessionId),
          gt(liveTelemetry.receivedAt, sql`now() - ${`${LIVE_STALE_MS} milliseconds`}::interval`),
        ),
      ),
  ),

  /** Issues a resale passport: score and history are computed here, not taken from the client. */
  issuePassport: vehicleProcedure
    .input(
      z.object({
        wear: wearSchema,
        dtcs: z.array(dtcCodeSchema).max(5),
        odometerKm: z.number().int().min(0).max(2_000_000),
        firmware: z.string().regex(/^\d+\.\d+\.\d+$/),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const vehicle = await requireVehicle(ctx.db, input.vehicleId);
      const [faults, orders] = await Promise.all([
        ctx.db
          .select({ status: incidents.status })
          .from(incidents)
          .where(
            and(
              eq(incidents.demoSessionId, input.demoSessionId),
              eq(incidents.vehicleId, input.vehicleId),
            ),
          ),
        ctx.db
          .select({ id: garageOrders.id })
          .from(garageOrders)
          .where(
            and(
              eq(garageOrders.demoSessionId, input.demoSessionId),
              eq(garageOrders.vehicleId, input.vehicleId),
              eq(garageOrders.status, "completed"),
            ),
          ),
      ]);
      const snapshot = {
        wear: input.wear,
        openFaults: [...new Set(input.dtcs)].sort(),
        odometerKm: input.odometerKm,
        firmware: input.firmware,
        incidentsTotal: faults.length,
        incidentsResolved: faults.filter((f) => f.status === "resolved").length,
        servicesCompleted: orders.length,
      };
      const score = healthScore(input);
      const issuedAt = new Date();
      const fingerprint = createHash("sha256")
        .update(JSON.stringify([vehicle.vin, score, snapshot, issuedAt.toISOString()]))
        .digest("hex");
      return ctx.db.transaction(async (tx) => {
        const [row] = await tx
          .insert(healthPassports)
          .values({
            demoSessionId: input.demoSessionId,
            vehicleId: vehicle.id,
            vin: vehicle.vin,
            score,
            snapshot,
            fingerprint,
            issuedAt,
          })
          .returning();
        if (ctx.scope.kind === "demo")
          await tx.delete(healthPassports).where(
            and(
              eq(healthPassports.demoSessionId, input.demoSessionId),
              eq(healthPassports.vehicleId, vehicle.id),
              notInArray(
                healthPassports.id,
                tx
                  .select({ id: healthPassports.id })
                  .from(healthPassports)
                  .where(
                    and(
                      eq(healthPassports.demoSessionId, input.demoSessionId),
                      eq(healthPassports.vehicleId, vehicle.id),
                    ),
                  )
                  .orderBy(desc(healthPassports.issuedAt))
                  .limit(MAX_DEMO_PASSPORTS),
              ),
            ),
          );
        await record(tx, ctx.scope, {
          type: "passport.issued",
          data: { passportId: row!.id, vehicleId: vehicle.id, vin: vehicle.vin, score, fingerprint },
        });
        return row!;
      });
    }),
});
