import type { Database } from "@vehicle-monitoring/db";
import {
  webhookDeliveries,
  webhooks,
  workspaceEvents,
} from "@vehicle-monitoring/db/schema/workspace";
import type { WorkspaceEvent, WorkspaceEventType } from "@vehicle-monitoring/voc-core/workspace";
import { and, asc, eq, gt, max, sql } from "drizzle-orm";

import type { Scope } from "./scope";

type NewEvent = { type: WorkspaceEventType; data: Record<string, unknown> };

/**
 * Logs what happened and queues it for the webhooks that want it. Call it inside the transaction
 * that makes the change, and last: it holds a lock per workspace until the commit, so events become
 * visible in the order of their numbers and a reader's cursor can never skip one.
 *
 * Anonymous demos have nobody to tell, so they log nothing.
 */
export async function record(
  tx: Pick<Database, "execute" | "insert" | "select">,
  scope: Scope,
  ...events: NewEvent[]
) {
  if (scope.kind === "demo" || events.length === 0) return;
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${scope.id}, 0))`);
  const logged = await tx
    .insert(workspaceEvents)
    .values(
      events.map((e) => ({
        ...e,
        workspaceId: scope.id,
        actor: scope.actor,
        origin: scope.origin,
      })),
    )
    .returning({ seq: workspaceEvents.seq, type: workspaceEvents.type });
  const targets = await tx
    .select({ id: webhooks.id, events: webhooks.events })
    .from(webhooks)
    .where(and(eq(webhooks.workspaceId, scope.id), eq(webhooks.enabled, true)));
  const deliveries = logged.flatMap((event) =>
    targets
      .filter((t) => t.events.length === 0 || t.events.includes(event.type))
      .map((t) => ({ webhookId: t.id, eventSeq: event.seq })),
  );
  if (deliveries.length > 0) {
    await tx.insert(webhookDeliveries).values(deliveries);
    scope.recorded = true;
  }
}

export const toEvent = (row: typeof workspaceEvents.$inferSelect): WorkspaceEvent => ({
  id: row.id,
  seq: row.seq,
  type: row.type,
  workspaceId: row.workspaceId,
  actor: row.actor,
  createdAt: row.createdAt.toISOString(),
  data: row.data,
});

/** Events after a cursor, oldest first. Without one it only says where the log ends now. */
export async function readEvents(
  db: Pick<Database, "select">,
  workspaceId: string,
  { after, limit }: { after?: number; limit: number },
) {
  const mine = eq(workspaceEvents.workspaceId, workspaceId);
  if (after === undefined) {
    const [last] = await db.select({ seq: max(workspaceEvents.seq) }).from(workspaceEvents).where(mine);
    return { rows: [], cursor: last?.seq ?? 0 };
  }
  const rows = await db
    .select()
    .from(workspaceEvents)
    .where(and(mine, gt(workspaceEvents.seq, after)))
    .orderBy(asc(workspaceEvents.seq))
    .limit(limit);
  return { rows, cursor: rows.at(-1)?.seq ?? after };
}
