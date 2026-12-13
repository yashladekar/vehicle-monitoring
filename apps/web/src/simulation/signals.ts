import type { RoadNetwork } from "./network";

const CYCLE_S = 44;
const GREEN_S = 19;

export type SignalState = { green: boolean; secondsToChange: number };

/**
 * Two-phase signal. Approaches closer to east-west share one phase and north-south the other, so
 * the map and the worker derive identical lights from simulation time alone.
 */
export function signalFor(
  network: RoadNetwork,
  nodeId: number,
  heading: number,
  timeS: number,
): SignalState {
  const node = network.nodes[nodeId]!;
  const eastWest = Math.abs(Math.cos(heading)) >= Math.SQRT1_2;
  const offset = node.phase * CYCLE_S + (eastWest ? 0 : CYCLE_S / 2);
  const t = (timeS + offset) % CYCLE_S;
  return t < GREEN_S
    ? { green: true, secondsToChange: GREEN_S - t }
    : { green: false, secondsToChange: CYCLE_S - t };
}
