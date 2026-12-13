import { nodeAxis, type RoadNetwork, type SignalAxis } from "./network";

const CYCLE_S = 44;
const GREEN_S = 19;
/** Fills the gap before the cross street starts, so the two never overlap. */
const YELLOW_S = 3;
/** With corridor priority its phase runs longer and the cross street starts later. */
const PRIORITY_GREEN_S = 27;
const YIELD_DELAY_S = 8;

export type SignalColor = "green" | "yellow" | "red";
/** `secondsToChange` counts to the end of green, or from yellow and red to the next green. */
export type SignalState = { color: SignalColor; green: boolean; secondsToChange: number };
export type SignalPriority = ReadonlyMap<number, SignalAxis>;

/** Signals held for the corridors that currently have priority. */
export const signalPriority = (
  network: RoadNetwork,
  active: (corridorId: string) => boolean,
): SignalPriority =>
  new Map(
    network.corridors
      .filter((c) => active(c.id))
      .flatMap((c) => c.signals.map((s) => [s.node, s.axis] as const)),
  );

/**
 * Two-phase signal. Approaches closer to east-west share one phase and north-south the other, so
 * the map and the worker derive identical lights from time and corridor priority alone.
 */
export function signalFor(
  network: RoadNetwork,
  nodeId: number,
  heading: number,
  timeS: number,
  priority?: SignalPriority,
): SignalState {
  const node = network.nodes[nodeId]!;
  const axis = nodeAxis(node, heading);
  const offset = node.phase * CYCLE_S + (axis === "ew" ? 0 : CYCLE_S / 2);
  const t = (timeS + offset) % CYCLE_S;
  const favoured = priority?.get(nodeId);
  const start = favoured && favoured !== axis ? YIELD_DELAY_S : 0;
  const end = favoured === axis ? PRIORITY_GREEN_S : GREEN_S;
  if (t >= start && t < end) return { color: "green", green: true, secondsToChange: end - t };
  return {
    color: t >= end && t < end + YELLOW_S ? "yellow" : "red",
    green: false,
    secondsToChange: t < start ? start - t : CYCLE_S - t + start,
  };
}
