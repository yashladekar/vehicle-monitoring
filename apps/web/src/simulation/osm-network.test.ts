import {
  cityGeofences,
  districtFleet,
  geofenceSchema,
  pointToCell,
  projectFrom,
  setOrigin,
} from "@vehicle-monitoring/voc-core";
import { afterEach, describe, expect, it } from "vitest";

import { SimulationEngine } from "./engine";
import { facesSignal, pointOnEdge, setNetwork } from "./network";
import { buildOsmNetwork, type OsmElement } from "./osm-network";
import { signalFor } from "./signals";

const PUNE = { lat: 18.59, lng: 73.74 };
const project = projectFrom(PUNE);
const SIZE = 7;
const BLOCK_DEG = 0.0045;

/**
 * A small town as OpenStreetMap describes one: a grid whose middle avenue is divided into two
 * one-way roads 20 m apart, plus a one-way road that leads out and never comes back.
 */
function town(): OsmElement[] {
  const ways: OsmElement[] = [];
  const at = (row: number, col: number) => ({
    lat: PUNE.lat + (row - SIZE / 2) * BLOCK_DEG,
    lon: PUNE.lng + (col - SIZE / 2) * BLOCK_DEG,
  });
  const way = (nodes: [number, { lat: number; lon: number }][], tags: Record<string, string>) =>
    ways.push({
      type: "way",
      id: ways.length + 1,
      nodes: nodes.map(([id]) => id),
      geometry: nodes.map(([, p]) => p),
      tags,
    });
  const id = (row: number, col: number) => row * 100 + col;
  const span = [...Array(SIZE + 1).keys()];
  const middle = 4;
  const north = (col: number) => {
    const p = at(middle, col);
    return { ...p, lat: p.lat + 0.00018 };
  };
  for (const row of span) {
    const eastbound = span.map((col) => [id(row, col), at(row, col)] as [number, { lat: number; lon: number }]);
    if (row !== middle) way(eastbound, { highway: "tertiary", name: `Street ${row}` });
    else {
      way(eastbound, { highway: "primary", name: "Avenue", oneway: "yes" });
      way(
        span.map((col) => [9000 + col, north(col)] as [number, { lat: number; lon: number }]).toReversed(),
        { highway: "primary", name: "Avenue", oneway: "yes" },
      );
    }
  }
  for (const col of span)
    way(
      span.flatMap((row) => {
        const own: [number, { lat: number; lon: number }] = [id(row, col), at(row, col)];
        return row === middle
          ? [own, [9000 + col, north(col)] as [number, { lat: number; lon: number }]]
          : [own];
      }),
      { highway: "secondary", name: `Road ${col}` },
    );
  way([[id(0, 0), at(0, 0)], [7777, at(-1, -1)]], { highway: "primary", oneway: "yes", name: "Way out" });
  ways.push({ type: "node", id: id(middle, 3), ...at(middle, 3) });
  return ways;
}

const build = () =>
  buildOsmNetwork(town(), { project, halfSizeM: 3000, focus: { x: 40, y: 30 }, driveOnLeft: true })!;

afterEach(() => {
  setNetwork(null);
  setOrigin(null);
});

describe("roads from OpenStreetMap", () => {
  it("leaves out roads that cannot be driven back from", () => {
    expect(build().edges.some((e) => e.name === "Way out")).toBe(false);
  });

  it("gives up where there are too few roads", () => {
    expect(
      buildOsmNetwork(town().slice(0, 1), { project, halfSizeM: 3000, focus: { x: 0, y: 0 }, driveOnLeft: false }),
    ).toBeNull();
  });

  it("treats a divided crossing as one junction with opposite phases", () => {
    const net = build();
    const node = net.nodes.find(
      (n) => n.signal && net.nodes.filter((m) => m.junction === n.junction).length > 1,
    )!;
    const members = net.nodes.filter((n) => n.junction === node.junction);
    expect(members).toHaveLength(2);
    // The short link between the two carriageways must not stop cars halfway across.
    const link = net.edges.find((e) => members.some((m) => m.id === e.a) && members.some((m) => m.id === e.b))!;
    expect(facesSignal(net, link, 1)).toBe(false);
    const approaches = members.flatMap((m) =>
      m.edges.flatMap((e) => {
        const edge = net.edges[e]!;
        const dir = edge.b === m.id ? 1 : -1;
        return facesSignal(net, edge, dir)
          ? [{ id: m.id, heading: pointOnEdge(edge, edge.length, dir).heading }]
          : [];
      }),
    );
    for (let t = 0; t < 44; t++) {
      const green = approaches.filter((a) => signalFor(net, a.id, a.heading, t).green);
      const alongAvenue = green.map((a) => Math.abs(Math.cos(a.heading)) > 0.7);
      expect(new Set(alongAvenue).size).toBeLessThan(2);
    }
  });

  it("runs the fleet on it, starting the driver near the user and obeying one-way roads", () => {
    setOrigin(PUNE);
    const net = build();
    setNetwork(net);
    const engine = new SimulationEngine(() => undefined);
    const driver = engine.snapshot().vehicles[0]!;
    expect(Math.hypot(driver.x - 40, driver.y - 30)).toBeLessThan(700);

    const oneway = net.edges.filter((e) => e.oneway && !e.overlay && e.name === "Avenue");
    for (let i = 0; i < 1500; i++) {
      engine.step();
      if (i % 25 !== 0) continue;
      for (const v of engine.snapshot().vehicles) {
        const road = oneway.find((e) => {
          const s = v.x - e.points[0]!.x;
          const along = Math.sign(e.points.at(-1)!.x - e.points[0]!.x) * s;
          return along > 15 && along < e.length - 15 && Math.abs(v.y - e.points[0]!.y) < 1;
        });
        if (road) expect(Math.cos(v.heading - pointOnEdge(road, 0, 1).heading)).toBeGreaterThan(0.9);
      }
    }
    const driving = engine.snapshot().vehicles.filter((v) => v.gear === "D");
    expect(driving.filter((v) => v.speedKph > 3).length).toBeGreaterThan(driving.length * 0.5);
  });

  it("completes the dead zone scenario on a real road", () => {
    setOrigin(PUNE);
    setNetwork(build());
    const engine = new SimulationEngine(() => undefined);
    engine.command({ type: "scenario", scenario: "tunnel" });
    for (let i = 0; i < 900; i++) engine.step();
    expect(engine.snapshot().scenario!.done).toContain("synced");
    expect(engine.tunnelMinGap).toBeGreaterThan(1.5);
  });
});

describe("flyovers", () => {
  /** The same town with one street carried over the others. */
  const raised = () =>
    buildOsmNetwork(
      town().map((e) =>
        e.type === "way" && e.tags?.name === "Street 1"
          ? { ...e, tags: { ...e.tags, bridge: "yes", layer: "1" } }
          : e,
      ),
      { project, halfSizeM: 3000, focus: { x: 40, y: 30 }, driveOnLeft: true },
    )!;

  it("climbs to the deck without steps or steep ramps", () => {
    const net = raised();
    expect(build().decks).toEqual([]);
    expect(net.decks!.length).toBeGreaterThan(0);
    expect(Math.max(...net.edges.flatMap((e) => e.points.map((p) => p.z ?? 0)))).toBeCloseTo(6.5);
    for (const e of net.edges.filter((x) => !x.overlay)) {
      for (const [node, p] of [[e.a, e.points[0]!], [e.b, e.points.at(-1)!]] as const)
        expect(net.nodes[node]!.z ?? 0).toBeCloseTo(p.z ?? 0, 1);
      for (let s = 10; s < e.length; s += 10)
        expect(Math.abs(pointOnEdge(e, s, 1).z - pointOnEdge(e, s - 10, 1).z)).toBeLessThan(0.6);
    }
  });

  it("carries cars over it at deck height", () => {
    setOrigin(PUNE);
    setNetwork(raised());
    const engine = new SimulationEngine(() => undefined);
    let top = 0;
    for (let i = 0; i < 1500; i++) {
      engine.step();
      if (i % 10 === 0) top = Math.max(top, ...engine.snapshot().vehicles.map((v) => v.z));
    }
    expect(top).toBeCloseTo(6.5, 0);
  });
});

describe("tiny one-way loops", () => {
  it("are left after one lap, so a convoy cannot block itself", () => {
    // Outside town, one-way roads lead into tiny circles and back out, as where divided roads end.
    const oneway = { highway: "primary", oneway: "yes" };
    const roads = [0, 2, 5].flatMap((row): OsmElement[] =>
      [-1, 1].flatMap((side): OsmElement[] => {
        const col = side === 1 ? SIZE : 0;
        const place = (r: number, out: number) => ({
          lat: PUNE.lat + (r - SIZE / 2) * BLOCK_DEG,
          lon: PUNE.lng + (col - SIZE / 2 + side * out) * BLOCK_DEG,
        });
        const id = 8000 + row * 10 + col;
        const [a, b] = [place(row + 0.485, 0.6), place(row + 0.515, 0.6)];
        const way = (n: number, nodes: number[], geometry: { lat: number; lon: number }[]): OsmElement => ({
          type: "way", id: id + n * 1000, nodes, geometry, tags: oneway,
        });
        return [
          way(1, [row * 100 + col, id], [place(row, 0), a]),
          way(2, [id, id + 5000], [a, b]),
          way(3, [id + 5000, id + 6000, id], [b, place(row + 0.5, 0.62), a]),
          way(4, [id + 5000, (row + 1) * 100 + col], [b, place(row + 1, 0)]),
        ];
      }),
    );
    setOrigin(PUNE);
    setNetwork(
      buildOsmNetwork([...town(), ...roads], {
        project, halfSizeM: 3000, focus: { x: 40, y: 30 }, driveOnLeft: true,
      })!,
    );
    const engine = new SimulationEngine(() => undefined);
    const centres = [0, 2, 5].flatMap((row) =>
      [-0.61, SIZE + 0.61].map((col) =>
        project(PUNE.lat + (row + 0.5 - SIZE / 2) * BLOCK_DEG, PUNE.lng + (col - SIZE / 2) * BLOCK_DEG),
      ),
    );
    /** Angle each car has turned since it came near a circle. */
    const turned = new Map<string, { heading: number; angle: number }>();
    let visits = 0;
    let most = 0;
    for (let i = 0; i < 6000; i++) {
      engine.step();
      for (const v of engine.snapshot().vehicles) {
        if (!centres.some((c) => Math.hypot(c.x - v.x, c.y - v.y) < 25)) {
          turned.delete(v.id);
          continue;
        }
        const last = turned.get(v.id);
        if (!last) visits++;
        const change = last ? Math.atan2(Math.sin(v.heading - last.heading), Math.cos(v.heading - last.heading)) : 0;
        const angle = (last?.angle ?? 0) + change;
        turned.set(v.id, { heading: v.heading, angle });
        most = Math.max(most, Math.abs(angle));
      }
    }
    expect(visits).toBeGreaterThan(10);
    expect(most).toBeLessThan(Math.PI * 4);
  });
});

describe("moving the origin", () => {
  it("gathers the fleet and the built-in zones around the new place", () => {
    const demo = districtFleet(pointToCell({ x: 0, y: 0 }, 7));
    setOrigin(PUNE);
    const here = pointToCell({ x: 0, y: 0 }, 7);
    // The API gets the home district as an argument and must reach the same number.
    const fleet = districtFleet(here);
    expect(fleet).toBeGreaterThan(1000);
    for (const zone of cityGeofences()) expect(geofenceSchema.safeParse(zone).success).toBe(true);
    setOrigin(null);
    expect(districtFleet(here)).toBe(0);
    expect(districtFleet(here, here)).toBe(fleet);
    expect(districtFleet(pointToCell({ x: 0, y: 0 }, 7))).toBe(demo);
  });
});
