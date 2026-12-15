import { TRPCError } from "@trpc/server";
import { geofences } from "@vehicle-monitoring/db/schema/voc";
import { geofenceSchema } from "@vehicle-monitoring/voc-core";
import { and, asc, count, eq } from "drizzle-orm";
import { z } from "zod";

import { record } from "../events";
import { router } from "../index";
import { scopedProcedure } from "../scope";

const MAX_ZONES = 12;

/** Zones drawn by this session. The built-in city zones live in voc-core. */
export const geofenceRouter = router({
  list: scopedProcedure.query(({ ctx, input }) =>
    ctx.db
      .select({
        id: geofences.id,
        name: geofences.name,
        kind: geofences.kind,
        center: geofences.center,
        rings: geofences.rings,
        limitKph: geofences.limitKph,
      })
      .from(geofences)
      .where(eq(geofences.demoSessionId, input.demoSessionId))
      .orderBy(asc(geofences.createdAt)),
  ),

  create: scopedProcedure
    .input(z.object({ zone: geofenceSchema }))
    .mutation(async ({ ctx, input: { demoSessionId, zone } }) => {
      const [existing] = await ctx.db
        .select({ total: count() })
        .from(geofences)
        .where(eq(geofences.demoSessionId, demoSessionId));
      if ((existing?.total ?? 0) >= MAX_ZONES)
        throw new TRPCError({
          code: "CONFLICT",
          message: `You can keep up to ${MAX_ZONES} zones. Remove one first.`,
        });
      await ctx.db.transaction(async (tx) => {
        const added = await tx
          .insert(geofences)
          .values({ ...zone, demoSessionId })
          .onConflictDoNothing()
          .returning({ id: geofences.id });
        if (added.length > 0)
          await record(tx, ctx.scope, {
            type: "geofence.created",
            data: { geofenceId: zone.id, name: zone.name, kind: zone.kind, limitKph: zone.limitKph },
          });
      });
      return { id: zone.id };
    }),

  remove: scopedProcedure.input(z.object({ id: z.uuid() })).mutation(({ ctx, input }) =>
    ctx.db.transaction(async (tx) => {
      const [removed] = await tx
        .delete(geofences)
        .where(and(eq(geofences.id, input.id), eq(geofences.demoSessionId, input.demoSessionId)))
        .returning({ name: geofences.name, kind: geofences.kind });
      if (removed)
        await record(tx, ctx.scope, {
          type: "geofence.removed",
          data: { geofenceId: input.id, ...removed },
        });
      return { ok: true };
    }),
  ),
});
