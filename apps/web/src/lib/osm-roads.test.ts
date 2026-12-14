import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SIZE, TOWN, town } from "@/simulation/town.fixture";

import { loadRoads, serversFor } from "./osm-roads";

const WORLDWIDE = "https://overpass.private.coffee/api/interpreter";
const region = (path: string) => `https://ovp.dresel.systems/${path}/interpreter`;

describe("road servers", () => {
  it("asks the server for the user's part of the world first, and never overpass-api.de", () => {
    const first = (lat: number, lng: number) => serversFor({ lat, lng })[0];
    expect(first(18.52, 73.84)).toBe(region("api-as")); // Pune
    expect(first(35.68, 139.69)).toBe(region("api-as")); // Tokyo
    expect(first(52.52, 13.4)).toBe(region("api")); // Berlin
    expect(first(40.75, -73.98)).toBe(region("api-na")); // New York
    expect(first(-23.55, -46.63)).toBe(region("api-sa")); // Sao Paulo
    expect(first(-1.29, 36.82)).toBe(region("api-af")); // Nairobi
    expect(first(-33.87, 151.21)).toBe(region("api-oc")); // Sydney
    expect(first(21.31, -157.86)).toBe(region("api-na")); // Honolulu
    expect(serversFor({ lat: 9.93, lng: -84.08 })).toContain(region("api-ca")); // San Jose
    expect(serversFor({ lat: -90, lng: 0 })).toEqual([WORLDWIDE]);
    expect(JSON.stringify(serversFor(TOWN))).not.toContain("overpass-api.de");
  });
});

describe("loading roads", () => {
  const request = vi.fn<typeof fetch>();
  const asked = () => request.mock.calls.map(([url]) => String(url));
  const roads = () => Response.json({ elements: town() });
  const PUNE = { lat: 18.52, lng: 73.84 };

  beforeEach(() => {
    request.mockReset();
    vi.stubGlobal("fetch", request);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("uses one server when it answers", async () => {
    request.mockImplementation(async () => roads());
    const network = await loadRoads(TOWN, TOWN);
    expect(network!.edges.length).toBeGreaterThan(SIZE);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["an error page", () => new Response("<html>runtime error</html>")],
    ["a ban", () => Response.json({ error: "Your queries are permanently banned" })],
    ["a refusal", () => new Response("", { status: 403 })],
    ["nothing", () => Response.json({ elements: [] })],
  ])("goes straight to the next server after %s", async (_, answer) => {
    request.mockImplementation(async (url) => (url === WORLDWIDE ? roads() : answer()));
    const started = Date.now();
    expect(await loadRoads(TOWN, TOWN)).not.toBeNull();
    expect(asked().at(-1)).toBe(WORLDWIDE);
    expect(Date.now() - started).toBeLessThan(4000);
  });

  it("asks the next server when the first is slow", async () => {
    vi.useFakeTimers();
    request.mockImplementation((url) =>
      url === WORLDWIDE ? Promise.resolve(roads()) : new Promise(() => undefined),
    );
    const loading = loadRoads(TOWN, TOWN);
    await vi.advanceTimersByTimeAsync(7000);
    expect(asked()).not.toContain(WORLDWIDE);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await loading).not.toBeNull();
  });

  it("finds no roads when a server says so, and fails only when none can tell", async () => {
    request.mockImplementation(async (url) =>
      url === WORLDWIDE ? new Response("down", { status: 500 }) : Response.json({ elements: [] }),
    );
    expect(await loadRoads(PUNE, PUNE)).toBeNull();
    request.mockImplementation(async () => new Response("down", { status: 500 }));
    await expect(loadRoads(PUNE, PUNE)).rejects.toThrow();
  });
});
