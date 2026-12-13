import type { Point } from "@vehicle-monitoring/voc-core";
import { createRandom } from "@vehicle-monitoring/voc-core/random";

/**
 * A synthetic ring-and-radial city in local metres. Built deterministically, so the worker that
 * drives on it and the map that draws it share one definition without sending geometry around.
 */

export type RoadClass = "arterial" | "primary" | "secondary";
/** `z` is metres above the ground, left out where the road is on it. */
export type RoadPoint = Point & { z?: number };
export type RoadEdge = {
  id: number;
  a: number;
  b: number;
  points: RoadPoint[];
  /** Cumulative distance at each point. */
  cumulative: number[];
  length: number;
  class: RoadClass;
  limitMps: number;
  tunnel: boolean;
  bridge: boolean;
  /** Driven from a to b only. */
  oneway?: boolean;
  /** Laid over real roads for the dead zone scenario, so ordinary traffic never joins it. */
  overlay?: boolean;
  name?: string;
};
export type RoadNode = RoadPoint & {
  id: number;
  edges: number[];
  signal: boolean;
  phase: number;
  /** Nodes of one real junction share its id, phase and rotation. */
  junction?: number;
  /** Heading of the main road, so skewed crossings still split into two phases. */
  rotation?: number;
};
export type SignalAxis = "ew" | "ns";
export type Corridor = {
  id: string;
  name: string;
  edges: number[];
  /** Signals along the corridor, with the phase that serves it. */
  signals: { node: number; axis: SignalAxis }[];
};
export const signalAxis = (heading: number): SignalAxis =>
  Math.abs(Math.cos(heading)) >= Math.SQRT1_2 ? "ew" : "ns";

/** Which of the two signal phases serves traffic reaching a node with this heading. */
export const nodeAxis = (node: RoadNode, heading: number) =>
  signalAxis(heading - (node.rotation ?? 0));

export type RoadNetwork = {
  nodes: RoadNode[];
  edges: RoadEdge[];
  /** Local streets: drawn for texture, never driven. */
  streets: Point[][];
  river: Point[];
  riverWidth: number;
  /** Approach, tunnel and exit edges, driven eastbound in the tunnel scenario. */
  tunnelRoute: number[];
  tunnelEdge: number;
  corridors: Corridor[];
  /** What the scenario calls the stretch without coverage. */
  deadZoneName: string;
  /** Metres a car keeps from the centre line, positive to the right of travel. */
  laneOffset: { driving: number; parked: number };
  /** Built-in zones. The demo city uses the defaults. */
  centre?: { name: string; at: Point };
  school?: { name: string; at: Point };
  /** Where the driver's car starts. */
  focus?: Point;
  /** Raised roads, drivable or not, for drawing. */
  decks?: { points: RoadPoint[]; class: RoadClass; oneway: boolean }[];
};

const RINGS = [450, 1000, 1650, 2400, 3250, 4200, 5200];
const SPOKES = [12, 12, 12, 24, 24, 24, 24];
const STRETCH = 1.28;
const RIVER_WIDTH = 300;

const riverX = (y: number) => 2480 + 420 * Math.sin(y / 1500) * Math.min(1, Math.abs(y) / 900);

function place(radius: number, angle: number): Point {
  const x = radius * Math.cos(angle) * STRETCH;
  const y = radius * Math.sin(angle);
  // A gentle warp keeps rings from looking drafted; it vanishes along the tunnel axis.
  const k = Math.min(1, Math.abs(y) / 700);
  return {
    x: x + k * 130 * Math.sin(y / 830 + 1.2) + k * 60 * Math.sin(x / 510),
    y: y + k * 120 * Math.sin(x / 940 + 0.6),
  };
}

function curve(r0: number, a0: number, r1: number, a1: number, steps: number) {
  return Array.from({ length: steps + 1 }, (_, i) =>
    place(r0 + ((r1 - r0) * i) / steps, a0 + ((a1 - a0) * i) / steps),
  );
}

const crossesRiver = (points: Point[]) =>
  points.some((p, i) => {
    const q = points[i + 1];
    return q !== undefined && p.x < riverX(p.y) !== q.x < riverX(q.y);
  });
const touchesRiver = (p: Point) => Math.abs(p.x - riverX(p.y)) < RIVER_WIDTH / 2 + 40;

const LIMITS: Record<RoadClass, number> = { arterial: 22, primary: 15.5, secondary: 12.5 };

export function buildNetwork(): RoadNetwork {
  const random = createRandom(77);
  const nodes: RoadNode[] = [];
  const index: number[][] = RINGS.map((r, ring) =>
    Array.from({ length: SPOKES[ring]! }, (_, s) => {
      const id = nodes.length;
      const p = place(r, (s / SPOKES[ring]!) * Math.PI * 2);
      nodes.push({ ...p, id, edges: [], signal: false, phase: random() });
      return id;
    }),
  );
  const at = (ring: number, spoke: number) => index[ring]![spoke % SPOKES[ring]!]!;

  const edges: RoadEdge[] = [];
  let tunnelEdge = -1;
  const addEdge = (a: number, b: number, points: Point[], cls: RoadClass, tunnel = false) => {
    const water = !tunnel && crossesRiver(points);
    if (water && cls === "secondary") return -1;
    const cumulative = [0];
    for (let i = 1; i < points.length; i++)
      cumulative.push(
        cumulative[i - 1]! +
          Math.hypot(points[i]!.x - points[i - 1]!.x, points[i]!.y - points[i - 1]!.y),
      );
    const id = edges.length;
    edges.push({
      id,
      a,
      b,
      points,
      cumulative,
      length: cumulative.at(-1)!,
      class: cls,
      limitMps: LIMITS[cls],
      tunnel,
      bridge: water,
    });
    nodes[a]!.edges.push(id);
    nodes[b]!.edges.push(id);
    return id;
  };

  RINGS.forEach((r, ring) => {
    const n = SPOKES[ring]!;
    const cls: RoadClass = ring === 3 || ring === 6 ? "arterial" : ring === 1 ? "primary" : "secondary";
    for (let s = 0; s < n; s++) {
      if (cls === "secondary" && ring > 0 && random() < 0.14) continue;
      const a0 = (s / n) * Math.PI * 2;
      const a1 = ((s + 1) / n) * Math.PI * 2;
      addEdge(at(ring, s), at(ring, s + 1), curve(r, a0, r, a1, 8), cls);
    }
    const next = RINGS[ring + 1];
    if (next === undefined) return;
    const m = SPOKES[ring + 1]!;
    for (let s = 0; s < n; s++) {
      const angle = (s / n) * Math.PI * 2;
      const east = s === 0;
      const major = east || s % (n / 6) === 0;
      if (!major && random() < 0.16) continue;
      const id = addEdge(
        at(ring, s),
        at(ring + 1, (s * m) / n),
        curve(r, angle, next, angle, 6),
        east ? "arterial" : major ? "primary" : "secondary",
        east && ring === 2,
      );
      if (east && ring === 2) tunnelEdge = id;
    }
  });

  for (const node of nodes) {
    const classes = node.edges.map((e) => edges[e]!.class);
    const tunnelPortal = node.edges.includes(tunnelEdge);
    node.signal =
      !tunnelPortal && node.edges.length >= 3 && classes.filter((c) => c !== "secondary").length >= 3;
  }

  // Block-level streets, kept out of the river.
  const streets: Point[][] = [];
  const addStreet = (points: Point[]) => {
    let run: Point[] = [];
    for (const p of points) {
      if (touchesRiver(p)) {
        if (run.length > 1) streets.push(run);
        run = [];
      } else run.push(p);
    }
    if (run.length > 1) streets.push(run);
  };
  for (let ring = 0; ring < RINGS.length - 1; ring++) {
    const r0 = RINGS[ring]!;
    const r1 = RINGS[ring + 1]!;
    const n = SPOKES[ring + 1]!;
    for (let s = 0; s < n; s++) {
      const a0 = (s / n) * Math.PI * 2;
      const a1 = ((s + 1) / n) * Math.PI * 2;
      const rows = Math.max(1, Math.round((r1 - r0) / 210) - 1);
      const cols = Math.max(1, Math.round(((a1 - a0) * r0 * 1.1) / 190) - 1);
      for (let i = 1; i <= rows; i++)
        if (random() > 0.12) {
          const r = r0 + ((r1 - r0) * i) / (rows + 1);
          const from = random() < 0.25 ? 0.35 : 0;
          addStreet(curve(r, a0 + (a1 - a0) * from, r, a1, 10));
        }
      for (let i = 1; i <= cols; i++)
        if (random() > 0.12) {
          const a = a0 + ((a1 - a0) * i) / (cols + 1);
          const to = random() < 0.25 ? 0.6 : 1;
          addStreet(curve(r0, a, r0 + (r1 - r0) * to, a, 10));
        }
    }
  }

  const eastbound = (ring: number) =>
    nodes[at(ring, 0)]!.edges.find((e) => edges[e]!.b === at(ring + 1, 0) && edges[e]!.a === at(ring, 0))!;

  /** A straight run through the city: two opposite spokes, numbered 0 to 11 from east. */
  const corridor = (id: string, name: string, spoke: number): Corridor => {
    const route: number[] = [];
    const signals: Corridor["signals"] = [];
    for (const side of [spoke, spoke + 6])
      for (let ring = 0; ring < RINGS.length - 1; ring++) {
        const from = at(ring, (side * SPOKES[ring]!) / 12);
        const to = at(ring + 1, (side * SPOKES[ring + 1]!) / 12);
        const edge = edges.find((e) => e.a === from && e.b === to);
        if (!edge) continue;
        route.push(edge.id);
        for (const node of [from, to])
          if (nodes[node]!.signal && !signals.some((s) => s.node === node)) {
            const end = node === from ? 0 : edge.length;
            signals.push({ node, axis: signalAxis(pointOnEdge(edge, end, 1).heading) });
          }
      }
    return { id, name, edges: route, signals };
  };

  return {
    corridors: [
      corridor("east-west", "East-west axis", 0),
      corridor("northeast-southwest", "Northeast-southwest axis", 2),
    ],
    nodes,
    edges,
    streets,
    river: Array.from({ length: 61 }, (_, i) => {
      const y = -7500 + i * 250;
      return { x: riverX(y), y };
    }),
    riverWidth: RIVER_WIDTH,
    tunnelRoute: [eastbound(1), tunnelEdge, eastbound(3)],
    tunnelEdge,
    deadZoneName: "river tunnel",
    laneOffset: { driving: 8, parked: 24 },
  };
}

let demo: RoadNetwork | undefined;
let active: RoadNetwork | null = null;
/** The roads of the active place, or the demo city when there is none. */
export const getNetwork = () => active ?? (demo ??= buildNetwork());
export const setNetwork = (network: RoadNetwork | null) => {
  active = network;
};

/** Real junctions end at the middle of the crossing, so their stop lines sit before it. */
export const stopLineM = (node: RoadNode) => (node.junction === undefined ? 0 : 10);

/** Comfortable sideways acceleration, in m/s². */
const LATERAL_MPS2 = 2.5;
/** Curvature is measured over this far each way, which smooths out how finely a road was drawn. */
const BEND_REACH_M = 12;
export type Bend = { from: number; to: number; speed: number };
const bendCache = new WeakMap<RoadEdge, Bend[]>();

/** Stretches too tight for the road's limit, measured from its `a` end. */
export function bendsOf(edge: RoadEdge): Bend[] {
  let bends = bendCache.get(edge);
  if (!bends) {
    bends = edge.cumulative.slice(1, -1).flatMap((s) => {
      const before = pointOnEdge(edge, s - BEND_REACH_M, 1).heading;
      const after = pointOnEdge(edge, s + BEND_REACH_M, 1).heading;
      const turn = Math.abs(Math.atan2(Math.sin(after - before), Math.cos(after - before)));
      const speed = Math.max(4, Math.sqrt((LATERAL_MPS2 * 2 * BEND_REACH_M) / Math.max(turn, 1e-6)));
      return speed < edge.limitMps ? [{ from: s - BEND_REACH_M, to: s + BEND_REACH_M, speed }] : [];
    });
    bendCache.set(edge, bends);
  }
  return bends;
}

/** Whether traffic on `edge` is heading for a signal, rather than already inside its junction. */
export function facesSignal(network: RoadNetwork, edge: RoadEdge, dir: 1 | -1) {
  if (edge.oneway && dir === -1) return false;
  const from = network.nodes[dir === 1 ? edge.a : edge.b]!;
  const to = network.nodes[dir === 1 ? edge.b : edge.a]!;
  return to.signal && (to.junction === undefined || to.junction !== from.junction);
}

/** Position and heading `s` metres along an edge; dir -1 travels from b to a. */
export function pointOnEdge(edge: RoadEdge, s: number, dir: 1 | -1) {
  const d = Math.max(0, Math.min(edge.length, dir === 1 ? s : edge.length - s));
  let i = 1;
  while (i < edge.cumulative.length - 1 && edge.cumulative[i]! < d) i++;
  const p = edge.points[i - 1]!;
  const q = edge.points[i]!;
  const span = edge.cumulative[i]! - edge.cumulative[i - 1]!;
  const k = span > 0 ? (d - edge.cumulative[i - 1]!) / span : 0;
  return {
    x: p.x + (q.x - p.x) * k,
    y: p.y + (q.y - p.y) * k,
    z: (p.z ?? 0) + ((q.z ?? 0) - (p.z ?? 0)) * k,
    heading: Math.atan2((q.y - p.y) * dir, (q.x - p.x) * dir),
  };
}
