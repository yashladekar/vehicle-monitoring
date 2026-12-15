import {
  childClusters,
  DRIVER_VEHICLE_ID,
  HERO_FLEET,
  HOME_METRO,
  WAREHOUSE,
} from "@vehicle-monitoring/voc-core";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { type Caller, createCaller, testDb } from "./setup";

let api: Caller;
let demoSessionId: string;

const district = childClusters(HOME_METRO).reduce((a, b) => (a.vehicles > b.vehicles ? a : b));
const cell = childClusters(district.cell)[0]!.cell;
const position = { x: 0, y: 0 };
const OTHER_VEHICLE_ID = HERO_FLEET.find((v) => v.id !== DRIVER_VEHICLE_ID)!.id;

beforeAll(async () => {
  api = createCaller({ db: await testDb(), session: null });
}, 60_000);
beforeEach(() => {
  demoSessionId = crypto.randomUUID();
});
afterEach(() => {
  vi.useRealTimers();
});

async function fault(vehicleId = DRIVER_VEHICLE_ID, dtc: "P0118" | "U0100" = "P0118") {
  const id = crypto.randomUUID();
  await api.fleet.reportIncident({
    demoSessionId,
    vehicleId,
    id,
    dtc,
    cell,
    speedKph: 40,
    busLoadPct: 15,
  });
  return id;
}

async function request(vehicleId = DRIVER_VEHICLE_ID) {
  const [found] = await api.parts.list({ demoSessionId, vehicleId });
  return found!;
}

/** Books the first free slot at the request's garage and completes the visit. */
async function bookAndFinish(incidentId: string, garageId: string) {
  const { garages } = await api.service.findGarages({
    demoSessionId,
    vehicleId: DRIVER_VEHICLE_ID,
    dtc: "P0118",
    position,
  });
  const order = await api.service.bookOrder({
    demoSessionId,
    vehicleId: DRIVER_VEHICLE_ID,
    dtc: "P0118",
    incidentId,
    garageId,
    slot: garages.find((g) => g.id === garageId)!.slots[0]!,
  });
  await api.service.completeOrder({ demoSessionId, orderId: order.id });
}

const later = (minutes: number) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.now() + minutes * 60_000);
};

describe("parts replacement", () => {
  it("asks the driver about a part, never about an over-the-air fix", async () => {
    await fault(DRIVER_VEHICLE_ID, "U0100");
    expect(await api.parts.list({ demoSessionId })).toEqual([]);

    await fault();
    await fault(); // The same fault again does not ask twice.
    const requests = await api.parts.list({ demoSessionId });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      state: "awaiting_approval",
      sku: "17-114-E1-B",
      source: null,
      steps: [{ kind: "requested" }],
    });
  });

  it("takes a nearby garage's stock first, then the warehouse, then manufacturing", async () => {
    // 1. The one garage that stocks the valve holds it.
    let incidentId = await fault();
    let part = await request();
    await api.parts.approve({ demoSessionId, requestId: part.id, position });
    part = await request();
    expect(part).toMatchObject({ state: "reserved", source: "garage", garageId: "g-nordring" });
    expect(part.steps.map((s) => s.kind)).toEqual(["requested", "approved", "garage_found"]);

    // The held part is not on the shelf for anyone else, and only that garage can fit it.
    const { garages } = await api.service.findGarages({
      demoSessionId,
      vehicleId: DRIVER_VEHICLE_ID,
      dtc: "P0118",
      position,
    });
    expect(garages.find((g) => g.id === "g-nordring")!.stock).toBe(0);
    await expect(bookAndFinish(incidentId, "g-westpark")).rejects.toThrow("held at Nordring");
    await bookAndFinish(incidentId, "g-nordring");
    expect((await request()).state).toBe("completed");

    // 2. No garage has another, so the warehouse sends its only one.
    incidentId = await fault();
    part = await request();
    await api.parts.approve({ demoSessionId, requestId: part.id, position });
    part = await request();
    expect(part).toMatchObject({ state: "in_transit", source: "warehouse" });
    expect(part.steps.map((s) => s.kind)).toContain("warehouse_found");
    await expect(bookAndFinish(incidentId, part.garageId!)).rejects.toThrow("not reached");

    later(WAREHOUSE.transitMinutes + 1);
    part = await request();
    expect(part.state).toBe("reserved");
    expect(part.steps.at(-1)?.kind).toBe("arrived");
    await bookAndFinish(incidentId, part.garageId!);
    vi.useRealTimers();

    // 3. Nothing left anywhere: manufacturing gets a ticket.
    await fault();
    part = await request();
    await api.parts.approve({ demoSessionId, requestId: part.id, position });
    part = await request();
    expect(part.state).toBe("on_order");
    expect(part.ticket).toMatchObject({ status: "open", reference: expect.stringMatching(/^MFG-/) });
    expect(part.steps.map((s) => s.kind).slice(-3)).toEqual([
      "garage_none",
      "warehouse_none",
      "ticket_raised",
    ]);

    await api.parts.fulfilTicket({ demoSessionId, ticketId: part.ticket!.id });
    await expect(
      api.parts.fulfilTicket({ demoSessionId, ticketId: part.ticket!.id }),
    ).rejects.toThrow("No open ticket");
    part = await request();
    expect(part).toMatchObject({ state: "in_transit", ticket: { status: "fulfilled" } });
  });

  it("gives the last unit to only one of two cars approving at once", async () => {
    await fault(DRIVER_VEHICLE_ID);
    await fault(OTHER_VEHICLE_ID);
    const [a, b] = await Promise.all([request(DRIVER_VEHICLE_ID), request(OTHER_VEHICLE_ID)]);
    await Promise.all([
      api.parts.approve({ demoSessionId, requestId: a.id, position }),
      api.parts.approve({ demoSessionId, requestId: b.id, position }),
    ]);
    const sources = (await api.parts.list({ demoSessionId })).map((r) => r.source).sort();
    expect(sources).toEqual(["garage", "warehouse"]);
  });

  it("lets the driver decline and change their mind, and only answers once", async () => {
    await fault();
    const part = await request();
    await api.parts.decline({ demoSessionId, requestId: part.id });
    await expect(
      api.parts.approve({ demoSessionId, requestId: part.id, position }),
    ).rejects.toThrow("no longer waiting");
    await api.parts.reopen({ demoSessionId, requestId: part.id });
    await api.parts.approve({ demoSessionId, requestId: part.id, position });
    expect((await request()).steps.map((s) => s.kind)).toEqual([
      "requested",
      "declined",
      "reopened",
      "approved",
      "garage_found",
    ]);
  });

  it("lapses after two days without an answer", async () => {
    await fault();
    later(49 * 60);
    const part = await request();
    expect(part.state).toBe("expired");
    await expect(
      api.parts.approve({ demoSessionId, requestId: part.id, position }),
    ).rejects.toThrow("no longer waiting");
  });

  it("stops the request and its ticket when the fault clears", async () => {
    // Use up the garage and warehouse units, so the next request goes to manufacturing.
    for (let i = 0; i < 2; i++) {
      const incidentId = await fault();
      const part = await request();
      await api.parts.approve({ demoSessionId, requestId: part.id, position });
      later((WAREHOUSE.transitMinutes + 1) * (i + 1));
      await bookAndFinish(incidentId, (await request()).garageId!);
    }
    const incidentId = await fault();
    const part = await request();
    await api.parts.approve({ demoSessionId, requestId: part.id, position });

    await api.fleet.closeIncident({ demoSessionId, id: incidentId });
    expect(await request()).toMatchObject({ state: "cancelled", ticket: { status: "cancelled" } });
  });

  it("is cleared with the rest of the demo", async () => {
    await fault();
    await api.fleet.resetDemo({ demoSessionId });
    expect(await api.parts.list({ demoSessionId })).toEqual([]);
  });
});
