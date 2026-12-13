import { cellToLatLng } from "h3-js";
import { z } from "zod";

import { HOME_METRO, type LatLng } from "./geo";
import { createRandom, hashString } from "./random";

/** Something that blocks or slows a road, from a traffic service or from the simulation. */
export const roadIncidentKindSchema = z.enum([
  "accident",
  "breakdown",
  "roadworks",
  "lane_closure",
  "closure",
  "jam",
  "flooding",
  "hazard",
]);
export type RoadIncidentKind = z.infer<typeof roadIncidentKindSchema>;
export const ROAD_INCIDENT_LABEL: Record<RoadIncidentKind, string> = {
  accident: "Accident",
  breakdown: "Broken-down vehicle",
  roadworks: "Roadworks",
  lane_closure: "Lane closed",
  closure: "Road closed",
  jam: "Traffic jam",
  flooding: "Flooding",
  hazard: "Hazard",
};

export type RoadIncident = LatLng & {
  id: string;
  kind: RoadIncidentKind;
  description: string;
  road: string | null;
  delayMin: number | null;
  /** "tomtom" is real. "simulated" is made up, and the app has to say so. */
  source: "tomtom" | "simulated";
};

export const demoCentre = (): LatLng => {
  const [lat, lng] = cellToLatLng(HOME_METRO);
  return { lat, lng };
};

const SIMULATED: { kind: RoadIncidentKind; description: string; delayMin: [number, number] }[] = [
  { kind: "accident", description: "Two cars involved, one lane blocked", delayMin: [6, 18] },
  { kind: "roadworks", description: "Resurfacing, one lane closed", delayMin: [2, 8] },
  { kind: "breakdown", description: "Lorry stopped at the roadside", delayMin: [2, 6] },
  { kind: "jam", description: "Slow traffic towards the centre", delayMin: [4, 12] },
  { kind: "flooding", description: "Water on the road after rain", delayMin: [2, 9] },
  { kind: "roadworks", description: "Water main repair", delayMin: [3, 10] },
];
const SIMULATED_REACH_M = 2000;
const M_PER_DEG_LAT = 111_195;
const HOUR_MS = 3_600_000;

/**
 * Stand-in for a traffic service. Everyone looking at the same place in the same hour gets the
 * same list. Positions are near roads, not on them: the map moves them to the closest one.
 */
export function simulatedIncidents(centre: LatLng, nowMs: number): RoadIncident[] {
  const seed = `${centre.lat.toFixed(2)},${centre.lng.toFixed(2)}:${Math.floor(nowMs / HOUR_MS)}`;
  const random = createRandom(hashString(seed));
  const offset = () => (random() * 2 - 1) * SIMULATED_REACH_M;
  const first = Math.floor(random() * SIMULATED.length);
  return Array.from({ length: 4 }, (_, i) => {
    const { kind, description, delayMin } = SIMULATED[(first + i) % SIMULATED.length]!;
    return {
      id: `sim-${hashString(`${seed}:${i}`).toString(36)}`,
      kind,
      description,
      road: null,
      delayMin: Math.round(delayMin[0] + random() * (delayMin[1] - delayMin[0])),
      lat: centre.lat + offset() / M_PER_DEG_LAT,
      lng: centre.lng + offset() / (M_PER_DEG_LAT * Math.cos((centre.lat * Math.PI) / 180)),
      source: "simulated",
    };
  });
}
