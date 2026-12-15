import type { Database } from "@vehicle-monitoring/db";
import { socActions, socAlerts, socMembers } from "@vehicle-monitoring/db/schema/soc";
import { type AlertReport, HERO_FLEET, type SocRole } from "@vehicle-monitoring/voc-core";
import { eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  DEMO_ALERT_WINDOW_MS,
  MAX_ALERTS_PER_SESSION,
  MAX_DEMO_ALERTS_PER_WINDOW,
} from "../src/routers/security";
import { type Caller, createCaller, signUp, testDb } from "./setup";

const ADMIN = "boss@example.test";
const ADMIN_ID = "admin";
const CAR = HERO_FLEET[20]!.id;

let db: Database;
let vehicleApp: Caller;
let as: Record<SocRole | "stranger" | "analyst2", Caller>;
let demoSessionId: string;

beforeAll(async () => {
  db = await testDb();
  vehicleApp = createCaller({ db, session: null });
  const account = async (id: string, role?: SocRole, email = `${id}@example.test`) => {
    const caller = await signUp(db, id, { socAdminUserId: ADMIN_ID }, email);
    if (role) await db.insert(socMembers).values({ userId: id, role });
    return caller;
  };
  as = {
    viewer: await account("viewer", "viewer"),
    analyst: await account("analyst", "analyst"),
    analyst2: await account("analyst2", "analyst"),
    lead: await account("lead", "lead"),
    admin: await account("admin", undefined, ADMIN),
    stranger: await account("stranger"),
  };
}, 60_000);

beforeEach(async () => {
  demoSessionId = crypto.randomUUID();
  await db.delete(socAlerts);
});

const report = (patch: Partial<AlertReport> = {}): AlertReport => ({
  sourceId: crypto.randomUUID(),
  vehicleId: CAR,
  kind: "fuzz",
  state: "open",
  findings: [{ rule: "unknown_id", canId: null, frames: 12, evidence: "12 frames on 12 IDs" }],
  detectedInS: 1.4,
  containedInS: null,
  blockedFrames: 0,
  context: { firmware: "4.2.1", speedKph: 40, gear: "D", busLoadPct: 20, cell: "x", dtcs: [] },
  ...patch,
});
const send = (...alerts: AlertReport[]) => vehicleApp.security.sync({ demoSessionId, alerts });
const only = async () => (await as.viewer.soc.alerts({ status: "all" })).alerts[0]!;

describe("access", () => {
  it("keeps out visitors and accounts without a role", async () => {
    await expect(vehicleApp.soc.me()).rejects.toThrow("Authentication required");
    await expect(vehicleApp.soc.alerts({})).rejects.toThrow("Authentication required");
    expect((await as.stranger.soc.me()).role).toBeNull();
    await expect(as.stranger.soc.alerts({})).rejects.toThrow("do not have access");
  });

  it("knows the fixed admin by account, so the admin's email gives nothing", async () => {
    const config = { socAdminUserId: ADMIN_ID };
    const impostor = await signUp(db, "impostor", config, ADMIN.toUpperCase());
    expect((await impostor.soc.me()).role).toBeNull();
    expect((await as.admin.soc.me()).role).toBe("admin");
  });

  it("gives each role exactly its own actions", async () => {
    await send(report());
    const { id } = await only();
    await expect(as.viewer.soc.addNote({ id, text: "hello" })).rejects.toThrow("role");
    await expect(as.viewer.soc.logExport({ id })).rejects.toThrow("role");
    await expect(
      as.viewer.soc.respond({ id, action: "isolate", reason: "because" }),
    ).rejects.toThrow("role");
    await expect(as.analyst.soc.audit({})).rejects.toThrow("role");
    await expect(
      as.analyst.soc.resolve({ id, resolution: "exercise", summary: "done" }),
    ).rejects.toThrow("role");
    await expect(as.lead.soc.team()).rejects.toThrow("role");
    await expect(as.lead.soc.setRole({ userId: "stranger", role: "admin" })).rejects.toThrow("role");
    await as.lead.soc.audit({});
    await as.admin.soc.team();
  });

  it("applies and removes roles at once, and protects admins", async () => {
    await as.admin.soc.setRole({ userId: "stranger", role: "analyst" });
    await send(report());
    const { id } = await only();
    await as.stranger.soc.assign({ id, userId: "stranger" });
    await as.admin.soc.setRole({ userId: "stranger", role: null });
    await expect(as.stranger.soc.alerts({})).rejects.toThrow("do not have access");
    expect((await only()).assigneeId).toBeNull();

    await expect(as.admin.soc.setRole({ userId: "admin", role: "viewer" })).rejects.toThrow("own");
    await as.admin.soc.setRole({ userId: "stranger", role: "admin" });
    await expect(as.stranger.soc.setRole({ userId: "admin", role: null })).rejects.toThrow(
      "server settings",
    );
    await as.admin.soc.setRole({ userId: "stranger", role: null });
    const { events } = await as.lead.soc.audit({});
    expect(events[0]).toMatchObject({ actorName: "admin", type: "role" });
  });
});

describe("reports from vehicles", () => {
  it("stores an alert once, sets severity itself and hides the session id", async () => {
    const alert = report({ kind: "flood" });
    await send(alert);
    await send(alert);
    const list = await as.viewer.soc.alerts({});
    expect(list.total).toBe(1);
    expect(list.alerts[0]).toMatchObject({ severity: "critical", live: true, caseStatus: "new" });
    expect(JSON.stringify(await as.viewer.soc.alert({ id: list.alerts[0]!.id }))).not.toContain(
      demoSessionId,
    );
  });

  it("never moves backwards, and survives a demo reset", async () => {
    const alert = report();
    await send(alert);
    await send({ ...alert, state: "contained", containedInS: 6.2 });
    await send({ ...alert, state: "open" });
    expect(await only()).toMatchObject({ vehicleState: "contained", containedInS: 6.2 });
    await send({ ...alert, state: "closed", findings: [] });
    await vehicleApp.fleet.resetDemo({ demoSessionId });
    const { alert: stored, events } = await as.viewer.soc.alert({ id: (await only()).id });
    expect(stored).toMatchObject({ vehicleState: "closed", live: false });
    expect(stored.findings).toHaveLength(1);
    expect(events.map((e) => e.type).sort()).toEqual(["closed", "contained", "detected"]);
  });

  it("recognises a flood that survived a page reload, but only within its session", async () => {
    await send(report({ kind: "flood", state: "contained" }));
    const again = report({ kind: "flood", state: "contained", detectedInS: null });
    await send(again);
    expect((await as.viewer.soc.alerts({})).total).toBe(1);
    await vehicleApp.security.sync({
      demoSessionId: crypto.randomUUID(),
      alerts: [{ ...again, sourceId: crypto.randomUUID() }],
    });
    expect((await as.viewer.soc.alerts({})).total).toBe(2);
  });

  it("limits how many alerts one browser can create", async () => {
    for (let i = 0; i < MAX_ALERTS_PER_SESSION; i += 25) {
      await send(...Array.from({ length: 30 }, () => report()));
      // Spread over time, so only the limit per browser applies.
      await db.update(socAlerts).set({ detectedAt: new Date(Date.now() - DEMO_ALERT_WINDOW_MS) });
    }
    expect((await as.viewer.soc.alerts({})).total).toBe(MAX_ALERTS_PER_SESSION);
  });

  it("limits new alerts from all demos together, but not from workspaces", async () => {
    for (let i = 0; i < MAX_DEMO_ALERTS_PER_WINDOW; i += 25)
      await vehicleApp.security.sync({
        demoSessionId: crypto.randomUUID(),
        alerts: Array.from({ length: 30 }, () => report()),
      });
    expect((await as.viewer.soc.alerts({})).total).toBe(MAX_DEMO_ALERTS_PER_WINDOW);

    const { id } = await as.analyst.workspace.create({ name: "Depot", home: null });
    await as.analyst.security.sync({ demoSessionId: id, alerts: [report()] });
    expect((await as.viewer.soc.alerts({})).total).toBe(MAX_DEMO_ALERTS_PER_WINDOW + 1);
  });
});

describe("working an alert", () => {
  it("lets analysts take free alerts and leads move them", async () => {
    await send(report());
    const { id } = await only();
    const race = await Promise.allSettled([
      as.analyst.soc.assign({ id, userId: "analyst" }),
      as.analyst2.soc.assign({ id, userId: "analyst2" }),
    ]);
    expect(race.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const owner = (await only()).assigneeId;
    const other = owner === "analyst" ? "analyst2" : "analyst";
    await expect(as[other].soc.assign({ id, userId: other })).rejects.toThrow("Only a lead");
    await as.lead.soc.assign({ id, userId: other });
    await expect(as.lead.soc.assign({ id, userId: "viewer" })).rejects.toThrow("cannot investigate");
    expect(await only()).toMatchObject({ assigneeId: other, caseStatus: "investigating" });
    expect((await as.lead.soc.assignees()).map((a) => a.id).sort()).toEqual(
      ["admin", "analyst", "analyst2", "lead"],
    );
  });

  it("isolates, evicts and confirms only from what the car reports", async () => {
    const alert = report();
    await send(alert);
    const { id } = await only();
    await expect(
      as.analyst.soc.respond({ id, action: "evict_node", reason: "too early" }),
    ).rejects.toThrow("Isolate the vehicle first");
    await as.analyst.soc.respond({ id, action: "isolate", reason: "Fuzzing seen" });
    await expect(
      as.analyst2.soc.respond({ id, action: "isolate", reason: "Me too" }),
    ).rejects.toThrow("already waiting");

    // Another browser never receives the command.
    const other = { demoSessionId: crypto.randomUUID(), alerts: [report()] };
    expect((await vehicleApp.security.sync(other)).commands).toEqual([]);
    expect((await send(alert)).commands).toMatchObject([{ type: "isolate", vehicleId: CAR }]);
    expect((await as.viewer.soc.alert({ id })).actions[0]!.status).toBe("pending");
    expect((await send({ ...alert, state: "contained" })).commands).toEqual([]);
    expect((await as.viewer.soc.alert({ id })).actions[0]!.status).toBe("done");

    await as.analyst.soc.respond({ id, action: "evict_node", reason: "Clean up" });
    expect((await send({ ...alert, state: "contained" })).commands).toHaveLength(1);
    await send({ ...alert, state: "closed" });
    const { alert: done, actions } = await as.viewer.soc.alert({ id });
    expect(done).toMatchObject({ vehicleState: "closed", assigneeId: "analyst" });
    expect(actions.map((a) => a.status)).toEqual(["done", "done"]);
  });

  it("does not deliver an old command, and refuses one without contact", async () => {
    const alert = report();
    await send(alert);
    const { id } = await only();
    const past = new Date(Date.now() - 120_000);
    await as.analyst.soc.respond({ id, action: "isolate", reason: "Fuzzing seen" });
    await db.update(socActions).set({ requestedAt: past }).where(eq(socActions.alertId, id));
    expect((await send(alert)).commands).toEqual([]);
    expect((await as.viewer.soc.alert({ id })).actions[0]!.status).toBe("expired");
    await as.analyst.soc.respond({ id, action: "isolate", reason: "Second try" });
    expect((await send(alert)).commands).toHaveLength(1);

    await db.update(socAlerts).set({ lastSeenAt: past }).where(eq(socAlerts.id, id));
    await expect(
      as.analyst.soc.respond({ id, action: "isolate", reason: "Third try" }),
    ).rejects.toThrow("No contact");
  });

  it("refuses to evict a flood, which needs a patch", async () => {
    await send(report({ kind: "flood", state: "contained" }));
    const { id } = await only();
    await expect(
      as.analyst.soc.respond({ id, action: "evict_node", reason: "try it" }),
    ).rejects.toThrow("Patch the car");
  });

  it("resolves only once the car is safe, then locks the alert until reopened", async () => {
    const alert = report();
    await send(alert);
    const { id } = await only();
    const resolve = () =>
      as.lead.soc.resolve({ id, resolution: "true_positive", summary: "Rogue dongle removed" });
    await expect(resolve()).rejects.toThrow("still exposed");
    await send({ ...alert, state: "closed" });
    await as.analyst.soc.setPlaybookStep({ id, stepId: "confirm", done: true });
    await expect(
      as.analyst.soc.setPlaybookStep({ id, stepId: "patch", done: true }),
    ).rejects.toThrow("Unknown playbook step");
    await resolve();
    expect((await as.viewer.soc.alerts({})).total).toBe(0);
    await expect(as.analyst.soc.assign({ id, userId: "analyst" })).rejects.toThrow("Reopen it");
    await as.lead.soc.reopen({ id, reason: "Seen again" });
    expect(await only()).toMatchObject({ caseStatus: "new", resolution: null });
  });
});

describe("analysis", () => {
  it("summarises open work, speed, the trend and risk", async () => {
    const now = Date.now();
    await send(
      report({ kind: "flood", state: "contained", detectedInS: 1, containedInS: 3 }),
      report({ detectedInS: 2, vehicleId: HERO_FLEET[21]!.id }),
      report({ detectedInS: null, containedInS: 5, state: "contained", kind: "replay" }),
    );
    const data = await as.viewer.soc.overview({
      from: new Date(now - 2 * 3_600_000).toISOString(),
      bucketHours: 1,
    });
    expect(data.open).toEqual({ total: 3, exposed: 1, unassigned: 3 });
    expect(data.speed).toEqual({ alerts: 3, detectS: 1.5, containS: 4, previous: 0, resolved: 0 });
    expect(data.severityMix.reduce((sum, entry) => sum + entry.total, 0)).toBe(3);
    expect(data.resolutionMix).toEqual([{ resolution: null, total: 3 }]);
    expect(data.activity.length).toBeGreaterThan(0);
    expect(data.activity.every((event) => event.alertId)).toBe(true);
    expect(data.series.map((s) => s.total)).toEqual([1, 1, 1]);
    expect(data.series.every((s) => s.bucket === 2 || s.bucket === 1)).toBe(true);
    // Exposed comes before more severe alerts that are already contained.
    expect(data.queue.map((a) => a.kind)).toEqual(["fuzz", "flood", "replay"]);
    expect(data.risk[0]!.vehicleId).toBe(CAR);
    expect(await as.viewer.soc.attackCounts()).toContainEqual({ kind: "flood", total: 1 });
  });

  it("filters the overview to a brushed window", async () => {
    const now = Date.now();
    await send(report());
    const from = new Date(now - 2 * 3_600_000).toISOString();
    const inside = await as.viewer.soc.overview({
      from,
      to: new Date(now + 60_000).toISOString(),
      bucketHours: 1,
    });
    expect(inside.speed.alerts).toBe(1);
    const outside = await as.viewer.soc.overview({
      from,
      to: new Date(now - 3_600_000).toISOString(),
      bucketHours: 1,
    });
    expect(outside.speed.alerts).toBe(0);
    expect(outside.series).toEqual([]);
  });

  it("filters the queue and treats wildcards as plain text", async () => {
    await send(report(), report({ kind: "replay", vehicleId: HERO_FLEET[30]!.id }));
    const { alerts } = await as.viewer.soc.alerts({ kind: "replay", severity: "high" });
    expect(alerts).toHaveLength(1);
    expect((await as.viewer.soc.alerts({ vehicle: CAR.toLowerCase() })).total).toBe(1);
    expect((await as.viewer.soc.alerts({ vehicle: "%" })).total).toBe(0);
    await as.analyst.soc.assign({ id: alerts[0]!.id, userId: "analyst" });
    expect((await as.analyst.soc.alerts({ owner: "me" })).total).toBe(1);
    expect((await as.analyst.soc.alerts({ owner: "none" })).total).toBe(1);
  });

  it("finds similar alerts and shows a vehicle's history", async () => {
    await send(report(), report({ kind: "replay" }), report({ vehicleId: HERO_FLEET[30]!.id }));
    const { alerts } = await as.viewer.soc.alerts({ kind: "fuzz", vehicle: CAR });
    const { similar, risk } = await as.viewer.soc.alert({ id: alerts[0]!.id });
    expect(similar.map((s) => s.reasons[0])).toEqual(["same vehicle", "also fuzzing"]);
    expect(risk).toBeGreaterThan(0);
    const vehicle = await as.viewer.soc.vehicle({ vehicleId: CAR });
    expect(vehicle.alerts).toHaveLength(2);
    expect(vehicle.risk).toBe(risk);
  });
});
