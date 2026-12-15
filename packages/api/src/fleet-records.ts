import type { Database } from "@vehicle-monitoring/db";
import {
  garageOrders,
  geofences,
  hazardZones,
  healthPassports,
  incidents,
  liveTelemetry,
  manufacturingTickets,
  otaApprovals,
  otaRollouts,
  partRequests,
  partRequestSteps,
} from "@vehicle-monitoring/db/schema/voc";
import { eq } from "drizzle-orm";

/** Every table scoped by `demo_session_id`, except the SOC's, which outlive a reset on purpose. */
const SCOPED_TABLES = [
  partRequestSteps,
  manufacturingTickets,
  partRequests,
  otaRollouts,
  otaApprovals,
  garageOrders,
  healthPassports,
  hazardZones,
  liveTelemetry,
  geofences,
  incidents,
];

export async function clearFleetRecords(tx: Pick<Database, "delete">, scopeId: string) {
  for (const table of SCOPED_TABLES) await tx.delete(table).where(eq(table.demoSessionId, scopeId));
}
