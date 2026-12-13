import { TRPCError } from "@trpc/server";
import type { Database } from "@vehicle-monitoring/db";
import { garageOrders, incidents } from "@vehicle-monitoring/db/schema/voc";
import {
  dtcCodeSchema,
  type Garage,
  GARAGES,
  getGarage,
  getHeroVehicle,
  quoteUsd,
  resolvePart,
  upcomingSlots,
} from "@vehicle-monitoring/voc-core";
import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";

import { demoProcedure, isUniqueViolation, requireVehicle, vehicleProcedure } from "../demo";
import { router } from "../index";

function requirePart(vehicleId: string, dtc: z.infer<typeof dtcCodeSchema>) {
  const part = resolvePart(vehicleId, dtc);
  if (!part)
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `No replacement part fits ${vehicleId} for ${dtc}`,
    });
  return part;
}

/** Bookings in this session, which reduce both stock and free slots. */
async function bookedOrders(db: Pick<Database, "select">, demoSessionId: string) {
  return db
    .select({
      garageId: garageOrders.garageId,
      sku: garageOrders.sku,
      slot: garageOrders.slot,
      status: garageOrders.status,
    })
    .from(garageOrders)
    .where(
      and(
        eq(garageOrders.demoSessionId, demoSessionId),
        inArray(garageOrders.status, ["booked", "completed"]),
      ),
    );
}

function availability(
  garage: Garage,
  base: string,
  orders: Awaited<ReturnType<typeof bookedOrders>>,
) {
  const mine = orders.filter((o) => o.garageId === garage.id);
  const used = mine.filter((o) => o.sku.startsWith(`${base}-`)).length;
  const taken = new Set(
    mine.filter((o) => o.status === "booked").map((o) => o.slot.toISOString()),
  );
  return {
    stock: Math.max(0, (garage.stock[base] ?? 0) - used),
    slots: upcomingSlots(new Date()).filter((s) => !taken.has(s)),
  };
}

export const serviceRouter = router({
  /** Certified garages for the VIN-exact part: in stock first, then nearest. */
  findGarages: vehicleProcedure
    .input(
      z.object({
        dtc: dtcCodeSchema,
        position: z.object({ x: z.number().min(-1e6).max(1e6), y: z.number().min(-1e6).max(1e6) }),
      }),
    )
    .query(async ({ ctx, input }) => {
      if (!getHeroVehicle(input.vehicleId))
        throw new TRPCError({ code: "NOT_FOUND", message: "Unknown vehicle" });
      const part = requirePart(input.vehicleId, input.dtc);
      const orders = await bookedOrders(ctx.db, input.demoSessionId);
      return {
        part,
        garages: GARAGES.map((garage) => ({
          id: garage.id,
          name: garage.name,
          rating: garage.rating,
          distanceKm:
            Math.hypot(
              garage.position.x - input.position.x,
              garage.position.y - input.position.y,
            ) / 1000,
          quoteUsd: quoteUsd(part, garage),
          ...availability(garage, part.base, orders),
        })).sort(
          (a, b) => Number(b.stock > 0) - Number(a.stock > 0) || a.distanceKm - b.distanceKm,
        ),
      };
    }),

  listOpenOrders: demoProcedure.query(async ({ ctx, input }) => {
    const orders = await ctx.db
      .select()
      .from(garageOrders)
      .where(
        and(
          eq(garageOrders.demoSessionId, input.demoSessionId),
          eq(garageOrders.status, "booked"),
        ),
      );
    return orders.map((o) => ({ ...o, garageName: getGarage(o.garageId)?.name ?? o.garageId }));
  }),

  bookOrder: vehicleProcedure
    .input(
      z.object({
        dtc: dtcCodeSchema,
        incidentId: z.uuid().optional(),
        garageId: z.string(),
        slot: z.iso.datetime(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const vehicle = await requireVehicle(ctx.db, input.vehicleId);
      const part = requirePart(vehicle.id, input.dtc);
      const garage = getGarage(input.garageId);
      if (!garage) throw new TRPCError({ code: "NOT_FOUND", message: "Unknown garage" });

      try {
        return await ctx.db.transaction(async (tx) => {
          const orders = await bookedOrders(tx, input.demoSessionId);
          const { stock, slots } = availability(garage, part.base, orders);
          if (stock === 0)
            throw new TRPCError({
              code: "CONFLICT",
              message: `${garage.name} has no ${part.name.toLowerCase()} in stock`,
            });
          if (!slots.includes(new Date(input.slot).toISOString()))
            throw new TRPCError({ code: "CONFLICT", message: "That time is no longer available" });

          const [incident] = input.incidentId
            ? await tx
                .update(incidents)
                .set({ status: "scheduled" })
                .where(
                  and(
                    eq(incidents.id, input.incidentId),
                    eq(incidents.demoSessionId, input.demoSessionId),
                    eq(incidents.vehicleId, vehicle.id),
                  ),
                )
                .returning({ id: incidents.id })
            : [];
          const [order] = await tx
            .insert(garageOrders)
            .values({
              demoSessionId: input.demoSessionId,
              vehicleId: vehicle.id,
              incidentId: incident?.id,
              dtc: input.dtc,
              vin: vehicle.vin,
              sku: part.sku,
              partName: part.name,
              garageId: garage.id,
              slot: new Date(input.slot),
              quoteUsd: quoteUsd(part, garage),
            })
            .returning();
          return { ...order!, garageName: garage.name };
        });
      } catch (error) {
        if (isUniqueViolation(error))
          throw new TRPCError({
            code: "CONFLICT",
            message: "This repair is already booked, or the time was just taken",
          });
        throw error;
      }
    }),

  /** Marks the visit done, so the fault closes and the passport gains a service record. */
  completeOrder: demoProcedure
    .input(z.object({ orderId: z.uuid() }))
    .mutation(({ ctx, input }) =>
      ctx.db.transaction(async (tx) => {
        const completedAt = new Date();
        const [order] = await tx
          .update(garageOrders)
          .set({ status: "completed", completedAt })
          .where(
            and(
              eq(garageOrders.id, input.orderId),
              eq(garageOrders.demoSessionId, input.demoSessionId),
              eq(garageOrders.status, "booked"),
            ),
          )
          .returning();
        if (!order)
          throw new TRPCError({ code: "NOT_FOUND", message: "No open booking with that id" });
        if (order.incidentId)
          await tx
            .update(incidents)
            .set({ status: "resolved", resolvedAt: completedAt })
            .where(eq(incidents.id, order.incidentId));
        return order;
      }),
    ),
});
