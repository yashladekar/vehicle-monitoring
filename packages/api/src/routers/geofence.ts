import { TRPCError } from "@trpc/server";
import { geofences } from "@vehicle-monitoring/db/schema/voc";
import { geofenceSchema } from "@vehicle-monitoring/voc-core";
import { and, asc, count, eq } from "drizzle-orm";
import { z } from "zod";

import { demoProcedure } from "../demo";
import { router } from "../index";

const MAX_ZONES = 12;

/** Zones drawn by this session. The built-in city zones live in voc-core. */
export const geofenceRouter = router({
  list: demoProcedure.query(({ ctx, input }) =>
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

  create: demoProcedure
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
      await ctx.db
        .insert(geofences)
        .values({ ...zone, demoSessionId })
        .onConflictDoNothing();
      return { id: zone.id };
    }),

  remove: demoProcedure.input(z.object({ id: z.uuid() })).mutation(async ({ ctx, input }) => {
    await ctx.db
      .delete(geofences)
      .where(and(eq(geofences.id, input.id), eq(geofences.demoSessionId, input.demoSessionId)));
    return { ok: true };
  }),
});
