import { createHmac } from "node:crypto";

import type { Database } from "@vehicle-monitoring/db";
import { incidents, manufacturingTickets, partRequests } from "@vehicle-monitoring/db/schema/voc";
import { webhookDeliveries } from "@vehicle-monitoring/db/schema/workspace";
import {
  type AlertReport,
  API_SCOPES,
  type ApiScope,
  childClusters,
  DRIVER_VEHICLE_ID,
  HOME_METRO,
} from "@vehicle-monitoring/voc-core";
import { eq, inArray } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createRateLimiter } from "../src/api-keys";
import { pruneExpired } from "../src/fleet-records";
import type { Context } from "../src/context";
import { ingestTelemetry } from "../src/ingest";
import { handleRest, openApiDocument, ROUTES } from "../src/rest";
import { dispatchWebhooks, isPublicAddress, type Send, webhookUrlProblem } from "../src/webhooks";
import { type Caller, createCaller, signUp, testDb } from "./setup";

let db: Database;
let anonymous: Caller;
let ada: Caller;
let grace: Caller;
let eve: Caller;
/** Ada's workspace, new for every test. */
let workspaceId: string;
let scope: { demoSessionId: string };

const vehicleId = DRIVER_VEHICLE_ID;
const district = childClusters(HOME_METRO).reduce((a, b) => (a.vehicles > b.vehicles ? a : b));
const cell = childClusters(district.cell)[0]!.cell;
/** An over-the-air fault, so no parts request joins the events these tests count. */
const fault = (id: string = crypto.randomUUID()) => ({
  id, vehicleId, dtc: "U0100" as const, cell, speedKph: 40, busLoadPct: 15,
});

beforeAll(async () => {
  db = await testDb();
  anonymous = createCaller({ db, session: null });
  ada = await signUp(db, "ada", { origin: "tab-ada" });
  grace = await signUp(db, "grace", { origin: "tab-grace" });
  eve = await signUp(db, "eve");
}, 60_000);

beforeEach(async () => {
  workspaceId = (await ada.workspace.create({ name: "Depot north", home: null })).id;
  scope = { demoSessionId: workspaceId };
});

const join = async (who: Caller, role: "owner" | "operator" | "viewer") => {
  const { token } = await ada.workspace.invite({ workspaceId, role });
  return who.workspace.acceptInvite({ token });
};

describe("workspace access", () => {
  it("keeps everyone but members away from the fleet's records", async () => {
    await ada.fleet.reportIncident({ ...scope, ...fault() });
    for (const outsider of [anonymous, eve]) {
      const refused = outsider === anonymous ? "Sign in" : "not a member";
      await expect(outsider.fleet.listIncidents(scope)).rejects.toThrow(refused);
      await expect(outsider.vehicle.live(scope)).rejects.toThrow(refused);
      await expect(outsider.workspace.events(scope)).rejects.toThrow(refused);
      await expect(outsider.fleet.resetDemo(scope)).rejects.toThrow(refused);
    }
    await expect(eve.workspace.members({ workspaceId })).rejects.toThrow("not a member");
    expect(await ada.fleet.listIncidents(scope)).toHaveLength(1);
    expect(await eve.workspace.list()).toEqual([]);
  });

  it("gives each role its own actions", async () => {
    await join(grace, "viewer");
    await ada.fleet.reportIncident({ ...scope, ...fault() });
    expect(await grace.fleet.listIncidents(scope)).toHaveLength(1);
    await expect(grace.fleet.reportIncident({ ...scope, ...fault() })).rejects.toThrow("not change");
    await expect(grace.integration.keys({ workspaceId })).rejects.toThrow("Only an owner");

    await ada.workspace.setMemberRole({ workspaceId, userId: "grace", role: "operator" });
    await grace.fleet.reportIncident({ ...scope, ...fault() });
    await expect(grace.fleet.resetDemo(scope)).rejects.toThrow("Only an owner");
    await expect(grace.workspace.invite({ workspaceId, role: "owner" })).rejects.toThrow("Only an owner");
    await expect(grace.workspace.removeMember({ workspaceId, userId: "ada" })).rejects.toThrow("Only an owner");

    await grace.workspace.removeMember({ workspaceId, userId: "grace" });
    await expect(grace.fleet.listIncidents(scope)).rejects.toThrow("not a member");
  });

  it("uses each invitation once, and always keeps an owner", async () => {
    const { token } = await ada.workspace.invite({ workspaceId, role: "operator" });
    await expect(ada.workspace.acceptInvite({ token })).rejects.toThrow("already in");
    await grace.workspace.acceptInvite({ token });
    await expect(eve.workspace.acceptInvite({ token })).rejects.toThrow("already used");

    await expect(ada.workspace.removeMember({ workspaceId, userId: "ada" })).rejects.toThrow("needs an owner");
    await expect(
      ada.workspace.setMemberRole({ workspaceId, userId: "ada", role: "viewer" }),
    ).rejects.toThrow("needs an owner");
    expect((await ada.workspace.members({ workspaceId })).map((m) => [m.userId, m.role])).toEqual([
      ["ada", "owner"],
      ["grace", "operator"],
    ]);
  });

  it("turns a demo into a workspace with its history, and closes it to strangers", async () => {
    const demoSessionId = crypto.randomUUID();
    await anonymous.fleet.reportIncident({ demoSessionId, ...fault() });
    const claimed = await ada.workspace.create({
      name: "Kept", home: { lat: 18.5204, lng: 73.8567 }, claim: demoSessionId,
    });
    expect(claimed).toMatchObject({ id: demoSessionId, home: { lat: 18.52, lng: 73.86 } });
    expect(await ada.fleet.listIncidents({ demoSessionId })).toHaveLength(1);
    await expect(anonymous.fleet.listIncidents({ demoSessionId })).rejects.toThrow("Sign in");
    await expect(
      eve.workspace.create({ name: "Mine now", home: null, claim: demoSessionId }),
    ).rejects.toThrow("already a workspace");
    // The old demo address takes no readings for it either.
    const reading = { demoSessionId, vehicleId, obd: { "0D": 42 } };
    expect((await ingestTelemetry(db, reading)).status).toBe(403);
  });

  it("stays closed after it is deleted", async () => {
    await ada.fleet.reportIncident({ ...scope, ...fault() });
    await ada.integration.createKey({ workspaceId, name: "App", scopes: ["fleet:read"] });
    await ada.workspace.remove({ workspaceId });
    for (const who of [ada, anonymous])
      await expect(who.fleet.listIncidents(scope)).rejects.toThrow("was deleted");
    expect((await ada.workspace.list()).some((w) => w.id === workspaceId)).toBe(false);
  });

  it("takes the signature from the account, so one person cannot sign twice", async () => {
    await join(grace, "operator");
    await ada.ota.approveRelease({ ...scope, role: "homologation", approver: "Somebody else" });
    await expect(
      ada.ota.approveRelease({ ...scope, role: "cybersecurity", approver: "Another name" }),
    ).rejects.toThrow("second person");
    const signed = await grace.ota.approveRelease({ ...scope, role: "cybersecurity", approver: "xx" });
    expect(signed.map((a) => a.approver)).toEqual(["ada@example.test", "grace@example.test"]);
    const { events } = await ada.workspace.events({ ...scope, after: 0 });
    const approvals = events.filter((e) => e.type === "release.approved");
    expect(approvals.map((e) => e.actor)).toEqual(["ada", "grace"]);
    expect(JSON.stringify(approvals)).not.toContain("@example.test");
  });
});

describe("events", () => {
  it("logs each change once, in order, and tells a tab which were its own", async () => {
    await join(grace, "operator");
    const { cursor } = await ada.workspace.events(scope);
    const id = crypto.randomUUID();
    await ada.fleet.reportIncident({ ...scope, ...fault(id) });
    await ada.fleet.reportIncident({ ...scope, ...fault(id) });
    await grace.fleet.closeIncident({ ...scope, id });
    await grace.fleet.closeIncident({ ...scope, id });
    const { events, cursor: end } = await ada.workspace.events({ ...scope, after: cursor });
    expect(events.map((e) => [e.type, e.actor, e.own])).toEqual([
      ["incident.opened", "ada", true],
      ["incident.resolved", "grace", false],
    ]);
    expect(events[1]!.data).toMatchObject({ incidentId: id, vehicleId, dtc: "U0100" });
    expect((await ada.workspace.events({ ...scope, after: end })).events).toEqual([]);
  });

  it("logs nothing for anonymous demos", async () => {
    const demoSessionId = crypto.randomUUID();
    await anonymous.fleet.reportIncident({ demoSessionId, ...fault() });
    expect(await anonymous.workspace.events({ demoSessionId, after: 0 })).toMatchObject({ events: [] });
  });

  it("counts one attack seen by two pages as one alert", async () => {
    await join(grace, "operator");
    const alert = (patch: Partial<AlertReport>): AlertReport => ({
      sourceId: crypto.randomUUID(), vehicleId, kind: "flood", state: "open", findings: [],
      detectedInS: 1, containedInS: null, blockedFrames: 0,
      context: { firmware: "4.2.1", speedKph: 0, gear: "P", busLoadPct: 20, cell, dtcs: [] },
      ...patch,
    });
    const found = alert({});
    const seen = alert({ detectedInS: null, state: "contained" });
    const { cursor } = await ada.workspace.events(scope);
    await ada.security.sync({ ...scope, alerts: [found] });
    await grace.security.sync({ ...scope, alerts: [seen] });
    await ada.security.sync({ ...scope, alerts: [found] });
    await ada.security.sync({ ...scope, alerts: [{ ...found, state: "closed" }] });
    await grace.security.sync({ ...scope, alerts: [seen] });
    const { events } = await ada.workspace.events({ ...scope, after: cursor });
    expect(events.map((e) => e.data.state)).toEqual(["open", "contained", "closed"]);
    expect(new Set(events.map((e) => e.data.alertId)).size).toBe(1);
  });
});

describe("webhooks", () => {
  type Call = { url: string; headers: Record<string, string>; body: string };
  const receiver = (...answers: (number | Error)[]) => {
    const calls: Call[] = [];
    const send: Send = async (url, headers, body) => {
      calls.push({ url, headers, body });
      const answer = answers[calls.length - 1] ?? 200;
      if (answer instanceof Error) throw answer;
      return answer;
    };
    return { calls, send };
  };
  const mine = (call: Call) => call.url.includes(workspaceId);
  const url = () => `https://hooks.example.com/${workspaceId}`;

  it("signs the events it was asked for", async () => {
    const { secret } = await ada.integration.createWebhook({
      workspaceId, url: url(), format: "standard", events: ["incident.opened"],
    });
    await ada.integration.createWebhook({ workspaceId, url: `${url()}/slack`, format: "slack", events: [] });
    const id = crypto.randomUUID();
    await ada.fleet.reportIncident({ ...scope, ...fault(id) });
    await ada.fleet.closeIncident({ ...scope, id });
    const { calls, send } = receiver();
    await dispatchWebhooks(db, { send });
    const [signed, ...rest] = calls.filter((c) => c.url === url());
    expect(rest).toEqual([]);
    const { headers, body } = signed!;
    expect(JSON.parse(body)).toMatchObject({ type: "incident.opened", workspaceId, data: { vehicleId } });
    const expected = createHmac("sha256", Buffer.from(secret!.slice(6), "base64"))
      .update(`${headers["webhook-id"]}.${headers["webhook-timestamp"]}.${body}`)
      .digest("base64");
    expect(headers["webhook-signature"]).toBe(`v1,${expected}`);
    const slack = calls.filter((c) => c.url.endsWith("/slack"));
    expect(slack).toHaveLength(2);
    expect(JSON.parse(slack[0]!.body).text).toContain(vehicleId);
    // Nothing is sent twice.
    const again = receiver();
    await dispatchWebhooks(db, { send: again.send });
    expect(again.calls.filter(mine)).toEqual([]);
  });

  it("retries later and finally gives up", async () => {
    const { id } = await ada.integration.createWebhook({ workspaceId, url: url(), format: "standard", events: [] });
    await ada.fleet.reportIncident({ ...scope, ...fault() });
    const state = async () => (await ada.integration.webhooks({ workspaceId }))[0]!.recent[0]!;
    await dispatchWebhooks(db, { send: receiver(new Error("refused")).send });
    expect(await state()).toMatchObject({ status: "pending", attempts: 1, result: "Not reached: refused" });
    const early = receiver();
    await dispatchWebhooks(db, { send: early.send });
    expect(early.calls).toEqual([]);
    for (let i = 0; i < 5; i++) {
      await db.update(webhookDeliveries).set({ nextAttemptAt: new Date(0) }).where(eq(webhookDeliveries.webhookId, id));
      await dispatchWebhooks(db, { send: receiver(500).send });
    }
    expect(await state()).toMatchObject({ status: "failed", attempts: 6, result: "Answered 500" });
  });

  it("only wakes the sender when there is something to send", async () => {
    let tasks = 0;
    const context: Context = {
      db, session: { user: { id: "ada", name: "ada", email: "ada@example.test" } } as never,
      afterResponse: () => void tasks++,
    };
    const caller = createCaller(context);
    await caller.fleet.reportIncident({ ...scope, ...fault() });
    expect(tasks).toBe(0);
    await ada.integration.createWebhook({ workspaceId, url: url(), format: "standard", events: [] });
    await caller.fleet.reportIncident({ ...scope, ...fault() });
    await caller.fleet.listIncidents(scope);
    expect(tasks).toBe(1);
  });

  it("refuses addresses inside the server's own network", async () => {
    for (const bad of [
      "http://example.com", "ftp://example.com", "nonsense", "https://127.0.0.1/x", "https://2130706433/",
      "https://169.254.169.254/latest", "https://[::1]/", "https://[::ffff:10.0.0.1]/", "https://a:b@example.com",
    ])
      expect(webhookUrlProblem(bad), bad).not.toBeNull();
    expect(webhookUrlProblem("https://example.com/hook")).toBeNull();
    expect(webhookUrlProblem("http://localhost:9000/hook", true)).toBeNull();
    for (const inside of ["10.1.2.3", "172.20.0.1", "192.168.1.1", "100.64.0.1", "::1", "fd00::1", "fe80::1", "2002:a00:1::", "64:ff9b::a00:1", "::ffff:127.0.0.1"])
      expect(isPublicAddress(inside), inside).toBe(false);
    for (const outside of ["1.1.1.1", "172.32.0.1", "2606:4700::1111"])
      expect(isPublicAddress(outside), outside).toBe(true);
    // A public-looking name that leads to this machine is caught when the connection is made.
    const { id } = await ada.integration.createWebhook({
      workspaceId, url: "https://localhost/hook", format: "standard", events: [],
    });
    expect(await ada.integration.testWebhook({ workspaceId, id })).toEqual({
      ok: false, result: "Not reached: The address is on a private network",
    });
  });
});

describe("public API", () => {
  const key = async (...scopes: ApiScope[]) =>
    (await ada.integration.createKey({ workspaceId, name: "Dispatch app", scopes })).key;
  const call = (token: string | undefined, method: string, path: string, input: object = {}) =>
    handleRest({ db }, ROUTES.find((r) => r.method === method && r.path === path)!, {
      authorization: token && `Bearer ${token}`,
      ...(method === "POST" ? { body: input, params: input } : { query: input, params: input }),
    });

  it("needs a valid key with the right permission", async () => {
    expect((await call(undefined, "GET", "/incidents")).status).toBe(401);
    expect((await call(`voc_${"x".repeat(43)}`, "GET", "/incidents")).status).toBe(401);
    const readOnly = await key("fleet:read");
    expect((await call(readOnly, "GET", "/incidents")).status).toBe(200);
    expect(await call(readOnly, "POST", "/hazards", {})).toMatchObject({ status: 403 });
    const [stored] = await ada.integration.keys({ workspaceId });
    expect(readOnly.startsWith(stored!.prefix)).toBe(true);
    expect(stored!.lastUsedAt).toBeInstanceOf(Date);
    await ada.integration.revokeKey({ workspaceId, id: stored!.id });
    expect((await call(readOnly, "GET", "/incidents")).status).toBe(401);
  });

  it("lets another application report, follow and close a fault", async () => {
    const token = await key(...API_SCOPES);
    const at = { lat: 48.14, lng: 11.58 };
    const opened = await call(token, "POST", "/incidents", { vehicleId, dtc: "U0100", ...at });
    expect(opened.status).toBe(201);
    const { id } = (opened.body as { data: { id: string } }).data;
    const { body } = (await call(token, "GET", "/incidents", { limit: "5" })) as { body: { data: object[] } };
    expect(body.data).toMatchObject([{ id, status: "open" }]);
    expect(body.data[0]).not.toHaveProperty("demoSessionId");
    expect((await call(token, "POST", "/incidents/{id}/resolve", { id })).status).toBe(200);
    expect(await call(token, "GET", "/events")).toMatchObject({
      body: { data: [{ type: "incident.opened", actor: "Dispatch app (API)" }, { type: "incident.resolved" }] },
    });
    expect((await call(token, "POST", "/hazards", { vehicleId, kind: "debris", ...at })).status).toBe(201);
    for (const [path, extra] of [
      ["/workspace", {}], ["/vehicles", {}], ["/vehicles/{vehicleId}", { vehicleId }], ["/hazards", {}],
      ["/geofences", {}], ["/rollouts", {}], ["/service-orders", {}],
    ] as const)
      expect(await call(token, "GET", path, extra), path).toMatchObject({ status: 200 });
  });

  it("explains wrong values and passes on the rules of the app", async () => {
    const token = await key(...API_SCOPES);
    const zone = { name: "Depot", kind: "speed_limit", lat: 48.14, lng: 11.58 };
    expect(await call(token, "POST", "/geofences", { ...zone, lat: "north" })).toMatchObject({
      status: 400, body: { error: { details: { fieldErrors: { lat: [expect.any(String)] } } } },
    });
    // Valid on its own, but a speed zone needs a limit.
    expect((await call(token, "POST", "/geofences", zone)).status).toBe(400);
    expect((await call(token, "POST", "/geofences", { ...zone, limitKph: 30 })).status).toBe(201);
    expect((await call(token, "GET", "/vehicles/{vehicleId}", { vehicleId: "VOC-0002" })).status).toBe(404);
  });

  it("takes telemetry for its own workspace only", async () => {
    const token = await key("telemetry:write");
    const other = crypto.randomUUID();
    const sent = await call(token, "POST", "/telemetry", { vehicleId, obd: { "0D": 42 }, demoSessionId: other });
    expect(sent).toEqual({ status: 202, body: { data: { accepted: ["speedKph"] } } });
    expect(await ada.vehicle.live(scope)).toMatchObject([{ vehicleId, sample: { speedKph: 42 } }]);
    expect(await anonymous.vehicle.live({ demoSessionId: other })).toEqual([]);
    expect((await call(token, "POST", "/telemetry", { vehicleId, obd: { "0D": 900 } })).status).toBe(400);
  });

  it("never lets a key sign a release or reach another workspace", async () => {
    await key("fleet:write");
    const identity = { id: crypto.randomUUID(), name: "App", workspaceId, scopes: API_SCOPES };
    const asKey = createCaller({ db, session: null, apiKey: identity });
    await expect(asKey.ota.approveRelease({ ...scope, role: "homologation", approver: "App" })).rejects.toThrow("Only a person");
    await expect(asKey.workspace.members({ workspaceId })).rejects.toThrow("Authentication required");
    const other = await eve.workspace.create({ name: "Other", home: null });
    for (const id of [other.id, crypto.randomUUID()])
      await expect(asKey.fleet.listIncidents({ demoSessionId: id })).rejects.toThrow("another workspace");
  });

  it("describes every route and slows down a runaway client", () => {
    const { paths } = openApiDocument("https://example.com/api/v1");
    const described = Object.values(paths).flatMap((p) => Object.values(p) as { operationId: string }[]);
    expect(described).toHaveLength(ROUTES.length);
    expect(new Set(described.map((d) => d.operationId)).size).toBe(ROUTES.length);
    let now = 0;
    const wait = createRateLimiter(2, () => now);
    expect([wait("a"), wait("a"), wait("a"), wait("b")]).toEqual([0, 0, 60, 0]);
    now = 60_000;
    expect(wait("a")).toBe(0);
  });
});

describe("maintenance", () => {
  it("clears demos untouched for a week, but never a workspace or a demo waiting for a part", async () => {
    const [idle, active, waiting] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
    for (const demoSessionId of [idle, active, workspaceId])
      await ada.fleet.reportIncident({ demoSessionId, ...fault() });
    await anonymous.fleet.reportIncident({ demoSessionId: waiting, ...fault(), dtc: "P0118" });
    const old = new Date(Date.now() - 8 * 86_400_000);
    await db
      .update(incidents)
      .set({ createdAt: old })
      .where(inArray(incidents.demoSessionId, [idle, workspaceId, waiting]));
    const [request] = await db
      .update(partRequests)
      .set({ createdAt: old, updatedAt: old })
      .where(eq(partRequests.demoSessionId, waiting))
      .returning();
    // Ordered eight days ago and due in two, as a 10-day manufacturing order is.
    await db.insert(manufacturingTickets).values({
      demoSessionId: waiting,
      partRequestId: request!.id,
      reference: "MFG-TEST",
      vin: request!.vin,
      sku: request!.sku,
      partName: request!.partName,
      garageId: "test-garage",
      dueAt: new Date(Date.now() + 2 * 86_400_000),
      createdAt: old,
    });

    expect(await pruneExpired(db)).toEqual({ demosCleared: 1 });
    expect(await anonymous.fleet.listIncidents({ demoSessionId: idle })).toEqual([]);
    expect(await anonymous.fleet.listIncidents({ demoSessionId: active })).toHaveLength(1);
    expect(await anonymous.fleet.listIncidents({ demoSessionId: waiting })).toHaveLength(1);
    expect(await ada.fleet.listIncidents(scope)).toHaveLength(1);
  });
});
