import {
  canarySize,
  childClusters,
  DRIVER_VEHICLE_ID,
  FLEET_TOTAL,
  H3_RES,
  HERO_FLEET,
  HOME_METRO,
} from "@vehicle-monitoring/voc-core";
import { healthPassports, incidents } from "@vehicle-monitoring/db/schema/voc";
import { count, eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";

import { MAX_DEMO_INCIDENTS } from "../src/routers/fleet";
import { MAX_DEMO_PASSPORTS } from "../src/routers/vehicle";
import { type Caller, createCaller, testDb } from "./setup";

let api: Caller;
let db: Awaited<ReturnType<typeof testDb>>;
let demoSessionId: string;

const district = childClusters(HOME_METRO).reduce((a, b) => (a.vehicles > b.vehicles ? a : b));
const cell = childClusters(district.cell)[0]!.cell;
const parked = { gear: "P" as const, speedKph: 0 };

beforeAll(async () => {
  db = await testDb();
  api = createCaller({ db, session: null });
}, 60_000);
beforeEach(() => {
  demoSessionId = crypto.randomUUID();
});

async function report(vehicleId: string, dtc: "P0118" | "U0100" | "C0750") {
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

async function signOff() {
  await api.ota.approveRelease({ demoSessionId, role: "homologation", approver: "Ada" });
  await api.ota.approveRelease({ demoSessionId, role: "cybersecurity", approver: "Grace" });
}

describe("fleet", () => {
  it("counts faults by hexagon and keeps sessions apart", async () => {
    const id = await report(DRIVER_VEHICLE_ID, "P0118");
    await api.fleet.reportIncident({
      demoSessionId,
      vehicleId: DRIVER_VEHICLE_ID,
      id,
      dtc: "P0118",
      cell,
      speedKph: 40,
      busLoadPct: 15,
    });
    const metros = await api.fleet.getClusters({ demoSessionId, resolution: H3_RES.metro });
    expect(metros.reduce((a, c) => a + c.vehicles, 0)).toBe(FLEET_TOTAL);
    expect(metros.find((c) => c.cell === HOME_METRO)?.openIncidents).toBe(1);
    const streets = await api.fleet.getClusters({
      demoSessionId,
      resolution: H3_RES.street,
      parent: district.cell,
    });
    expect(streets.find((c) => c.cell === cell)?.openIncidents).toBe(1);

    const other = crypto.randomUUID();
    expect(await api.fleet.listIncidents({ demoSessionId: other })).toEqual([]);
    await api.fleet.resetDemo({ demoSessionId: other });
    expect(await api.fleet.listIncidents({ demoSessionId })).toHaveLength(1);
  });

  it("rejects combustion faults on electric vehicles and bad cluster parents", async () => {
    await expect(
      api.fleet.reportIncident({
        demoSessionId,
        vehicleId: DRIVER_VEHICLE_ID,
        id: crypto.randomUUID(),
        dtc: "P0302",
        cell,
        speedKph: 0,
        busLoadPct: 15,
      }),
    ).rejects.toThrow("does not apply to EV");
    await expect(
      api.fleet.getClusters({ demoSessionId, resolution: 9, parent: HOME_METRO }),
    ).rejects.toThrow();
  });

  it("frees the booking when its fault is closed, so the next one can be booked", async () => {
    const vehicleId = DRIVER_VEHICLE_ID;
    const query = { demoSessionId, vehicleId, dtc: "C0750" as const, position: { x: 0, y: 0 } };
    for (let round = 0; round < 2; round++) {
      const incidentId = await report(vehicleId, "C0750");
      const { garages } = await api.service.findGarages(query);
      const slot = garages[0]!.slots[0]!;
      await api.service.bookOrder({
        demoSessionId, vehicleId, dtc: "C0750", incidentId, garageId: garages[0]!.id, slot,
      });
      expect(await api.service.listOpenOrders({ demoSessionId })).toHaveLength(1);
      await api.fleet.closeIncident({ demoSessionId, id: incidentId });
      expect(await api.service.listOpenOrders({ demoSessionId })).toEqual([]);
    }
  });

  it("caps how many faults one demo keeps", async () => {
    await report(DRIVER_VEHICLE_ID, "P0118");
    const [first] = await db.select().from(incidents).where(eq(incidents.demoSessionId, demoSessionId));
    await db.insert(incidents).values(
      Array.from({ length: MAX_DEMO_INCIDENTS - 1 }, () => ({ ...first!, id: crypto.randomUUID() })),
    );
    await expect(report(DRIVER_VEHICLE_ID, "P0118")).rejects.toThrow(`up to ${MAX_DEMO_INCIDENTS}`);
  });

  it("stores a waterlogged road", async () => {
    const hazard = {
      id: crypto.randomUUID(), kind: "waterlogging" as const, cell, lat: 48.1, lng: 11.5, reportedBy: DRIVER_VEHICLE_ID,
    };
    await api.fleet.reportHazard({ demoSessionId, hazard });
    expect(await api.fleet.listHazards({ demoSessionId })).toMatchObject([{ kind: "waterlogging" }]);
  });

  it("confirms a known hazard instead of duplicating it", async () => {
    const hazard = {
      id: crypto.randomUUID(),
      kind: "pothole" as const,
      cell,
      lat: 48.1,
      lng: 11.5,
      reportedBy: DRIVER_VEHICLE_ID,
    };
    await api.fleet.reportHazard({ demoSessionId, hazard });
    const again = await api.fleet.reportHazard({
      demoSessionId,
      hazard: { ...hazard, id: crypto.randomUUID() },
    });
    expect(again).toEqual({ id: hazard.id, confirmations: 2 });
  });
});

describe("OTA", () => {
  it("records NRC 0x22 while moving, then canary, then promotion", async () => {
    const vehicleId = HERO_FLEET[6]!.id;
    const incidentId = await report(vehicleId, "U0100");
    const target = { demoSessionId, vehicleId, district: district.cell, incidentId, socPct: 60 };

    const refused = await api.ota.deployCanary({ ...target, motion: { gear: "D", speedKph: 47 } });
    expect(refused).toMatchObject({ accepted: false, nrc: "0x22", rollout: { stage: "blocked" } });

    await signOff();
    const started = await api.ota.deployCanary({ ...target, motion: parked });
    expect(started).toMatchObject({ accepted: true, rollout: { stage: "canary", percent: 5 } });

    const health = { sampled: canarySize(district.vehicles), failed: 0, meanBusLoadPct: 15 };
    const done = await api.ota.completeCanary({
      demoSessionId,
      rolloutId: started.rollout.id,
      health,
    });
    expect(done).toMatchObject({ stage: "promoted", percent: 100 });
    const [incident] = await api.fleet.listIncidents({ demoSessionId });
    expect(incident?.status).toBe("resolved");
    const districts = await api.fleet.getClusters({
      demoSessionId,
      resolution: 7,
      parent: HOME_METRO,
    });
    expect(districts.find((c) => c.cell === district.cell)?.patchedVersion).toBe("4.2.2");

    await expect(
      api.ota.completeCanary({ demoSessionId, rolloutId: started.rollout.id, health }),
    ).rejects.toThrow("already promoted");
    await expect(
      api.ota.completeCanary({
        demoSessionId: crypto.randomUUID(),
        rolloutId: started.rollout.id,
        health,
      }),
    ).rejects.toThrow("Unknown rollout");
  });

  it("rolls back an unhealthy canary and leaves the fault open", async () => {
    const vehicleId = HERO_FLEET[6]!.id;
    const incidentId = await report(vehicleId, "U0100");
    await signOff();
    const { rollout } = await api.ota.deployCanary({
      demoSessionId,
      vehicleId,
      district: district.cell,
      incidentId,
      motion: parked,
      socPct: 60,
    });
    const size = canarySize(district.vehicles);
    const done = await api.ota.completeCanary({
      demoSessionId,
      rolloutId: rollout.id,
      health: { sampled: size, failed: Math.ceil(size / 10), meanBusLoadPct: 15 },
    });
    expect(done.stage).toBe("rolled_back");
    const [incident] = await api.fleet.listIncidents({ demoSessionId });
    expect(incident?.status).toBe("open");
  });

  it("still deploys when the referenced incident was never saved", async () => {
    await signOff();
    const result = await api.ota.deployCanary({
      demoSessionId,
      vehicleId: HERO_FLEET[6]!.id,
      district: district.cell,
      incidentId: crypto.randomUUID(),
      motion: parked,
      socPct: 60,
    });
    expect(result.rollout.incidentId).toBeNull();
  });
});

describe("release governance", () => {
  const deploy = (extra: { vehicleId?: string; socPct?: number } = {}) =>
    api.ota.deployCanary({
      demoSessionId,
      vehicleId: HERO_FLEET[6]!.id,
      district: district.cell,
      motion: parked,
      socPct: 60,
      ...extra,
    });

  it("blocks a canary until two different people have signed", async () => {
    await expect(deploy()).rejects.toThrow("homologation and cybersecurity");
    await api.ota.approveRelease({ demoSessionId, role: "homologation", approver: "Ada" });
    await expect(deploy()).rejects.toThrow("sign-off from cybersecurity");
    await expect(
      api.ota.approveRelease({ demoSessionId, role: "cybersecurity", approver: " ada " }),
    ).rejects.toThrow("second person");
    await expect(
      api.ota.approveRelease({ demoSessionId, role: "homologation", approver: "Linus" }),
    ).rejects.toThrow("already signed");
    const approvals = await api.ota.approveRelease({
      demoSessionId,
      role: "cybersecurity",
      approver: "Grace",
    });
    expect(approvals.map((a) => a.approver)).toEqual(["Ada", "Grace"]);
    expect((await deploy()).accepted).toBe(true);
    // Refused attempts for a missing signature leave no rollout behind.
    expect(await api.ota.list({ demoSessionId })).toHaveLength(1);
  });

  it("holds the two-person rule when both signatures arrive at once", async () => {
    const results = await Promise.allSettled(
      (["homologation", "cybersecurity"] as const).map((role) =>
        api.ota.approveRelease({ demoSessionId, role, approver: "Ada" }),
      ),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    await expect(deploy()).rejects.toThrow("still needs sign-off");
  });

  it("keeps sign-offs per session and clears them on reset", async () => {
    await signOff();
    const other = await api.ota.governance({ demoSessionId: crypto.randomUUID() });
    expect(other.approvals).toEqual([]);
    expect(other.manifestSha256).toMatch(/^[0-9a-f]{64}$/);
    await api.fleet.resetDemo({ demoSessionId });
    expect((await api.ota.governance({ demoSessionId })).approvals).toEqual([]);
  });

  it("refuses an electric car without the power reserve", async () => {
    await signOff();
    expect(await deploy({ vehicleId: DRIVER_VEHICLE_ID, socPct: 12 })).toMatchObject({
      accepted: false,
      rollout: { stage: "blocked", reason: "battery is at 12%, below 20%" },
    });
  });
});

describe("geofences", () => {
  const zone = () => ({
    id: crypto.randomUUID(),
    name: "Depot",
    kind: "speed_limit" as const,
    center: cell,
    rings: 1,
    limitKph: 20,
  });

  it("stores, lists and removes zones within one session", async () => {
    const mine = zone();
    await api.geofence.create({ demoSessionId, zone: mine });
    await api.geofence.create({ demoSessionId, zone: mine });
    expect(await api.geofence.list({ demoSessionId })).toEqual([mine]);
    const stranger = crypto.randomUUID();
    expect(await api.geofence.list({ demoSessionId: stranger })).toEqual([]);
    await api.geofence.remove({ demoSessionId: stranger, id: mine.id });
    expect(await api.geofence.list({ demoSessionId })).toHaveLength(1);
    await api.geofence.remove({ demoSessionId, id: mine.id });
    expect(await api.geofence.list({ demoSessionId })).toEqual([]);
  });

  it("rejects invalid zones and caps how many a session keeps", async () => {
    await expect(
      api.geofence.create({ demoSessionId, zone: { ...zone(), limitKph: null } }),
    ).rejects.toThrow();
    for (let i = 0; i < 12; i++) await api.geofence.create({ demoSessionId, zone: zone() });
    await expect(api.geofence.create({ demoSessionId, zone: zone() })).rejects.toThrow("up to 12");
  });
});

describe("service", () => {
  it("books VIN-exact stock once, completes it and feeds the passport", async () => {
    const vehicleId = DRIVER_VEHICLE_ID;
    const incidentId = await report(vehicleId, "P0118");
    const query = { demoSessionId, vehicleId, dtc: "P0118" as const, position: { x: 0, y: 0 } };
    const { part, garages } = await api.service.findGarages(query);
    expect(part.sku).toBe("17-114-E1-B");
    expect(garages.at(-1)?.stock).toBe(0);

    const garage = garages[0]!;
    const booking = {
      demoSessionId,
      vehicleId,
      dtc: "P0118" as const,
      incidentId,
      garageId: garage.id,
      slot: garage.slots[0]!,
    };
    await expect(
      api.service.bookOrder({ ...booking, garageId: garages.at(-1)!.id }),
    ).rejects.toThrow("in stock");
    const order = await api.service.bookOrder(booking);
    expect(order.status).toBe("booked");
    await expect(api.service.bookOrder(booking)).rejects.toThrow("already booked");
    await expect(
      api.service.bookOrder({ ...booking, slot: garage.slots[1]! }),
    ).rejects.toThrow("already booked");

    const after = await api.service.findGarages(query);
    const same = after.garages.find((g) => g.id === garage.id)!;
    expect(same.stock).toBe(garage.stock - 1);
    expect(same.slots).not.toContain(booking.slot);

    await api.service.completeOrder({ demoSessionId, orderId: order.id });
    const passport = await api.vehicle.issuePassport({
      demoSessionId,
      vehicleId,
      wear: { brakePads: 0.3, tyres: 0.4, battery: 0.2, coolingValve: 0.02 },
      dtcs: [],
      odometerKm: 41_000,
      firmware: "4.2.1",
    });
    expect(passport.snapshot).toMatchObject({
      incidentsTotal: 1,
      incidentsResolved: 1,
      servicesCompleted: 1,
    });
    expect(passport.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    const history = await api.vehicle.inspect({ demoSessionId, vehicleId });
    expect(history.passport?.id).toBe(passport.id);
    expect(history.orders[0]?.status).toBe("completed");
  });

  it("keeps only the newest passports of a demo car", async () => {
    const vehicleId = DRIVER_VEHICLE_ID;
    const issue = () =>
      api.vehicle.issuePassport({
        demoSessionId,
        vehicleId,
        wear: { brakePads: 0.3, tyres: 0.4, battery: 0.2, coolingValve: 0.02 },
        dtcs: [],
        odometerKm: 41_000,
        firmware: "4.2.1",
      });
    for (let i = 0; i < MAX_DEMO_PASSPORTS; i++) await issue();
    const latest = await issue();
    const [kept] = await db
      .select({ total: count() })
      .from(healthPassports)
      .where(eq(healthPassports.demoSessionId, demoSessionId));
    expect(kept?.total).toBe(MAX_DEMO_PASSPORTS);
    expect((await api.vehicle.inspect({ demoSessionId, vehicleId })).passport?.id).toBe(latest.id);
  });
});
