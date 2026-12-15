import { z } from "zod";

import type { Point } from "./geo";
import { GARAGES } from "./service";

/**
 * Parts replacement, as a state machine kept in Postgres. A fault with a replaceable part opens a
 * request that waits for the driver. Once approved, the part is found in order: a nearby garage,
 * then the warehouse, and otherwise a ticket with manufacturing. Each state is a row, so a request
 * survives any number of serverless restarts, and the waits (the driver, a delivery) need nothing
 * running in the meantime.
 */

export const PART_REQUEST_STATES = [
  "awaiting_approval",
  "declined",
  "expired",
  "on_order",
  "in_transit",
  "reserved",
  "booked",
  "completed",
  "cancelled",
] as const;
export const partRequestStateSchema = z.enum(PART_REQUEST_STATES);
export type PartRequestState = z.infer<typeof partRequestStateSchema>;

/** States that still need something to happen. At most one per vehicle and fault. */
export const OPEN_PART_REQUEST_STATES = [
  "awaiting_approval",
  "on_order",
  "in_transit",
  "reserved",
  "booked",
] as const satisfies readonly PartRequestState[];

export const PART_REQUEST_TRANSITIONS: Record<PartRequestState, readonly PartRequestState[]> = {
  // Approval goes straight to wherever the part was found. A breakdown can also be booked directly.
  awaiting_approval: ["declined", "expired", "reserved", "in_transit", "on_order", "booked", "cancelled"],
  declined: ["awaiting_approval", "cancelled"],
  expired: ["awaiting_approval", "cancelled"],
  on_order: ["in_transit", "cancelled"],
  in_transit: ["reserved", "cancelled"],
  reserved: ["booked", "cancelled"],
  booked: ["completed", "cancelled"],
  completed: [],
  cancelled: [],
};

export const canTransition = (from: PartRequestState, to: PartRequestState) =>
  PART_REQUEST_TRANSITIONS[from].includes(to);

export const PART_SOURCES = ["garage", "warehouse", "manufacturing"] as const;
export const partSourceSchema = z.enum(PART_SOURCES);
export type PartSource = z.infer<typeof partSourceSchema>;

export const PART_REQUEST_STATE_LABEL: Record<PartRequestState, string> = {
  awaiting_approval: "Waiting for the driver",
  declined: "Declined by the driver",
  expired: "No answer from the driver",
  on_order: "Ordered from manufacturing",
  in_transit: "On its way to the garage",
  reserved: "Held at the garage",
  booked: "Garage visit booked",
  completed: "Replaced",
  cancelled: "Cancelled",
};

/** What happened to a request, one row each, for the driver and operators to follow. */
export const PART_STEP_KINDS = [
  "requested",
  "approved",
  "declined",
  "expired",
  "reopened",
  "garage_found",
  "garage_none",
  "warehouse_found",
  "warehouse_none",
  "ticket_raised",
  "ticket_fulfilled",
  "arrived",
  "booked",
  "completed",
  "cancelled",
] as const;
export type PartStepKind = (typeof PART_STEP_KINDS)[number];

/** The driver has two days to answer before the request lapses. */
export const APPROVAL_WINDOW_MS = 48 * 3_600_000;
/** Garages this close to the car count as nearby. */
export const NEARBY_GARAGE_KM = 10;
/** How long manufacturing quotes for a part it has to make. */
export const MANUFACTURING_LEAD_DAYS = 10;

export const WAREHOUSE = {
  id: "w-central",
  name: "Central Parts Warehouse",
  /** A same-day courier, shortened so a demo can watch it arrive. */
  transitMinutes: 2,
  /** Units in stock by part family. */
  stock: {
    "17-114": 1,
    "13-621": 4,
    "12-137": 6,
    "34-526": 3,
    "12-905": 2,
    "65-770": 0,
    "36-122": 20,
  } as Record<string, number>,
};

export type Sourcing =
  | { source: "garage"; garageId: string }
  | { source: "warehouse" | "manufacturing"; garageId: string };

const distanceKm = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y) / 1000;

/**
 * Where the part comes from. `garageStock` is what each garage has left of the part family, and
 * `warehouseStock` the same for the warehouse. A part that has to travel goes to the garage nearest
 * the car, whether or not that garage counts as nearby.
 */
export function planSourcing(input: {
  position: Point;
  garageStock: Record<string, number>;
  warehouseStock: number;
}): Sourcing {
  const byDistance = GARAGES.map((g) => ({ id: g.id, km: distanceKm(g.position, input.position) }))
    .sort((a, b) => a.km - b.km);
  const stocked = byDistance.find(
    (g) => g.km <= NEARBY_GARAGE_KM && (input.garageStock[g.id] ?? 0) > 0,
  );
  if (stocked) return { source: "garage", garageId: stocked.id };
  const nearest = byDistance[0]!.id;
  return input.warehouseStock > 0
    ? { source: "warehouse", garageId: nearest }
    : { source: "manufacturing", garageId: nearest };
}

export const transitReadyAt = (now: Date) => new Date(now.getTime() + WAREHOUSE.transitMinutes * 60_000);
export const manufacturingDueAt = (now: Date) =>
  new Date(now.getTime() + MANUFACTURING_LEAD_DAYS * 86_400_000);

/**
 * Moves that only need time to pass. They are applied whenever requests are read, so no timer has
 * to run in between.
 */
export function dueTransition(
  request: { state: PartRequestState; expiresAt: Date; readyAt: Date | null },
  now: Date,
): Extract<PartRequestState, "expired" | "reserved"> | null {
  if (request.state === "awaiting_approval" && request.expiresAt <= now) return "expired";
  if (request.state === "in_transit" && request.readyAt && request.readyAt <= now) return "reserved";
  return null;
}

/** A short reference manufacturing can quote back. */
export const ticketReference = (id: string) => `MFG-${id.slice(0, 8).toUpperCase()}`;
