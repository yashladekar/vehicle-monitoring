import { describe, expect, it } from "vitest";

import {
  canTransition,
  dueTransition,
  GARAGES,
  OPEN_PART_REQUEST_STATES,
  PART_REQUEST_STATES,
  PART_REQUEST_TRANSITIONS,
  planSourcing,
} from "../src";

const nordring = GARAGES.find((g) => g.id === "g-nordring")!;
const none = Object.fromEntries(GARAGES.map((g) => [g.id, 0]));

describe("parts state machine", () => {
  it("ends only in completed or cancelled, and every open state can still be cancelled", () => {
    for (const state of PART_REQUEST_STATES)
      if (PART_REQUEST_TRANSITIONS[state].length === 0)
        expect(["completed", "cancelled"]).toContain(state);
    for (const state of OPEN_PART_REQUEST_STATES) expect(canTransition(state, "cancelled")).toBe(true);
    expect(canTransition("on_order", "reserved")).toBe(false);
    expect(canTransition("completed", "awaiting_approval")).toBe(false);
  });

  it("prefers the nearest garage with stock, then the warehouse, then manufacturing", () => {
    const stocked = { ...none, "g-westpark": 1, "g-nordring": 1 };
    expect(planSourcing({ position: nordring.position, garageStock: stocked, warehouseStock: 5 })).toEqual({
      source: "garage",
      garageId: "g-nordring",
    });
    expect(planSourcing({ position: nordring.position, garageStock: none, warehouseStock: 1 })).toEqual({
      source: "warehouse",
      garageId: "g-nordring",
    });
    expect(planSourcing({ position: nordring.position, garageStock: none, warehouseStock: 0 })).toEqual({
      source: "manufacturing",
      garageId: "g-nordring",
    });
  });

  it("does not count a far-away garage as nearby", () => {
    const far = { x: 50_000, y: 50_000 };
    expect(
      planSourcing({ position: far, garageStock: { ...none, "g-sudtor": 4 }, warehouseStock: 1 }).source,
    ).toBe("warehouse");
  });

  it("lapses unanswered requests and lands parts on time", () => {
    const now = new Date("2026-12-15T12:00:00Z");
    const past = new Date(now.getTime() - 1);
    const future = new Date(now.getTime() + 1);
    expect(dueTransition({ state: "awaiting_approval", expiresAt: past, readyAt: null }, now)).toBe("expired");
    expect(dueTransition({ state: "awaiting_approval", expiresAt: future, readyAt: null }, now)).toBeNull();
    expect(dueTransition({ state: "in_transit", expiresAt: past, readyAt: past }, now)).toBe("reserved");
    expect(dueTransition({ state: "in_transit", expiresAt: past, readyAt: future }, now)).toBeNull();
    expect(dueTransition({ state: "reserved", expiresAt: past, readyAt: past }, now)).toBeNull();
  });
});
