import { TRPCError } from "@trpc/server";
import type { Database } from "@vehicle-monitoring/db";
import {
  manufacturingTickets,
  partRequests,
  partRequestSteps,
} from "@vehicle-monitoring/db/schema/voc";
import {
  APPROVAL_WINDOW_MS,
  manufacturingDueAt,
  PART_REQUEST_STATE_LABEL,
  planSourcing,
  ticketReference,
  transitReadyAt,
  vehicleIdSchema,
  WAREHOUSE,
} from "@vehicle-monitoring/voc-core";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { z } from "zod";

import { record } from "../events";
import { router } from "../index";
import {
  addStep,
  familyOf,
  garageName,
  garageStock,
  lockFamily,
  move,
  requestData,
  settleDue,
  warehouseStock,
} from "../parts";
import { isUniqueViolation, type Scope, scopedProcedure } from "../scope";

const position = z.object({ x: z.number().min(-1e6).max(1e6), y: z.number().min(-1e6).max(1e6) });

/** The request, locked for the rest of the transaction. Call `settleDue` first. */
async function lockRequest(tx: Pick<Database, "select">, scope: Scope, id: string) {
  const [request] = await tx
    .select()
    .from(partRequests)
    .where(and(eq(partRequests.id, id), eq(partRequests.demoSessionId, scope.id)))
    .for("update");
  if (!request) throw new TRPCError({ code: "NOT_FOUND", message: "No part request with that id" });
  return request;
}

const notWaiting = (state: keyof typeof PART_REQUEST_STATE_LABEL) =>
  new TRPCError({
    code: "CONFLICT",
    message: `This request is no longer waiting for an answer: ${PART_REQUEST_STATE_LABEL[state].toLowerCase()}`,
  });

async function listRequests(
  db: Database,
  scope: Scope,
  filter: { vehicleId?: string; limit: number },
) {
  await settleDue(db, scope);
  const requests = await db
    .select()
    .from(partRequests)
    .where(
      and(
        eq(partRequests.demoSessionId, scope.id),
        filter.vehicleId ? eq(partRequests.vehicleId, filter.vehicleId) : undefined,
      ),
    )
    .orderBy(desc(partRequests.createdAt))
    .limit(filter.limit);
  const ids = requests.map((r) => r.id);
  const [steps, tickets] = ids.length
    ? await Promise.all([
        db
          .select()
          .from(partRequestSteps)
          .where(inArray(partRequestSteps.partRequestId, ids))
          .orderBy(asc(partRequestSteps.createdAt)),
        db
          .select()
          .from(manufacturingTickets)
          .where(inArray(manufacturingTickets.partRequestId, ids)),
      ])
    : [[], []];
  return requests.map((r) => {
    const ticket = tickets.find((t) => t.partRequestId === r.id);
    return {
      ...r,
      garageName: garageName(r.garageId),
      steps: steps
        .filter((s) => s.partRequestId === r.id)
        .map(({ kind, note, actor, createdAt }) => ({ kind, note, actor, createdAt })),
      ticket: ticket
        ? {
            id: ticket.id,
            reference: ticket.reference,
            status: ticket.status,
            dueAt: ticket.dueAt,
            fulfilledAt: ticket.fulfilledAt,
          }
        : null,
    };
  });
}

export const partsRouter = router({
  /** Requests newest first, with their history and any manufacturing ticket. */
  list: scopedProcedure
    .input(
      z.object({
        vehicleId: vehicleIdSchema.optional(),
        limit: z.number().int().min(1).max(100).default(40),
      }),
    )
    .query(({ ctx, input }) => listRequests(ctx.db, ctx.scope, input)),

  /**
   * The driver says yes. The part is then looked for in order: a garage near the car, the
   * warehouse, and otherwise manufacturing gets a ticket. All in one transaction.
   */
  approve: scopedProcedure
    .input(z.object({ requestId: z.uuid(), position }))
    .mutation(async ({ ctx, input }) => {
      await settleDue(ctx.db, ctx.scope);
      return ctx.db.transaction(async (tx) => {
        const request = await lockRequest(tx, ctx.scope, input.requestId);
        if (request.state !== "awaiting_approval") throw notWaiting(request.state);
        const base = familyOf(request.dtc);
        if (!base) throw new TRPCError({ code: "BAD_REQUEST", message: "This fault has no part" });
        await lockFamily(tx, ctx.scope.id, base);

        const now = new Date();
        const shelves = await garageStock(tx, ctx.scope.id, base);
        const spare = await warehouseStock(tx, ctx.scope.id, base);
        const plan = planSourcing({ position: input.position, garageStock: shelves, warehouseStock: spare });
        const garage = garageName(plan.garageId)!;

        const moved = await move(
          tx,
          request,
          plan.source === "garage" ? "reserved" : plan.source === "warehouse" ? "in_transit" : "on_order",
          {
            source: plan.source,
            garageId: plan.garageId,
            readyAt: plan.source === "warehouse" ? transitReadyAt(now) : null,
          },
        );
        if (!moved) throw notWaiting(request.state);

        const actor = ctx.scope.actor;
        await addStep(tx, moved, "approved", "The driver approved the replacement.", actor);
        if (plan.source === "garage") {
          await addStep(tx, moved, "garage_found", `${garage} has one and is holding it.`, actor);
        } else {
          await addStep(tx, moved, "garage_none", "No garage nearby has the part in stock.", actor);
          if (plan.source === "warehouse")
            await addStep(
              tx,
              moved,
              "warehouse_found",
              `${WAREHOUSE.name} is sending one to ${garage}.`,
              actor,
            );
          else await addStep(tx, moved, "warehouse_none", `${WAREHOUSE.name} is out of stock too.`, actor);
        }

        const events: Parameters<typeof record>[2][] = [
          { type: "parts.approved", data: requestData(moved) },
        ];
        if (plan.source === "manufacturing") {
          const id = crypto.randomUUID();
          const [ticket] = await tx
            .insert(manufacturingTickets)
            .values({
              id,
              demoSessionId: ctx.scope.id,
              partRequestId: moved.id,
              reference: ticketReference(id),
              vin: moved.vin,
              sku: moved.sku,
              partName: moved.partName,
              garageId: plan.garageId,
              dueAt: manufacturingDueAt(now),
            })
            .returning();
          await addStep(
            tx,
            moved,
            "ticket_raised",
            `Ticket ${ticket!.reference} raised with manufacturing, for delivery to ${garage}.`,
            actor,
          );
          events.push({
            type: "parts.ticket_raised",
            data: {
              ...requestData(moved),
              ticketId: ticket!.id,
              reference: ticket!.reference,
              dueAt: ticket!.dueAt.toISOString(),
            },
          });
        } else events.push({ type: "parts.sourced", data: requestData(moved) });
        await record(tx, ctx.scope, ...events);
        return { ...moved, garageName: garage };
      });
    }),

  decline: scopedProcedure
    .input(z.object({ requestId: z.uuid() }))
    .mutation(async ({ ctx, input }) => {
      await settleDue(ctx.db, ctx.scope);
      return ctx.db.transaction(async (tx) => {
        const request = await lockRequest(tx, ctx.scope, input.requestId);
        if (request.state !== "awaiting_approval") throw notWaiting(request.state);
        const moved = await move(tx, request, "declined");
        if (!moved) throw notWaiting(request.state);
        await addStep(tx, moved, "declined", "The driver declined the replacement.", ctx.scope.actor);
        await record(tx, ctx.scope, { type: "parts.declined", data: requestData(moved) });
        return moved;
      });
    }),

  /** Asks the driver again after they declined or did not answer. */
  reopen: scopedProcedure
    .input(z.object({ requestId: z.uuid() }))
    .mutation(async ({ ctx, input }) => {
      await settleDue(ctx.db, ctx.scope);
      try {
        return await ctx.db.transaction(async (tx) => {
          const request = await lockRequest(tx, ctx.scope, input.requestId);
          if (request.state !== "declined" && request.state !== "expired")
            throw new TRPCError({ code: "CONFLICT", message: "Only a declined or lapsed request can be reopened" });
          const moved = await move(tx, request, "awaiting_approval", {
            expiresAt: new Date(Date.now() + APPROVAL_WINDOW_MS),
          });
          if (!moved) throw new TRPCError({ code: "CONFLICT", message: "The request just changed" });
          await addStep(tx, moved, "reopened", "Asked the driver again.", ctx.scope.actor);
          await record(tx, ctx.scope, { type: "parts.approval_requested", data: requestData(moved) });
          return moved;
        });
      } catch (error) {
        if (isUniqueViolation(error))
          throw new TRPCError({ code: "CONFLICT", message: "This fault already has an open request" });
        throw error;
      }
    }),

  /**
   * Manufacturing says the part is made. It is then sent to the garage the ticket names. Called by
   * an operator, or by the manufacturing system with an API key.
   */
  fulfilTicket: scopedProcedure
    .input(z.object({ ticketId: z.uuid() }))
    .mutation(({ ctx, input }) =>
      ctx.db.transaction(async (tx) => {
        const now = new Date();
        const [ticket] = await tx
          .update(manufacturingTickets)
          .set({ status: "fulfilled", fulfilledAt: now })
          .where(
            and(
              eq(manufacturingTickets.id, input.ticketId),
              eq(manufacturingTickets.demoSessionId, ctx.scope.id),
              eq(manufacturingTickets.status, "open"),
            ),
          )
          .returning();
        if (!ticket) throw new TRPCError({ code: "NOT_FOUND", message: "No open ticket with that id" });
        const [request] = await tx
          .select()
          .from(partRequests)
          .where(eq(partRequests.id, ticket.partRequestId))
          .for("update");
        const moved = request && (await move(tx, request, "in_transit", { readyAt: transitReadyAt(now) }));
        if (!moved) throw new TRPCError({ code: "CONFLICT", message: "The request is no longer on order" });
        await addStep(
          tx,
          moved,
          "ticket_fulfilled",
          `Manufacturing delivered ${ticket.reference}. On its way to ${garageName(ticket.garageId)}.`,
          ctx.scope.actor,
        );
        await record(tx, ctx.scope, {
          type: "parts.ticket_fulfilled",
          data: { ...requestData(moved), ticketId: ticket.id, reference: ticket.reference },
        });
        return { ...ticket, readyAt: moved.readyAt };
      }),
    ),
});
