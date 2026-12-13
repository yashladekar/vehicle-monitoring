import {
  garageOrders,
  geofences,
  hazardZones,
  healthPassports,
  incidents,
  liveTelemetry,
  otaApprovals,
  otaRollouts,
} from "@vehicle-monitoring/db/schema/voc";
import {
  childClusters,
  districtCellSchema,
  DTC_CATALOG,
  demoCentre,
  dtcCodeSchema,
  H3_RES,
  h3CellSchema,
  h3ResolutionSchema,
  hazardSchema,
  metroClusters,
  parentCell,
  simulatedIncidents,
} from "@vehicle-monitoring/voc-core";
import { TRPCError } from "@trpc/server";
import { and, count, desc, eq, sql } from "drizzle-orm";
import { getResolution } from "h3-js";
import { z } from "zod";

import { demoProcedure, requireVehicle, vehicleProcedure } from "../demo";
import { router } from "../index";
import { liveIncidents } from "../traffic";

const clusterInput = z
  .object({
    resolution: h3ResolutionSchema,
    parent: h3CellSchema.optional(),
    /** District the fleet gathers around. Omitted for the demo city. */
    home: districtCellSchema.optional(),
  })
  .refine(
    ({ resolution, parent }) =>
      resolution === H3_RES.metro
        ? parent === undefined
        : parent !== undefined &&
          getResolution(parent) ===
            (resolution === H3_RES.district ? H3_RES.metro : H3_RES.district),
    "District clusters need a metro parent, and street clusters need a district parent",
  );

export const fleetRouter = router({
  /** Background fleet per hexagon, joined with this session's open faults and patched zones. */
  getClusters: demoProcedure.input(clusterInput).query(async ({ ctx, input }) => {
    const base = input.parent
      ? childClusters(input.parent, input.home)
      : metroClusters(input.home);
    const [openRows, rollouts] = await Promise.all([
      ctx.db
        .select({ cell: incidents.cell, open: count() })
        .from(incidents)
        .where(
          and(
            eq(incidents.demoSessionId, input.demoSessionId),
            sql`${incidents.status} <> 'resolved'`,
          ),
        )
        .groupBy(incidents.cell),
      ctx.db
        .select({ district: otaRollouts.district, version: otaRollouts.toVersion })
        .from(otaRollouts)
        .where(
          and(
            eq(otaRollouts.demoSessionId, input.demoSessionId),
            eq(otaRollouts.stage, "promoted"),
          ),
        ),
    ]);
    const openByCell = new Map<string, number>();
    for (const row of openRows) {
      const cell =
        input.resolution === H3_RES.street ? row.cell : parentCell(row.cell, input.resolution);
      openByCell.set(cell, (openByCell.get(cell) ?? 0) + row.open);
    }
    const patched = new Map(rollouts.map((r) => [r.district, r.version]));
    return base.map((c) => ({
      ...c,
      openIncidents: openByCell.get(c.cell) ?? 0,
      patchedVersion:
        input.resolution === H3_RES.metro
          ? null
          : (patched.get(
              input.resolution === H3_RES.street ? parentCell(c.cell, H3_RES.district) : c.cell,
            ) ?? null),
    }));
  }),

  listIncidents: demoProcedure
    .input(z.object({ limit: z.number().int().min(1).max(100).default(30) }))
    .query(({ ctx, input }) =>
      ctx.db
        .select()
        .from(incidents)
        .where(eq(incidents.demoSessionId, input.demoSessionId))
        .orderBy(desc(incidents.createdAt))
        .limit(input.limit),
    ),

  /** Idempotent: the browser chooses the id, so a retried request cannot duplicate a fault. */
  reportIncident: vehicleProcedure
    .input(
      z.object({
        id: z.uuid(),
        dtc: dtcCodeSchema,
        cell: h3CellSchema.refine((c) => getResolution(c) === H3_RES.street),
        speedKph: z.number().min(0).max(400),
        busLoadPct: z.number().min(0).max(100),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const vehicle = await requireVehicle(ctx.db, input.vehicleId);
      const definition = DTC_CATALOG[input.dtc];
      if (!definition.powertrains.includes(vehicle.powertrain))
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `${input.dtc} does not apply to ${vehicle.powertrain} vehicles`,
        });
      await ctx.db
        .insert(incidents)
        .values({
          ...input,
          severity: definition.severity,
          district: parentCell(input.cell, H3_RES.district),
        })
        .onConflictDoNothing();
      return { id: input.id };
    }),

  /** For faults that clear without an OTA or garage visit, such as restarting a scenario. */
  closeIncident: demoProcedure.input(z.object({ id: z.uuid() })).mutation(async ({ ctx, input }) => {
    await ctx.db
      .update(incidents)
      .set({ status: "resolved", resolvedAt: new Date() })
      .where(
        and(
          eq(incidents.id, input.id),
          eq(incidents.demoSessionId, input.demoSessionId),
          sql`${incidents.status} <> 'resolved'`,
        ),
      );
    // The repair is no longer needed, and an open booking would block the next one.
    await ctx.db
      .update(garageOrders)
      .set({ status: "cancelled" })
      .where(
        and(
          eq(garageOrders.incidentId, input.id),
          eq(garageOrders.demoSessionId, input.demoSessionId),
          eq(garageOrders.status, "booked"),
        ),
      );
    return { ok: true };
  }),

  /**
   * Accidents and roadworks around a place, from TomTom when the server has a key. The demo city
   * does not exist, so without a centre they are always simulated.
   */
  liveIncidents: demoProcedure
    .input(
      z.object({
        centre: z
          .object({ lat: z.number().min(-85).max(85), lng: z.number().min(-180).max(180) })
          .optional(),
      }),
    )
    .query(async ({ ctx, input: { centre } }) => {
      if (centre && ctx.trafficApiKey)
        try {
          return {
            source: "tomtom" as const,
            incidents: await liveIncidents(ctx.trafficApiKey, centre),
          };
        } catch (error) {
          console.warn("Live traffic is unavailable:", error instanceof Error ? error.message : error);
        }
      return {
        source: "simulated" as const,
        incidents: simulatedIncidents(centre ?? demoCentre(), Date.now()),
      };
    }),

  listHazards: demoProcedure.query(({ ctx, input }) =>
    ctx.db
      .select()
      .from(hazardZones)
      .where(eq(hazardZones.demoSessionId, input.demoSessionId))
      .orderBy(desc(hazardZones.createdAt))
      .limit(50),
  ),

  /** A second report in the same cell raises the confirmation count instead of duplicating. */
  reportHazard: demoProcedure
    .input(z.object({ hazard: hazardSchema }))
    .mutation(async ({ ctx, input: { demoSessionId, hazard } }) => {
      await requireVehicle(ctx.db, hazard.reportedBy);
      const [row] = await ctx.db
        .insert(hazardZones)
        .values({ ...hazard, demoSessionId })
        .onConflictDoUpdate({
          target: [hazardZones.demoSessionId, hazardZones.cell, hazardZones.kind],
          set: { confirmations: sql`${hazardZones.confirmations} + 1` },
        })
        .returning({ id: hazardZones.id, confirmations: hazardZones.confirmations });
      return row!;
    }),

  /** Clears only this session's records. */
  resetDemo: demoProcedure.mutation(async ({ ctx, input }) => {
    await ctx.db.transaction(async (tx) => {
      for (const table of [
        otaRollouts,
        otaApprovals,
        garageOrders,
        healthPassports,
        hazardZones,
        liveTelemetry,
        geofences,
        incidents,
      ])
        await tx.delete(table).where(eq(table.demoSessionId, input.demoSessionId));
    });
    return { ok: true };
  }),
});
