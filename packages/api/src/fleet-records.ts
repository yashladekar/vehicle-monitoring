import type { Database } from "@vehicle-monitoring/db";
import { session, verification } from "@vehicle-monitoring/db/schema/auth";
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
import { workspaceInvites, workspaces } from "@vehicle-monitoring/db/schema/workspace";
import { inArray, lt, sql } from "drizzle-orm";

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

export async function clearFleetRecords(
  tx: Pick<Database, "delete">,
  scopeIds: string | readonly string[],
) {
  const ids = typeof scopeIds === "string" ? [scopeIds] : [...scopeIds];
  if (ids.length === 0) return;
  for (const table of SCOPED_TABLES) await tx.delete(table).where(inArray(table.demoSessionId, ids));
}

export const DEMO_RETENTION_DAYS = 7;
/** Demos cleared per call, so one run stays well inside a function's time limit. */
const DEMO_BATCH = 500;

/**
 * When each demo was last active. A request's last change, a manufacturing due date or a booked
 * slot can lie after its rows were written, and a demo waiting for one is still in use.
 */
const lastWrites = sql`
  select ${incidents.demoSessionId} as id, max(${incidents.createdAt}) as at from ${incidents} group by 1
  union all select ${otaRollouts.demoSessionId}, max(${otaRollouts.createdAt}) from ${otaRollouts} group by 1
  union all select ${otaApprovals.demoSessionId}, max(${otaApprovals.createdAt}) from ${otaApprovals} group by 1
  union all select ${garageOrders.demoSessionId}, max(greatest(${garageOrders.createdAt}, ${garageOrders.slot})) from ${garageOrders} group by 1
  union all select ${partRequests.demoSessionId}, max(${partRequests.updatedAt}) from ${partRequests} group by 1
  union all select ${manufacturingTickets.demoSessionId}, max(${manufacturingTickets.dueAt}) from ${manufacturingTickets} group by 1
  union all select ${healthPassports.demoSessionId}, max(${healthPassports.issuedAt}) from ${healthPassports} group by 1
  union all select ${hazardZones.demoSessionId}, max(${hazardZones.createdAt}) from ${hazardZones} group by 1
  union all select ${liveTelemetry.demoSessionId}, max(${liveTelemetry.receivedAt}) from ${liveTelemetry} group by 1
  union all select ${geofences.demoSessionId}, max(${geofences.createdAt}) from ${geofences} group by 1`;

/**
 * Removes what nobody can use any more: demos untouched for a week, and expired sign-ins and
 * invitations. Workspaces are never touched. SOC alerts stay, as they do when a demo is reset.
 */
export async function pruneExpired(db: Database, now = new Date()) {
  const cutoff = new Date(now.getTime() - DEMO_RETENTION_DAYS * 86_400_000);
  const stale = await db.execute<{ id: string }>(sql`
    select w.id from (${lastWrites}) w
    where not exists (select 1 from ${workspaces} where ${workspaces.id} = w.id)
    group by w.id
    having max(w.at) < ${cutoff.toISOString()}::timestamptz
    limit ${DEMO_BATCH}`);
  const ids = stale.rows.map((r) => r.id);
  await db.transaction((tx) => clearFleetRecords(tx, ids));
  await db.delete(session).where(lt(session.expiresAt, now));
  await db.delete(verification).where(lt(verification.expiresAt, now));
  await db.delete(workspaceInvites).where(lt(workspaceInvites.expiresAt, now));
  return { demosCleared: ids.length };
}
