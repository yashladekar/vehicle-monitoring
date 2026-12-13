import {
  cellToBoundary,
  cellToChildren,
  cellToLatLng,
  cellToParent,
  getResolution,
  greatCircleDistance,
  gridDisk,
  isValidCell,
  latLngToCell,
  UNITS,
} from "h3-js";
import { z } from "zod";

import { createRandom, hashString } from "./random";

export const H3_RES = { metro: 4, district: 7, street: 9 } as const;
export const h3ResolutionSchema = z.union([z.literal(4), z.literal(7), z.literal(9)]);
export type H3Resolution = z.infer<typeof h3ResolutionSchema>;

export const h3CellSchema = z.string().refine(isValidCell, "Invalid H3 cell");
export const districtCellSchema = h3CellSchema.refine(
  (c) => getResolution(c) === H3_RES.district,
  "Expected a resolution 7 cell",
);

/** Simulated nodes represented by the background model, on top of the hero fleet. */
export const FLEET_TOTAL = 2_431_860;

/** The simulated city sits at the centre of one metro cell. Its streets are synthetic. */
export const HOME_METRO = latLngToCell(48.14, 11.58, H3_RES.metro);
const [ORIGIN_LAT, ORIGIN_LNG] = cellToLatLng(HOME_METRO) as [number, number];
const M_PER_DEG_LAT = 111_195;
const M_PER_DEG_LNG = M_PER_DEG_LAT * Math.cos((ORIGIN_LAT * Math.PI) / 180);

export type Point = { x: number; y: number };

/** Local metres (x east, y north) to latitude and longitude. */
export const toLatLng = ({ x, y }: Point): [number, number] => [
  ORIGIN_LAT + y / M_PER_DEG_LAT,
  ORIGIN_LNG + x / M_PER_DEG_LNG,
];
export const fromLatLng = (lat: number, lng: number): Point => ({
  x: (lng - ORIGIN_LNG) * M_PER_DEG_LNG,
  y: (lat - ORIGIN_LAT) * M_PER_DEG_LAT,
});
export const pointToCell = (p: Point, res: H3Resolution) => {
  const [lat, lng] = toLatLng(p);
  return latLngToCell(lat, lng, res);
};
export const cellCenter = (cell: string) => {
  const [lat, lng] = cellToLatLng(cell);
  return fromLatLng(lat, lng);
};
export const cellPolygon = (cell: string): Point[] =>
  cellToBoundary(cell).map(([lat, lng]) => fromLatLng(lat, lng));
export const parentCell = (cell: string, res: H3Resolution) => cellToParent(cell, res);
export const shortCell = (cell: string) => cell.replace(/f+$/, "").slice(-6);

export const h3ClusterSchema = z.object({
  cell: h3CellSchema,
  resolution: h3ResolutionSchema,
  vehicles: z.number().int().nonnegative(),
  /** Statistical share of electric vehicles, 0 to 1. */
  evShare: z.number().min(0).max(1),
});
export type H3Cluster = z.infer<typeof h3ClusterSchema>;

/** Splits an integer total by weight without losing units, so zoom levels always add up. */
export function apportion(total: number, weights: readonly number[]) {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (sum <= 0) return weights.map(() => 0);
  const exact = weights.map((w) => (total * w) / sum);
  const out = exact.map(Math.floor);
  let rest = total - out.reduce((a, b) => a + b, 0);
  const order = exact.map((v, i) => [v - Math.floor(v), i] as const).sort((a, b) => b[0] - a[0]);
  for (const [, i] of order) {
    if (rest-- <= 0) break;
    out[i] = (out[i] ?? 0) + 1;
  }
  return out;
}

const cellRandom = (cell: string) => createRandom(hashString(cell))();

function toClusters(cells: string[], counts: number[], resolution: H3Resolution): H3Cluster[] {
  return cells.map((cell, i) => ({
    cell,
    resolution,
    vehicles: counts[i] ?? 0,
    evShare: 0.22 + cellRandom(`${cell}ev`) * 0.3,
  }));
}

let metros: H3Cluster[] | undefined;
export function metroClusters() {
  if (metros) return metros;
  const cells = gridDisk(HOME_METRO, 2);
  const weights = cells.map((c) => (c === HOME_METRO ? 5 : 0.5 + cellRandom(c) * 1.6));
  metros = toClusters(cells, apportion(FLEET_TOTAL, weights), H3_RES.metro);
  return metros;
}

const childCache = new Map<string, H3Cluster[]>();

/** Children of a metro (districts) or of a district (street cells). Counts sum to the parent. */
export function childClusters(parent: string): H3Cluster[] {
  const cached = childCache.get(parent);
  if (cached) return cached;
  const parentRes = getResolution(parent);
  let result: H3Cluster[];
  if (parentRes === H3_RES.metro) {
    const total = metroClusters().find((c) => c.cell === parent)?.vehicles ?? 0;
    const cells = cellToChildren(parent, H3_RES.district);
    const core = cellToLatLng(parent);
    const weights = cells.map((c) => {
      const km = greatCircleDistance(core, cellToLatLng(c), UNITS.km);
      return Math.exp(-((km / 5.5) ** 1.4)) * (0.6 + cellRandom(c) * 0.8) + 0.012;
    });
    result = toClusters(cells, apportion(total, weights), H3_RES.district);
  } else if (parentRes === H3_RES.district) {
    const metro = cellToParent(parent, H3_RES.metro);
    const total = childClusters(metro).find((c) => c.cell === parent)?.vehicles ?? 0;
    const cells = cellToChildren(parent, H3_RES.street);
    result = toClusters(
      cells,
      apportion(
        total,
        cells.map((c) => 0.35 + cellRandom(c) * 1.3),
      ),
      H3_RES.street,
    );
  } else {
    throw new Error(`No child clusters below resolution ${parentRes}`);
  }
  childCache.set(parent, result);
  return result;
}

/** Represented vehicles in one district; zero outside the simulated metros. */
export function districtFleet(cell: string) {
  const metro = cellToParent(cell, H3_RES.metro);
  if (!metroClusters().some((c) => c.cell === metro)) return 0;
  return childClusters(metro).find((c) => c.cell === cell)?.vehicles ?? 0;
}
