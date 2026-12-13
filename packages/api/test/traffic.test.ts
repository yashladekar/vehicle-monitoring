import { demoCentre, roadIncidentKindSchema, simulatedIncidents } from "@vehicle-monitoring/voc-core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { t } from "../src/index";
import { fleetRouter } from "../src/routers/fleet";
import { liveIncidents } from "../src/traffic";

const PUNE = { lat: 18.52071, lng: 73.84123 };

const tomtom = (incidents: unknown[]) =>
  vi.fn<typeof fetch>(async () => Response.json({ incidents }));
const incident = (id: string, iconCategory: number, coordinates: unknown, rest = {}) => ({
  type: "Feature",
  geometry: { type: Array.isArray((coordinates as unknown[])[0]) ? "LineString" : "Point", coordinates },
  properties: { id, iconCategory, ...rest },
});

/** Each test uses its own area, because answers are cached by area. */
let next = 0;
const somewhere = () => ({ lat: 10 + next++, lng: 20 });

describe("live traffic", () => {
  it("turns TomTom incidents into road incidents and skips what it cannot use", async () => {
    const request = tomtom([
      incident("a", 1, [[73.84, 18.52], [73.841, 18.521], [73.842, 18.522]], {
        events: [{ description: "Accident" }],
        from: "Karve Road",
        to: "Deccan",
        delay: 320,
        roadNumbers: ["NH48"],
      }),
      incident("b", 9, [73.85, 18.53], { events: null, delay: null }),
      incident("rain", 4, [73.85, 18.53]),
      incident("broken", 1, [973, 18]),
      { nonsense: true },
    ]);
    const found = await liveIncidents("secret", PUNE, { now: 1, request });
    expect(found).toEqual([
      {
        id: "a",
        kind: "accident",
        description: "Accident, Karve Road to Deccan",
        road: "NH48",
        delayMin: 5,
        lat: 18.521,
        lng: 73.841,
        source: "tomtom",
      },
      { id: "b", kind: "roadworks", description: "", road: null, delayMin: null, lat: 18.53, lng: 73.85, source: "tomtom" },
    ]);
    const url = new URL(String(request.mock.calls[0]![0]));
    expect(url.origin).toBe("https://api.tomtom.com");
    const [west, south, east, north] = url.searchParams.get("bbox")!.split(",").map(Number);
    // Centred on the rounded point, never on the exact one.
    expect((west! + east!) / 2).toBeCloseTo(73.84, 3);
    expect((south! + north!) / 2).toBeCloseTo(18.52, 3);
  });

  it("asks once per area every two minutes, and stops at the limit", async () => {
    const request = tomtom([]);
    const area = somewhere();
    const start = 10_000_000;
    await liveIncidents("secret", area, { now: start, request });
    await liveIncidents("secret", { ...area, lat: area.lat + 0.001 }, { now: start + 60_000, request });
    expect(request).toHaveBeenCalledTimes(1);
    await liveIncidents("secret", area, { now: start + 121_000, request });
    expect(request).toHaveBeenCalledTimes(2);

    const later = start + 600_000;
    for (let i = 0; i < 20; i++) await liveIncidents("secret", somewhere(), { now: later, request });
    await expect(liveIncidents("secret", somewhere(), { now: later, request })).rejects.toThrow("Too many");
    expect(request).toHaveBeenCalledTimes(22);
  });
});

describe("fleet.liveIncidents", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
  const call = (trafficApiKey: string | undefined, centre?: { lat: number; lng: number }) =>
    t
      .createCallerFactory(fleetRouter)({ db: undefined as never, session: null, trafficApiKey })
      .liveIncidents({ demoSessionId: crypto.randomUUID(), centre });

  it("simulates incidents without a key, and in the demo city even with one", async () => {
    const request = tomtom([]);
    vi.stubGlobal("fetch", request);
    for (const answer of [await call(undefined, PUNE), await call("secret")]) {
      expect(answer.source).toBe("simulated");
      expect(answer.incidents).toHaveLength(4);
      expect(answer.incidents.every((i) => i.source === "simulated")).toBe(true);
    }
    expect(request).not.toHaveBeenCalled();
  });

  it("uses TomTom with a key, and falls back without leaking the key when it fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.stubGlobal("fetch", tomtom([incident("a", 8, [1, 1]), incident("b", 7, [1, 1])]));
    expect(await call("secret", somewhere())).toMatchObject({
      source: "tomtom",
      incidents: [{ kind: "closure" }, { kind: "lane_closure" }],
    });
    vi.stubGlobal("fetch", vi.fn(async () => new Response("no", { status: 403 })));
    expect((await call("secret", somewhere())).source).toBe("simulated");
    expect(JSON.stringify(warn.mock.calls)).toContain("403");
    expect(JSON.stringify(warn.mock.calls)).not.toContain("secret");
  });
});

describe("simulated incidents", () => {
  it("stay the same for an hour, stay close and differ between places", () => {
    const hour = 3_600_000;
    const list = simulatedIncidents(PUNE, 5 * hour);
    expect(simulatedIncidents(PUNE, 5.9 * hour)).toEqual(list);
    expect(simulatedIncidents(PUNE, 6 * hour)).not.toEqual(list);
    expect(simulatedIncidents(demoCentre(), 5 * hour)).not.toEqual(list);
    expect(new Set(list.map((i) => i.id)).size).toBe(4);
    for (const i of list) {
      expect(roadIncidentKindSchema.safeParse(i.kind).success).toBe(true);
      expect(Math.abs(i.lat - PUNE.lat)).toBeLessThan(0.02);
      expect(Math.abs(i.lng - PUNE.lng)).toBeLessThan(0.02);
    }
  });
});
