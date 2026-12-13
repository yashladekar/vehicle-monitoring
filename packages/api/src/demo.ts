import { TRPCError } from "@trpc/server";
import type { Database } from "@vehicle-monitoring/db";
import { vehicles } from "@vehicle-monitoring/db/schema/voc";
import { getHeroVehicle, type HeroVehicle, vehicleIdSchema } from "@vehicle-monitoring/voc-core";
import { z } from "zod";

import { publicProcedure } from "./index";

/** Public, but every read and write is scoped to the caller's anonymous demo session. */
export const demoProcedure = publicProcedure.input(z.object({ demoSessionId: z.uuid() }));

export const vehicleProcedure = demoProcedure.input(z.object({ vehicleId: vehicleIdSchema }));

/**
 * Looks the vehicle up in the derived registry and makes sure its row exists, so a fresh
 * database needs no seed step before foreign keys resolve.
 */
export async function requireVehicle(
  db: Pick<Database, "insert">,
  vehicleId: string,
): Promise<HeroVehicle> {
  const vehicle = getHeroVehicle(vehicleId);
  if (!vehicle) throw new TRPCError({ code: "NOT_FOUND", message: `Unknown vehicle ${vehicleId}` });
  const { firmware, ...registry } = vehicle;
  await db
    .insert(vehicles)
    .values({ ...registry, factoryFirmware: firmware })
    .onConflictDoNothing();
  return vehicle;
}

/** Postgres unique violation, including when the driver error is wrapped by Drizzle. */
export function isUniqueViolation(error: unknown): boolean {
  for (let e = error; e && typeof e === "object"; e = (e as { cause?: unknown }).cause)
    if ((e as { code?: unknown }).code === "23505") return true;
  return false;
}
