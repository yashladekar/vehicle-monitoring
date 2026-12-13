import { facesSignal, pointOnEdge, type RoadEdge, type RoadNetwork } from "./network";
import { signalFor, type SignalPriority } from "./signals";

/** Finds places on the active roads where a scenario can be staged. */

export type PathStep = { edge: number; dir: 1 | -1 };
export const laneKey = ({ edge, dir }: PathStep) => `${edge}:${dir}`;

export type Stage = {
  steps: PathStep[];
  /** Metres from the start of the first step to the place where it happens. */
  at: number;
};

/** Turns gentler than this count as carrying straight on. */
const STRAIGHT_RAD = 0.35;
/** Run-ups never include a sharper turn, so a staged car arrives at speed. */
const RUN_UP_TURN_RAD = 0.9;

const headingAt = (edge: RoadEdge, dir: 1 | -1, end: "start" | "end") =>
  pointOnEdge(edge, end === "start" ? 0 : edge.length, dir).heading;
const turnBetween = (a: number, b: number) =>
  Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));

/** The option with the lowest cost. Infinity rules one out. */
function cheapest<T>(options: T[], cost: (option: T) => number): T | null {
  let found: T | null = null;
  let lowest = Infinity;
  for (const option of options) {
    const c = cost(option);
    if (c < lowest) {
      lowest = c;
      found = option;
    }
  }
  return found;
}

/** The road that carries straight on at the end of a step, if there is one. */
export function straightOn(network: RoadNetwork, step: PathStep): PathStep | null {
  const edge = network.edges[step.edge]!;
  const nodeId = step.dir === 1 ? edge.b : edge.a;
  const heading = headingAt(edge, step.dir, "end");
  const options = network.nodes[nodeId]!.edges.flatMap((id): PathStep[] => {
    const next = network.edges[id]!;
    if (id === edge.id || next.tunnel || next.overlay || (next.oneway && next.a !== nodeId))
      return [];
    return [{ edge: id, dir: next.a === nodeId ? 1 : -1 }];
  });
  return cheapest(options, (o) => {
    const turn = turnBetween(headingAt(network.edges[o.edge]!, o.dir, "start"), heading);
    return turn < STRAIGHT_RAD ? turn : Infinity;
  });
}

/** Roads leading up to `last`, ending with it, for at least `metres` where the map allows it. */
export function runUp(network: RoadNetwork, last: PathStep, metres: number) {
  const steps = [last];
  let length = network.edges[last.edge]!.length;
  while (length < metres) {
    const first = steps[0]!;
    const edge = network.edges[first.edge]!;
    const nodeId = first.dir === 1 ? edge.a : edge.b;
    const heading = headingAt(edge, first.dir, "start");
    const options = network.nodes[nodeId]!.edges.flatMap((id): PathStep[] => {
      const from = network.edges[id]!;
      const dir = from.b === nodeId ? 1 : -1;
      if (from.tunnel || from.overlay || (from.oneway && dir === -1)) return [];
      return steps.some((s) => s.edge === id) ? [] : [{ edge: id, dir }];
    });
    const before = cheapest(options, (o) => {
      const turn = turnBetween(headingAt(network.edges[o.edge]!, o.dir, "end"), heading);
      return turn < RUN_UP_TURN_RAD ? turn : Infinity;
    });
    if (!before) break;
    steps.unshift(before);
    length += network.edges[before.edge]!.length;
  }
  return { steps, length };
}

/** Every lane traffic may be staged on. */
const lanes = (network: RoadNetwork) =>
  network.edges
    .filter((e) => !e.tunnel && !e.overlay)
    .flatMap((e): PathStep[] =>
      e.oneway
        ? [{ edge: e.id, dir: 1 }]
        : [
            { edge: e.id, dir: 1 },
            { edge: e.id, dir: -1 },
          ],
    );

type Near = { x: number; y: number };

/**
 * A signalled junction whose light has the wanted colour when a car `metres` away gets there.
 * The closest to `near` wins, but a long straight approach is worth a detour.
 */
export function junctionStage(
  network: RoadNetwork,
  near: Near,
  {
    color,
    metres,
    timeS,
    priority,
  }: { color: "green" | "red"; metres: number; timeS: number; priority?: SignalPriority },
): Stage | null {
  const lane = cheapest(lanes(network), (step) => {
    const edge = network.edges[step.edge]!;
    if (edge.bridge || edge.length < 60 || !facesSignal(network, edge, step.dir)) return Infinity;
    if (!straightOn(network, step)) return Infinity;
    const nodeId = step.dir === 1 ? edge.b : edge.a;
    const node = network.nodes[nodeId]!;
    const heading = headingAt(edge, step.dir, "end");
    const arrival = timeS + metres / Math.min(edge.limitMps, 14.5);
    // Two seconds either way, because the arrival time is an estimate.
    const suits = [-2, 0, 2].every(
      (d) =>
        signalFor(network, nodeId, heading, Math.max(0, arrival + d), priority).color === color,
    );
    const shortfall = Math.max(0, metres - runUp(network, step, metres).length);
    return (
      Math.hypot(node.x - near.x, node.y - near.y) +
      (suits ? 0 : 20_000) +
      shortfall * 50 +
      Math.max(0, 150 - edge.length) * 6
    );
  });
  if (!lane) return null;
  const { steps, length } = runUp(network, lane, metres + 160);
  return { steps: [...steps, straightOn(network, lane)!], at: length };
}

/** An open stretch of ground-level road with a long run-up. */
export function roadStage(network: RoadNetwork, near: Near, metres: number): Stage | null {
  const lane = cheapest(lanes(network), (step) => {
    const edge = network.edges[step.edge]!;
    if (edge.bridge || edge.length < 130) return Infinity;
    const shortfall = Math.max(0, metres - runUp(network, step, metres).length);
    const middle = pointOnEdge(edge, edge.length / 2, step.dir);
    return Math.hypot(middle.x - near.x, middle.y - near.y) + shortfall * 50;
  });
  if (!lane) return null;
  const { steps, length } = runUp(network, lane, metres);
  return { steps, at: length - 20 };
}

/** The highest and longest raised road, entered `metres` before its end. */
export function flyoverStage(network: RoadNetwork, metres: number): Stage | null {
  const lane = cheapest(lanes(network), (step) => {
    const edge = network.edges[step.edge]!;
    if (!edge.bridge || edge.length < 40) return Infinity;
    const height = Math.max(...edge.points.map((p) => p.z ?? 0));
    return -(Math.min(edge.length, 400) + height * 40);
  });
  if (!lane) return null;
  return { steps: [lane], at: Math.max(6, network.edges[lane.edge]!.length - metres) };
}
