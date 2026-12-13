import { cellsToMultiPolygon, getResolution, gridDisk } from "h3-js";
import { z } from "zod";

import type { Powertrain } from "./can";
import { fromLatLng, H3_RES, h3CellSchema, type Point, pointToCell } from "./geo";

export const geofenceKindSchema = z.enum(["speed_limit", "low_emission"]);
export type GeofenceKind = z.infer<typeof geofenceKindSchema>;
export const GEOFENCE_LABEL: Record<GeofenceKind, string> = {
  speed_limit: "Speed limit",
  low_emission: "Low emission",
};

const streetCellSchema = h3CellSchema.refine(
  (c) => getResolution(c) === H3_RES.street,
  "Expected a resolution 9 cell",
);

export const MAX_GEOFENCE_RINGS = 4;
export const geofenceSchema = z
  .object({
    id: z.uuid(),
    name: z.string().trim().min(1).max(40),
    kind: geofenceKindSchema,
    /** Street cell at the middle; the zone is every cell within `rings` steps of it. */
    center: streetCellSchema,
    rings: z.number().int().min(0).max(MAX_GEOFENCE_RINGS),
    limitKph: z.number().int().min(10).max(120).nullable(),
  })
  .refine((g) => (g.kind === "speed_limit") === (g.limitKph !== null), {
    message: "Only speed zones have a limit, and they need one",
    path: ["limitKph"],
  });
export type Geofence = z.infer<typeof geofenceSchema>;

export const geofenceCells = (g: Pick<Geofence, "center" | "rings">) => gridDisk(g.center, g.rings);

/** Outer boundary in local metres, for drawing. */
export const geofenceOutline = (g: Pick<Geofence, "center" | "rings">): Point[] =>
  cellsToMultiPolygon(geofenceCells(g))[0]![0]!.map(([lat, lng]) => fromLatLng(lat!, lng!));

/** Zones every session starts with. They are part of the simulated city, so they are not stored. */
export const cityGeofences = (
  centre = { name: "Old town", at: { x: 0, y: 0 } },
  school = { name: "West school zone", at: { x: -3072, y: 0 } },
): readonly Geofence[] => [
  {
    id: "00000000-0000-4000-8000-000000000001",
    name: centre.name,
    kind: "low_emission",
    center: pointToCell(centre.at, H3_RES.street),
    rings: 1,
    limitKph: null,
  },
  {
    id: "00000000-0000-4000-8000-000000000002",
    name: school.name,
    kind: "speed_limit",
    center: pointToCell(school.at, H3_RES.street),
    rings: 1,
    limitKph: 30,
  },
];
export const CITY_GEOFENCES = cityGeofences();

/** Over the limit by more than this counts as a violation, which allows for sensor error. */
export const SPEED_TOLERANCE_KPH = 5;

export function geofenceViolation(
  zone: Pick<Geofence, "kind" | "limitKph">,
  { powertrain, speedKph }: { powertrain: Powertrain; speedKph: number },
): string | null {
  if (zone.kind === "low_emission")
    return powertrain === "ICE" ? "Combustion vehicle in a low emission zone" : null;
  if (zone.limitKph === null || speedKph <= zone.limitKph + SPEED_TOLERANCE_KPH) return null;
  return `${Math.round(speedKph)} km/h in a ${zone.limitKph} km/h zone`;
}
