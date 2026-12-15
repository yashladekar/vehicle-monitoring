import {
  garageOrders,
  hazardZones,
  incidents,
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

import { record } from "../events";
import { clearFleetRecords } from "../fleet-records";
import { publicProcedure, router } from "../index";
import { cancelForIncident, openPartRequest } from "../parts";
import { requirePermission, requireVehicle, scopedProcedure, vehicleProcedure } from "../scope";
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

/** Anyone can write to a demo, so its history is capped. Workspaces belong to accounts. */
export const MAX_DEMO_INCIDENTS = 500;

export const fleetRouter = router({
  /** Background fleet per hexagon, joined with this session's open faults and patched zones. */
  getClusters: scopedProcedure.input(clusterInput).query(async ({ ctx, input }) => {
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

  listIncidents: scopedProcedure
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
      if (ctx.scope.kind === "demo") {
        const [existing] = await ctx.db
          .select({ total: count() })
          .from(incidents)
          .where(eq(incidents.demoSessionId, input.demoSessionId));
        if ((existing?.total ?? 0) >= MAX_DEMO_INCIDENTS)
          throw new TRPCError({
            code: "CONFLICT",
            message: `A demo keeps up to ${MAX_DEMO_INCIDENTS} faults. Clear its history first.`,
          });
      }
      const definition = DTC_CATALOG[input.dtc];
      if (!definition.powertrains.includes(vehicle.powertrain))
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `${input.dtc} does not apply to ${vehicle.powertrain} vehicles`,
        });
      await ctx.db.transaction(async (tx) => {
        const [opened] = await tx
          .insert(incidents)
          .values({
            ...input,
            severity: definition.severity,
            district: parentCell(input.cell, H3_RES.district),
          })
          .onConflictDoNothing()
          .returning();
        if (opened)
          await record(
            tx,
            ctx.scope,
            {
              type: "incident.opened",
              data: {
                incidentId: opened.id,
                vehicleId: opened.vehicleId,
                dtc: opened.dtc,
                title: definition.title,
                severity: opened.severity,
                cell: opened.cell,
                speedKph: opened.speedKph,
              },
            },
            ...(await openPartRequest(tx, ctx.scope, {
              vehicleId: vehicle.id,
              vin: vehicle.vin,
              incidentId: opened.id,
              dtc: input.dtc,
            })),
          );
      });
      return { id: input.id };
    }),

  /** For faults that clear without an OTA or garage visit, such as restarting a scenario. */
  closeIncident: scopedProcedure.input(z.object({ id: z.uuid() })).mutation(({ ctx, input }) =>
    ctx.db.transaction(async (tx) => {
      const [closed] = await tx
        .update(incidents)
        .set({ status: "resolved", resolvedAt: new Date() })
        .where(
          and(
            eq(incidents.id, input.id),
            eq(incidents.demoSessionId, input.demoSessionId),
            sql`${incidents.status} <> 'resolved'`,
          ),
        )
        .returning({ vehicleId: incidents.vehicleId, dtc: incidents.dtc });
      // The repair is no longer needed, and an open booking would block the next one.
      await tx
        .update(garageOrders)
        .set({ status: "cancelled" })
        .where(
          and(
            eq(garageOrders.incidentId, input.id),
            eq(garageOrders.demoSessionId, input.demoSessionId),
            eq(garageOrders.status, "booked"),
          ),
        );
      await cancelForIncident(tx, ctx.scope, input.id);
      if (closed)
        await record(tx, ctx.scope, {
          type: "incident.resolved",
          data: { incidentId: input.id, ...closed },
        });
      return { ok: true };
    }),
  ),

  /**
   * Accidents and roadworks around a place, from TomTom when the server has a key. The demo city
   * does not exist, so without a centre they are always simulated. Nobody's records are involved.
   */
  liveIncidents: publicProcedure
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

  listHazards: scopedProcedure.query(({ ctx, input }) =>
    ctx.db
      .select()
      .from(hazardZones)
      .where(eq(hazardZones.demoSessionId, input.demoSessionId))
      .orderBy(desc(hazardZones.createdAt))
      .limit(50),
  ),

  /** A second report in the same cell raises the confirmation count instead of duplicating. */
  reportHazard: scopedProcedure
    .input(z.object({ hazard: hazardSchema }))
    .mutation(({ ctx, input: { demoSessionId, hazard } }) =>
      ctx.db.transaction(async (tx) => {
        await requireVehicle(tx, hazard.reportedBy);
        const [row] = await tx
          .insert(hazardZones)
          .values({ ...hazard, demoSessionId })
          .onConflictDoUpdate({
            target: [hazardZones.demoSessionId, hazardZones.cell, hazardZones.kind],
            set: { confirmations: sql`${hazardZones.confirmations} + 1` },
          })
          .returning({ id: hazardZones.id, confirmations: hazardZones.confirmations });
        await record(tx, ctx.scope, {
          type: "hazard.reported",
          data: {
            hazardId: row!.id,
            kind: hazard.kind,
            lat: hazard.lat,
            lng: hazard.lng,
            vehicleId: hazard.reportedBy,
            confirmations: row!.confirmations,
          },
        });
        return row!;
      }),
    ),

  /** Clears only this scope's records. In a workspace they belong to everyone, so only an owner may. */
  resetDemo: scopedProcedure.mutation(({ ctx, input }) => {
    requirePermission(ctx.scope, "manage");
    return ctx.db.transaction(async (tx) => {
      await clearFleetRecords(tx, input.demoSessionId);
      await record(tx, ctx.scope, { type: "workspace.reset", data: {} });
      return { ok: true };
    });
  }),
});
