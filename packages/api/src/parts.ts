import { TRPCError } from "@trpc/server";
import type { Database } from "@vehicle-monitoring/db";
import {
  garageOrders,
  manufacturingTickets,
  partRequests,
  partRequestSteps,
} from "@vehicle-monitoring/db/schema/voc";
import {
  APPROVAL_WINDOW_MS,
  canTransition,
  type DtcCode,
  dueTransition,
  GARAGES,
  getGarage,
  OPEN_PART_REQUEST_STATES,
  PART_FOR_DTC,
  type PartRequestState,
  type PartStepKind,
  resolvePart,
  WAREHOUSE,
  type WorkspaceEventType,
} from "@vehicle-monitoring/voc-core";
import { and, count, eq, inArray, like, or, sql } from "drizzle-orm";

import { record } from "./events";
import type { Scope } from "./scope";

/**
 * The parts replacement state machine's moves. Every move happens inside a database transaction,
 * checks `canTransition`, writes a step and returns the events to `record` last.
 */

type Db = Pick<Database, "select" | "insert" | "update" | "execute">;
type Request = typeof partRequests.$inferSelect;
type NewEvent = { type: WorkspaceEventType; data: Record<string, unknown> };

export const SYSTEM_ACTOR = "Parts service";

export const familyOf = (dtc: string) => PART_FOR_DTC[dtc as DtcCode]?.base;
export const garageName = (id: string | null) => (id ? (getGarage(id)?.name ?? id) : null);

/** Serialises everything that takes stock of one part family, so two requests cannot take the last unit. */
export async function lockFamily(tx: Pick<Database, "execute">, scopeId: string, base: string) {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`${scopeId}:parts:${base}`}, 0))`,
  );
}

/** What each garage has left: its shelf, less bookings it supplied and parts it is holding. */
export async function garageStock(
  db: Pick<Database, "select">,
  scopeId: string,
  base: string,
): Promise<Record<string, number>> {
  const pattern = `${base}-%`;
  const [orders, held] = await Promise.all([
    db
      .select({ garageId: garageOrders.garageId, n: count() })
      .from(garageOrders)
      .where(
        and(
          eq(garageOrders.demoSessionId, scopeId),
          inArray(garageOrders.status, ["booked", "completed"]),
          eq(garageOrders.fromStock, true),
          like(garageOrders.sku, pattern),
        ),
      )
      .groupBy(garageOrders.garageId),
    db
      .select({ garageId: partRequests.garageId, n: count() })
      .from(partRequests)
      .where(
        and(
          eq(partRequests.demoSessionId, scopeId),
          eq(partRequests.state, "reserved"),
          eq(partRequests.source, "garage"),
          like(partRequests.sku, pattern),
        ),
      )
      .groupBy(partRequests.garageId),
  ]);
  const used = (id: string) =>
    [...orders, ...held].filter((r) => r.garageId === id).reduce((a, r) => a + r.n, 0);
  return Object.fromEntries(GARAGES.map((g) => [g.id, Math.max(0, (g.stock[base] ?? 0) - used(g.id))]));
}

/** The warehouse's shelf, less every part it has sent out. */
export async function warehouseStock(db: Pick<Database, "select">, scopeId: string, base: string) {
  const [sent] = await db
    .select({ n: count() })
    .from(partRequests)
    .where(
      and(
        eq(partRequests.demoSessionId, scopeId),
        eq(partRequests.source, "warehouse"),
        inArray(partRequests.state, ["in_transit", "reserved", "booked", "completed"]),
        like(partRequests.sku, `${base}-%`),
      ),
    );
  return Math.max(0, (WAREHOUSE.stock[base] ?? 0) - (sent?.n ?? 0));
}

export async function addStep(
  tx: Pick<Database, "insert">,
  request: Pick<Request, "id" | "demoSessionId">,
  kind: PartStepKind,
  note: string,
  actor: string,
) {
  await tx.insert(partRequestSteps).values({
    demoSessionId: request.demoSessionId,
    partRequestId: request.id,
    kind,
    note,
    actor,
  });
}

/** Changes the state, only if nobody else changed it first. Returns the updated row or undefined. */
export async function move(
  tx: Pick<Database, "update">,
  request: Request,
  to: PartRequestState,
  set: Partial<typeof partRequests.$inferInsert> = {},
) {
  if (!canTransition(request.state, to))
    throw new TRPCError({
      code: "CONFLICT",
      message: `A request that is ${request.state.replace("_", " ")} cannot become ${to.replace("_", " ")}`,
    });
  const [moved] = await tx
    .update(partRequests)
    .set({ ...set, state: to, updatedAt: new Date() })
    .where(and(eq(partRequests.id, request.id), eq(partRequests.state, request.state)))
    .returning();
  return moved;
}

export const requestData = (r: Request) => ({
  partRequestId: r.id,
  vehicleId: r.vehicleId,
  vin: r.vin,
  dtc: r.dtc,
  sku: r.sku,
  partName: r.partName,
  state: r.state,
  source: r.source,
  garage: garageName(r.garageId),
  readyAt: r.readyAt?.toISOString() ?? null,
});

/** For a new fault: asks the driver, unless the fault has no part or already has a request. */
export async function openPartRequest(
  tx: Pick<Database, "insert">,
  scope: Scope,
  fault: { vehicleId: string; vin: string; incidentId: string; dtc: DtcCode },
): Promise<NewEvent[]> {
  const part = resolvePart(fault.vehicleId, fault.dtc);
  if (!part) return [];
  const [opened] = await tx
    .insert(partRequests)
    .values({
      demoSessionId: scope.id,
      vehicleId: fault.vehicleId,
      incidentId: fault.incidentId,
      dtc: fault.dtc,
      vin: fault.vin,
      sku: part.sku,
      partName: part.name,
      expiresAt: new Date(Date.now() + APPROVAL_WINDOW_MS),
    })
    .onConflictDoNothing()
    .returning();
  if (!opened) return [];
  await addStep(
    tx,
    opened,
    "requested",
    `${fault.dtc} needs a new ${part.name.toLowerCase()} (${part.sku}). Asked the driver to approve.`,
    SYSTEM_ACTOR,
  );
  return [{ type: "parts.approval_requested", data: requestData(opened) }];
}

/**
 * Applies the moves that only need time: an unanswered request lapses, and a part on its way
 * reaches its garage. Runs before requests are read or changed.
 */
export async function settleDue(db: Database, scope: Scope, now = new Date()) {
  const due = await db
    .select()
    .from(partRequests)
    .where(
      and(
        eq(partRequests.demoSessionId, scope.id),
        or(
          and(eq(partRequests.state, "awaiting_approval"), sql`${partRequests.expiresAt} <= ${now}`),
          and(eq(partRequests.state, "in_transit"), sql`${partRequests.readyAt} <= ${now}`),
        ),
      ),
    );
  for (const request of due) {
    const to = dueTransition(request, now);
    if (!to) continue;
    await db.transaction(async (tx) => {
      const moved = await move(tx, request, to);
      if (!moved) return;
      if (to === "expired") {
        await addStep(tx, moved, "expired", "The driver did not answer in time.", SYSTEM_ACTOR);
        return;
      }
      await addStep(
        tx,
        moved,
        "arrived",
        `Arrived at ${garageName(moved.garageId)} and is held there for this car.`,
        SYSTEM_ACTOR,
      );
      await record(tx, scope, { type: "parts.arrived", data: requestData(moved) });
    });
  }
}

/** The open request for a fault, locked for the rest of the transaction. */
export async function lockOpenRequest(
  tx: Pick<Database, "select">,
  scopeId: string,
  vehicleId: string,
  dtc: string,
) {
  const [request] = await tx
    .select()
    .from(partRequests)
    .where(
      and(
        eq(partRequests.demoSessionId, scopeId),
        eq(partRequests.vehicleId, vehicleId),
        eq(partRequests.dtc, dtc),
        inArray(partRequests.state, [...OPEN_PART_REQUEST_STATES]),
      ),
    )
    .for("update");
  return request;
}

/** When a fault closes without a repair: its request stops, and so does any manufacturing order. */
export async function cancelForIncident(tx: Db, scope: Scope, incidentId: string) {
  const open = await tx
    .select()
    .from(partRequests)
    .where(
      and(
        eq(partRequests.demoSessionId, scope.id),
        eq(partRequests.incidentId, incidentId),
        inArray(partRequests.state, [...OPEN_PART_REQUEST_STATES]),
      ),
    )
    .for("update");
  for (const request of open) {
    const moved = await move(tx, request, "cancelled");
    if (!moved) continue;
    await addStep(tx, moved, "cancelled", "The fault cleared, so the part is no longer needed.", scope.actor);
    await tx
      .update(manufacturingTickets)
      .set({ status: "cancelled" })
      .where(
        and(
          eq(manufacturingTickets.partRequestId, request.id),
          eq(manufacturingTickets.status, "open"),
        ),
      );
  }
}
