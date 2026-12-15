import { TRPCError } from "@trpc/server";
import type { Database } from "@vehicle-monitoring/db";
import { liveTelemetry } from "@vehicle-monitoring/db/schema/voc";
import { workspaces } from "@vehicle-monitoring/db/schema/workspace";
import { telemetryIngestSchema } from "@vehicle-monitoring/voc-core";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";

import { requireVehicle } from "./scope";

/**
 * Vehicles whose row this instance has seen committed, per database. A car posts every second, so
 * this saves a write per reading. Vehicle rows are never deleted.
 */
const storedVehicles = new WeakMap<Database, Set<string>>();

/**
 * Stores one reading posted by a real car's bridge.
 *
 * Without a workspace, the session id in the body decides which browser sees it, so it works like a
 * password and belongs in the body, never in the URL. A workspace's id is no secret among its
 * members, so its readings only come in with an API key, which says which workspace it is for.
 */
export async function ingestTelemetry(
  db: Database,
  body: unknown,
  workspaceId?: string,
): Promise<{ status: number; body: object }> {
  const parsed = telemetryIngestSchema.safeParse(
    workspaceId && body && typeof body === "object" ? { ...body, demoSessionId: workspaceId } : body,
  );
  if (!parsed.success)
    return { status: 400, body: { error: "Invalid telemetry", details: z.flattenError(parsed.error) } };
  const { demoSessionId, vehicleId, sample } = parsed.data;
  if (!workspaceId) {
    const [taken] = await db
      .select({ id: workspaces.id })
      .from(workspaces)
      .where(eq(workspaces.id, demoSessionId));
    if (taken)
      return {
        status: 403,
        body: { error: "This is a workspace. Post to /api/v1/telemetry with an API key." },
      };
  }
  const stored = storedVehicles.get(db) ?? new Set<string>();
  storedVehicles.set(db, stored);
  if (!stored.has(vehicleId))
    try {
      await requireVehicle(db, vehicleId);
    } catch (error) {
      if (error instanceof TRPCError && error.code === "NOT_FOUND")
        return { status: 404, body: { error: error.message } };
      throw error;
    }
  await db
    .insert(liveTelemetry)
    .values({ demoSessionId, vehicleId, sample })
    .onConflictDoUpdate({
      target: [liveTelemetry.demoSessionId, liveTelemetry.vehicleId],
      // Bridges may poll PIDs one at a time, so keep readings this post left out while the feed is fresh.
      set: {
        sample: sql`case when ${liveTelemetry.receivedAt} > now() - interval '2 seconds'
          then ${liveTelemetry.sample} || excluded.sample else excluded.sample end`,
        receivedAt: sql`now()`,
      },
    });
  // Only now, outside any transaction, is the row certain to be committed.
  stored.add(vehicleId);
  return { status: 202, body: { accepted: Object.keys(sample) } };
}
