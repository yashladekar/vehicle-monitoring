import { DTC_CATALOG, type DtcCode } from "./dtc";
import { getHeroVehicle } from "./fleet";
import { type Point, toLatLng } from "./geo";

type PartFamily = { base: string; name: string; priceUsd: number; laborMinutes: number };

export const PART_FOR_DTC: Partial<Record<DtcCode, PartFamily>> = {
  P0118: { base: "17-114", name: "Coolant control valve", priceUsd: 164, laborMinutes: 55 },
  P0171: { base: "13-621", name: "Mass air flow sensor", priceUsd: 128, laborMinutes: 30 },
  P0302: { base: "12-137", name: "Ignition coil, cylinder 2", priceUsd: 74, laborMinutes: 35 },
  C0035: { base: "34-526", name: "Wheel speed sensor, front left", priceUsd: 58, laborMinutes: 40 },
  P0A7C: { base: "12-905", name: "Inverter coolant pump", priceUsd: 238, laborMinutes: 75 },
  B0001: { base: "65-770", name: "Airbag and sensor set", priceUsd: 1180, laborMinutes: 210 },
  C0750: { base: "36-122", name: "Tyre, front left", priceUsd: 142, laborMinutes: 25 },
};

export type ResolvedPart = PartFamily & { sku: string };

/** Serial number at which the supplier revision changed on the assembly line. */
const REVISION_BREAK = 150_000;

/**
 * VIN-exact part: the model code and the build serial both pick the SKU, the way an OEM parts
 * catalogue does. Returns undefined for faults that are fixed over the air.
 */
export function resolvePart(vehicleId: string, dtc: DtcCode): ResolvedPart | undefined {
  const vehicle = getHeroVehicle(vehicleId);
  const family = PART_FOR_DTC[dtc];
  if (!vehicle || !family) return undefined;
  if (!DTC_CATALOG[dtc].powertrains.includes(vehicle.powertrain)) return undefined;
  const revision = Number(vehicle.vin.slice(-6)) < REVISION_BREAK ? "B" : "C";
  return { ...family, sku: `${family.base}-${vehicle.modelCode}-${revision}` };
}

export type Garage = {
  id: string;
  name: string;
  position: Point;
  rating: number;
  laborRateUsd: number;
  /** Units in stock by part family. */
  stock: Record<string, number>;
};

export const GARAGES: readonly Garage[] = [
  {
    id: "g-nordring",
    name: "Nordring Certified Service",
    position: { x: -900, y: 2700 },
    rating: 4.8,
    laborRateUsd: 118,
    stock: { "17-114": 1, "13-621": 0, "12-137": 4, "34-526": 2, "12-905": 2, "65-770": 1, "36-122": 8 },
  },
  {
    id: "g-riverside",
    name: "Riverside Auto Works",
    position: { x: 3900, y: -900 },
    rating: 4.6,
    laborRateUsd: 104,
    stock: { "17-114": 0, "13-621": 5, "12-137": 2, "34-526": 0, "12-905": 0, "65-770": 0, "36-122": 6 },
  },
  {
    id: "g-westpark",
    name: "Westpark EV & Hybrid",
    position: { x: -3800, y: -400 },
    rating: 4.9,
    laborRateUsd: 126,
    stock: { "17-114": 0, "13-621": 1, "12-137": 0, "34-526": 3, "12-905": 3, "65-770": 2, "36-122": 4 },
  },
  {
    id: "g-sudtor",
    name: "Südtor Garage",
    position: { x: 600, y: -3600 },
    rating: 4.4,
    laborRateUsd: 92,
    stock: { "17-114": 0, "13-621": 2, "12-137": 6, "34-526": 4, "12-905": 0, "65-770": 1, "36-122": 12 },
  },
];
export const getGarage = (id: string) => GARAGES.find((g) => g.id === id);
export const garageLatLng = (g: Garage) => toLatLng(g.position);

export const quoteUsd = (part: PartFamily, garage: Garage) =>
  Math.round(part.priceUsd + (garage.laborRateUsd * part.laborMinutes) / 60);

const SLOT_HOURS_UTC = [8, 10, 13, 15];

/** Bookable slots: four a day on the next three weekdays. */
export function upcomingSlots(now: Date): string[] {
  const slots: string[] = [];
  const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  for (let found = 0; found < 3; ) {
    day.setUTCDate(day.getUTCDate() + 1);
    if (day.getUTCDay() === 0 || day.getUTCDay() === 6) continue;
    found++;
    for (const h of SLOT_HOURS_UTC)
      slots.push(new Date(day.getTime() + h * 3_600_000).toISOString());
  }
  return slots;
}
