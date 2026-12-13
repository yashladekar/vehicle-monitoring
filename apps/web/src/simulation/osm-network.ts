import type { Point } from "@vehicle-monitoring/voc-core";
import { createRandom } from "@vehicle-monitoring/voc-core/random";

import {
  type Corridor,
  nodeAxis,
  pointOnEdge,
  type RoadClass,
  type RoadEdge,
  type RoadNetwork,
  type RoadNode,
  type RoadPoint,
} from "./network";

/** What the Overpass query in lib/osm-roads.ts returns. */
export type OsmElement =
  | {
      type: "way";
      id: number;
      nodes: number[];
      geometry: { lat: number; lon: number }[];
      tags?: Record<string, string>;
    }
  | { type: "node"; id: number; lat: number; lon: number };

type Options = {
  project: (lat: number, lng: number) => Point;
  /** Roads are cut where they leave this square, in metres from the origin. */
  halfSizeM: number;
  focus: Point;
  driveOnLeft: boolean;
};

/** A stretch of road between two OSM nodes, before numbering. */
type Segment = {
  a: number;
  b: number;
  points: RoadPoint[];
  length: number;
  class: RoadClass;
  limitMps: number;
  oneway: boolean;
  bridgeM: number;
  name?: string;
};

const CLASS: Record<string, { class: RoadClass; limitMps: number }> = {
  motorway: { class: "arterial", limitMps: 22 },
  trunk: { class: "arterial", limitMps: 19.5 },
  primary: { class: "primary", limitMps: 15.5 },
  secondary: { class: "primary", limitMps: 14 },
  tertiary: { class: "secondary", limitMps: 12 },
};
const MINOR = { class: "secondary" as RoadClass, limitMps: 9 };
const RANK: Record<RoadClass, number> = { arterial: 3, primary: 2, secondary: 1 };

/** Nodes joined by roads shorter than this are one junction, such as a divided road's crossing. */
const JUNCTION_M = 40;
const SIGNAL_REACH_M = 45;
const MIN_SIGNALS = 8;
/** Height of one OpenStreetMap layer, and how fast ramps climb to it. */
const LAYER_M = 6.5;
const RAMP_SLOPE = 0.05;
/** Approach, dead zone and the shortest useful exit, in metres. */
const ROUTE_M = { approach: 480, deadZone: 620, exit: 400 };

const distance = (p: Point, q: Point) => Math.hypot(p.x - q.x, p.y - q.y);
const lengthOf = (points: Point[]) =>
  points.reduce((sum, p, i) => (i === 0 ? 0 : sum + distance(points[i - 1]!, p)), 0);
const turnBetween = (a: number, b: number) =>
  Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));

function groupBy<T, K>(items: Iterable<T>, key: (item: T) => K) {
  const groups = new Map<K, T[]>();
  for (const item of items) {
    const k = key(item);
    const group = groups.get(k);
    if (group) group.push(item);
    else groups.set(k, [item]);
  }
  return groups;
}

function speedLimit(tag: string | undefined, fallback: number) {
  const value = Number.parseFloat(tag ?? "");
  if (!Number.isFinite(value) || value <= 0) return fallback;
  return Math.min(22, Math.max(5.5, value * (tag!.includes("mph") ? 0.447 : 1 / 3.6)));
}

function toSegments(elements: OsmElement[], { project, halfSizeM }: Options): Segment[] {
  const ways = elements.filter((e) => e.type === "way");
  const uses = new Map<number, number>();
  for (const way of ways)
    way.nodes.forEach((id, i) =>
      // Ways always split at their ends, and wherever another way shares the node.
      uses.set(id, (uses.get(id) ?? 0) + (i === 0 || i === way.nodes.length - 1 ? 2 : 1)),
    );

  const segments: Segment[] = [];
  for (const { nodes, geometry, tags = {} } of ways) {
    const kind = tags.highway ?? "";
    const base = CLASS[kind] ?? (kind.endsWith("_link") ? { ...MINOR, limitMps: 11 } : MINOR);
    const backwards = tags.oneway === "-1";
    const oneway =
      backwards ||
      tags.oneway === "yes" ||
      (tags.oneway !== "no" && (tags.junction === "roundabout" || kind === "motorway"));
    const name = tags["name:en"] ?? tags.name ?? tags.ref;
    const wayLength = lengthOf(geometry.map((g) => project(g.lat, g.lon)));
    let ids: number[] = [];
    let points: RoadPoint[] = [];
    const flush = () => {
      const length = lengthOf(points);
      const bridge = tags.bridge !== undefined && tags.bridge !== "no";
      // Short spans over drains and streams barely rise above the road.
      if (bridge) {
        const layer = Math.min(4, Math.max(1, Number.parseInt(tags.layer ?? "1", 10) || 1));
        const z = Math.min(layer * LAYER_M, wayLength * 0.08);
        for (const p of points) p.z = Math.max(p.z ?? 0, z);
      }
      if (points.length > 1 && length > 0.5) {
        const first = ids[0]!;
        const last = ids.at(-1)!;
        segments.push({
          a: backwards ? last : first,
          b: backwards ? first : last,
          points: backwards ? points.toReversed() : points,
          length,
          class: base.class,
          limitMps: speedLimit(tags.maxspeed, base.limitMps),
          oneway,
          bridgeM: bridge ? length : 0,
          name,
        });
      }
      ids = [];
      points = [];
    };
    nodes.forEach((id, i) => {
      const at = geometry[i];
      const p: RoadPoint | undefined = at && project(at.lat, at.lon);
      if (!p || Math.max(Math.abs(p.x), Math.abs(p.y)) > halfSizeM) return flush();
      ids.push(id);
      points.push(p);
      if (uses.get(id)! > 1 && points.length > 1) {
        flush();
        ids = [id];
        // A copy, or a bridge would also lift the road that continues from it.
        points = [{ ...p }];
      }
    });
    flush();
  }
  return segments;
}

/** Raises the roads leading up to bridges, so every ramp is a steady climb with no steps. */
function addRamps(segments: Segment[]) {
  const height = new Map<number, number>();
  for (let changed = true; changed; ) {
    changed = false;
    for (const { a, b, points } of segments) {
      const lift = (p: RoadPoint, z: number) => {
        if (z <= (p.z ?? 0) + 0.01) return;
        p.z = z;
        changed = true;
      };
      const first = points[0]!;
      const last = points.at(-1)!;
      lift(first, height.get(a) ?? 0);
      lift(last, height.get(b) ?? 0);
      for (let i = 1; i < points.length; i++)
        lift(points[i]!, (points[i - 1]!.z ?? 0) - distance(points[i - 1]!, points[i]!) * RAMP_SLOPE);
      for (let i = points.length - 1; i > 0; i--)
        lift(points[i - 1]!, (points[i]!.z ?? 0) - distance(points[i - 1]!, points[i]!) * RAMP_SLOPE);
      for (const [node, p] of [[a, first], [b, last]] as const)
        if ((p.z ?? 0) > (height.get(node) ?? 0) + 0.01) {
          height.set(node, p.z!);
          changed = true;
        }
    }
  }
}

/** Keeps the largest part of the map where every road can reach every other, so no car gets stuck. */
function largestLoop(segments: Segment[]): Segment[] {
  const out = new Map<number, number[]>();
  const back = new Map<number, number[]>();
  const link = (map: Map<number, number[]>, from: number, to: number) => {
    const list = map.get(from);
    if (list) list.push(to);
    else map.set(from, [to]);
  };
  for (const s of segments) {
    link(out, s.a, s.b);
    link(back, s.b, s.a);
    if (s.oneway) continue;
    link(out, s.b, s.a);
    link(back, s.a, s.b);
  }
  // Kosaraju's algorithm, with explicit stacks because road chains run deep.
  const order: number[] = [];
  const seen = new Set<number>();
  for (const root of new Set([...out.keys(), ...back.keys()])) {
    if (seen.has(root)) continue;
    seen.add(root);
    const stack = [{ node: root, next: 0 }];
    while (stack.length > 0) {
      const top = stack.at(-1)!;
      const to = out.get(top.node)?.[top.next++];
      if (to === undefined) {
        order.push(top.node);
        stack.pop();
      } else if (!seen.has(to)) {
        seen.add(to);
        stack.push({ node: to, next: 0 });
      }
    }
  }
  let best = new Set<number>();
  const assigned = new Set<number>();
  for (const root of order.toReversed()) {
    if (assigned.has(root)) continue;
    const group = new Set([root]);
    const stack = [root];
    assigned.add(root);
    while (stack.length > 0)
      for (const to of back.get(stack.pop()!) ?? [])
        if (!assigned.has(to)) {
          assigned.add(to);
          group.add(to);
          stack.push(to);
        }
    if (group.size > best.size) best = group;
  }
  return segments.filter((s) => best.has(s.a) && best.has(s.b));
}

const reversed = (s: Segment): Segment => ({
  ...s,
  a: s.b,
  b: s.a,
  points: s.points.toReversed(),
});

/** Drops short dead ends, then joins segments that meet where no other road does. */
function simplify(input: Segment[]): Segment[] {
  const live = new Set<Segment>();
  const at = new Map<number, Set<Segment>>();
  const add = (s: Segment) => {
    live.add(s);
    for (const n of [s.a, s.b]) at.set(n, (at.get(n) ?? new Set<Segment>()).add(s));
  };
  const remove = (s: Segment) => {
    live.delete(s);
    at.get(s.a)?.delete(s);
    at.get(s.b)?.delete(s);
  };
  input.forEach(add);

  const ends = [...at.keys()];
  while (ends.length > 0) {
    const node = ends.pop()!;
    const [only, ...others] = at.get(node)!;
    if (!only || others.length > 0 || only.a === only.b || only.length > 120) continue;
    remove(only);
    ends.push(only.a === node ? only.b : only.a);
  }

  for (const [node, touching] of at) {
    if (touching.size !== 2) continue;
    let [first, second] = [...touching] as [Segment, Segment];
    if (first.a === first.b || second.a === second.b) continue;
    if (first.class !== second.class || first.oneway !== second.oneway) continue;
    if (first.oneway) {
      if (first.b !== node) [first, second] = [second, first];
      if (first.b !== node || second.a !== node) continue;
    }
    const before = first.b === node ? first : reversed(first);
    const after = second.a === node ? second : reversed(second);
    if (before.a === after.b) continue;
    remove(first);
    remove(second);
    const main = before.length >= after.length ? before : after;
    add({
      a: before.a,
      b: after.b,
      points: [...before.points, ...after.points.slice(1)],
      length: before.length + after.length,
      class: main.class,
      limitMps: main.limitMps,
      oneway: main.oneway,
      bridgeM: before.bridgeM + after.bridgeM,
      name: main.name ?? before.name ?? after.name,
    });
  }
  return [...live];
}

function makeEdge(
  id: number,
  a: number,
  b: number,
  points: RoadPoint[],
  rest: Pick<RoadEdge, "class" | "limitMps" | "tunnel" | "bridge" | "oneway" | "overlay" | "name">,
): RoadEdge {
  const cumulative = [0];
  for (let i = 1; i < points.length; i++)
    cumulative.push(cumulative[i - 1]! + distance(points[i - 1]!, points[i]!));
  return { id, a, b, points, cumulative, length: cumulative.at(-1)!, ...rest };
}

/** Heading of traffic arriving at this node along the edge. */
const arrival = (edge: RoadEdge, node: number) =>
  pointOnEdge(edge, edge.length, edge.b === node ? 1 : -1).heading;

/** Groups nodes into junctions and decides which have signals. */
function addSignals(nodes: RoadNode[], edges: RoadEdge[], mapped: Point[]) {
  const parent = nodes.map((n) => n.id);
  const root = (start: number): number => {
    let i = start;
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]!]!;
      i = parent[i]!;
    }
    return i;
  };
  for (const e of edges) if (e.length < JUNCTION_M) parent[root(e.a)] = root(e.b);

  const random = createRandom(77);
  const junctions = [...groupBy(nodes, (n) => root(n.id))].map(([id, members]) => {
    const approaches = members.flatMap((n) =>
      n.edges
        .map((e) => edges[e]!)
        .filter((e) => root(e.a) !== root(e.b))
        .map((edge) => ({ edge, heading: arrival(edge, n.id) })),
    );
    const main = approaches.toSorted(
      (a, b) => RANK[b.edge.class] - RANK[a.edge.class] || b.edge.length - a.edge.length,
    )[0];
    const rotation = main?.heading ?? 0;
    const phase = random();
    for (const n of members) Object.assign(n, { junction: id, rotation, phase });
    // A light only makes sense where roads cross or merge from different directions.
    const crossing =
      approaches.length >= 3 &&
      new Set(approaches.map((a) => nodeAxis(members[0]!, a.heading))).size === 2;
    const weight = approaches.reduce((sum, a) => sum + RANK[a.edge.class] - 1, 0);
    return { members, crossing, weight };
  });
  const light = (members: RoadNode[]) => {
    for (const n of members) n.signal = true;
  };

  let count = 0;
  const dark: typeof junctions = [];
  for (const j of junctions.filter((x) => x.crossing)) {
    if (j.members.some((n) => mapped.some((s) => distance(s, n) < SIGNAL_REACH_M))) {
      light(j.members);
      count++;
    } else dark.push(j);
  }
  // Signals are often missing from OpenStreetMap, so the busiest crossings stand in for them.
  dark.sort((a, b) => b.weight - a.weight);
  for (const j of dark.slice(0, Math.max(0, MIN_SIGNALS - count))) light(j.members);
}

/** The longest named roads become the corridors that can be given signal priority. */
function findCorridors(nodes: RoadNode[], edges: RoadEdge[]): Corridor[] {
  const roads = [...groupBy(edges, (e) => e.name)].flatMap(([name, list]) =>
    name === undefined
      ? []
      : [{ name, list, score: list.reduce((sum, e) => sum + e.length * RANK[e.class], 0) }],
  );
  return roads
    .sort((a, b) => b.score - a.score)
    .slice(0, 2)
    .map(({ name, list }, i) => {
      const signals = new Map<number, Corridor["signals"][number]>();
      for (const edge of list)
        for (const id of [edge.a, edge.b]) {
          const node = nodes[id]!;
          if (!node.signal || signals.has(id)) continue;
          const axis = nodeAxis(node, arrival(edge, id));
          // The whole junction follows, or its cross street would keep the old timing.
          for (const other of nodes)
            if (other.junction === node.junction) signals.set(other.id, { node: other.id, axis });
        }
      return {
        id: `corridor-${i + 1}`,
        name,
        edges: list.map((e) => e.id),
        signals: [...signals.values()],
      };
    });
}

/** A long run without sharp turns, preferring major roads and few signals. */
function findRoute(nodes: RoadNode[], edges: RoadEdge[], maxTurn: number) {
  const wanted = ROUTE_M.approach + ROUTE_M.deadZone + ROUTE_M.exit;
  let best: { points: RoadPoint[]; end: number; cost: number } | null = null;
  const along = (edge: RoadEdge, dir: 1 | -1) => (dir === 1 ? edge.points : edge.points.toReversed());
  for (const first of edges)
    for (const firstDir of first.oneway ? ([1] as const) : ([1, -1] as const)) {
      let edge = first;
      let dir: 1 | -1 = firstDir;
      const parts = [along(edge, dir)];
      let length = edge.length;
      let cost = (3 - RANK[edge.class]) * edge.length;
      const used = new Set([edge.id]);
      while (length < wanted) {
        const node = nodes[dir === 1 ? edge.b : edge.a]!;
        const { heading } = pointOnEdge(edge, edge.length, dir);
        const next = node.edges
          .map((id) => edges[id]!)
          .filter((e) => !used.has(e.id) && (!e.oneway || e.a === node.id))
          .map((e) => {
            const d: 1 | -1 = e.a === node.id ? 1 : -1;
            return { e, d, turn: turnBetween(pointOnEdge(e, 0, d).heading, heading) };
          })
          .sort((a, b) => a.turn - b.turn)[0];
        if (!next || next.turn > maxTurn) break;
        edge = next.e;
        dir = next.d;
        used.add(edge.id);
        parts.push(along(edge, dir).slice(1));
        length += edge.length;
        cost += (3 - RANK[edge.class]) * edge.length + (node.signal ? 400 : 0) + next.turn * 300;
      }
      if (length >= wanted && (!best || cost < best.cost))
        best = { points: parts.flat(), end: dir === 1 ? edge.b : edge.a, cost };
    }
  return best;
}

/** Splits a line at a distance along it. */
function splitAt(points: RoadPoint[], at: number): [RoadPoint[], RoadPoint[]] {
  let walked = 0;
  for (let i = 1; i < points.length; i++) {
    const p = points[i - 1]!;
    const q = points[i]!;
    const step = distance(p, q);
    if (walked + step > at) {
      const k = (at - walked) / step;
      const cut = {
        x: p.x + (q.x - p.x) * k,
        y: p.y + (q.y - p.y) * k,
        z: (p.z ?? 0) + ((q.z ?? 0) - (p.z ?? 0)) * k,
      };
      return [
        [...points.slice(0, i), cut],
        [cut, ...points.slice(i)],
      ];
    }
    walked += step;
  }
  throw new RangeError("The line is shorter than the distance");
}

/**
 * Turns OpenStreetMap roads into a network the engine can drive on. Returns null where there are
 * too few connected roads to run the fleet.
 */
export function buildOsmNetwork(elements: OsmElement[], options: Options): RoadNetwork | null {
  const mapped = toSegments(elements, options);
  addRamps(mapped);
  const segments = simplify(largestLoop(mapped));

  const nodes: RoadNode[] = [];
  const addNode = (p: RoadPoint) =>
    nodes.push({ x: p.x, y: p.y, z: p.z ?? 0, id: nodes.length, edges: [], signal: false, phase: 0 }) - 1;
  const numbers = new Map<number, number>();
  const nodeFor = (osmId: number, p: RoadPoint) => {
    const id = numbers.get(osmId) ?? addNode(p);
    numbers.set(osmId, id);
    return id;
  };
  const edges = segments.map((s, id) => {
    const a = nodeFor(s.a, s.points[0]!);
    const b = nodeFor(s.b, s.points.at(-1)!);
    for (const n of new Set([a, b])) nodes[n]!.edges.push(id);
    return makeEdge(id, a, b, s.points, {
      class: s.class,
      limitMps: s.limitMps,
      tunnel: false,
      bridge: s.bridgeM > s.length / 2,
      oneway: s.oneway,
      name: s.name,
    });
  });
  if (edges.filter((e) => !e.bridge && e.length > 120).length < 12) return null;

  addSignals(
    nodes,
    edges,
    elements.filter((e) => e.type === "node").map((e) => options.project(e.lat, e.lon)),
  );
  const corridors = findCorridors(nodes, edges);
  const route = findRoute(nodes, edges, 0.6) ?? findRoute(nodes, edges, 1.7);
  if (!route) return null;
  // The school zone sits on a smaller road, some way from the middle.
  const school = edges
    .filter((e) => e.class !== "arterial" && e.length > 120)
    .map((e) => pointOnEdge(e, e.length / 2, 1))
    .sort((a, b) => Math.abs(Math.hypot(a.x, a.y) - 1500) - Math.abs(Math.hypot(b.x, b.y) - 1500))[0];

  // The scenario's stretch is laid over the real road, so the rest of the traffic is unaffected.
  const [approach, rest] = splitAt(route.points, ROUTE_M.approach);
  const [deadZone, exit] = splitAt(rest, ROUTE_M.deadZone);
  const stops = [addNode(approach[0]!), addNode(deadZone[0]!), addNode(exit[0]!), route.end];
  const tunnelRoute = [approach, deadZone, exit].map((points, i) => {
    const edge = makeEdge(edges.length, stops[i]!, stops[i + 1]!, points, {
      class: "arterial",
      limitMps: 17,
      tunnel: i === 1,
      bridge: false,
      oneway: true,
      overlay: true,
    });
    edges.push(edge);
    return edge.id;
  });

  const side = options.driveOnLeft ? -1 : 1;
  return {
    nodes,
    edges,
    streets: [],
    river: [],
    riverWidth: 0,
    tunnelRoute,
    tunnelEdge: tunnelRoute[1]!,
    corridors,
    deadZoneName: "coverage gap",
    laneOffset: { driving: 2.5 * side, parked: 7 * side },
    centre: { name: "Low emission centre", at: { x: 0, y: 0 } },
    school: { name: "School zone", at: school ? { x: school.x, y: school.y } : { x: 0, y: 0 } },
    focus: options.focus,
    decks: mapped
      .filter((s) => s.points.some((p) => (p.z ?? 0) > 0.5))
      .map((s) => ({ points: s.points, class: s.class, oneway: s.oneway })),
  };
}
