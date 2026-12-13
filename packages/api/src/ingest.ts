import { TRPCError } from "@trpc/server";
import type { Database } from "@vehicle-monitoring/db";
import { liveTelemetry } from "@vehicle-monitoring/db/schema/voc";
import { telemetryIngestSchema } from "@vehicle-monitoring/voc-core";
import { sql } from "drizzle-orm";
import { z } from "zod";

import { requireVehicle } from "./demo";

/**
 * Stores one reading posted by a real car's bridge. The session id in the body decides which
 * browser sees it, so it works like a password and belongs in the body, never in the URL.
 */
export async function ingestTelemetry(
  db: Database,
  body: unknown,
): Promise<{ status: number; body: object }> {
  const parsed = telemetryIngestSchema.safeParse(body);
  if (!parsed.success)
    return { status: 400, body: { error: "Invalid telemetry", details: z.flattenError(parsed.error) } };
  const { demoSessionId, vehicleId, sample } = parsed.data;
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
  return { status: 202, body: { accepted: Object.keys(sample) } };
}
