import { type HeroVehicle } from "./fleet";
import { WEAR_COMPONENTS, type Wear, type WearComponent } from "./health";
import { createRandom, hashString } from "./random";

/** Wear at which a component should be replaced; matches `wearStatus`. */
export const REPLACE_AT_WEAR = 0.8;
/** Typical distance for a new component to wear out completely. */
const NOMINAL_LIFE_KM: Record<WearComponent, number> = {
  brakePads: 70_000,
  tyres: 48_000,
  battery: 420_000,
  coolingValve: 180_000,
};
/** How many kilometres of evidence the nominal rate is worth against this car's own history. */
const PRIOR_KM = 20_000;
export const KM_PER_DAY = 48;

export type Forecast = {
  component: WearComponent;
  label: string;
  wear: number;
  /** Expected distance to the replacement threshold, with a low and high estimate. */
  km: number;
  lowKm: number;
  highKm: number;
  days: number;
};

/**
 * Distance left per component. The wear rate blends the typical rate with the car's own average,
 * so a low-mileage car leans on the typical one and gets a wider range.
 */
export function forecastWear(wear: Wear, odometerKm: number): Forecast[] {
  const spread = 0.15 + 0.35 * (PRIOR_KM / (PRIOR_KM + odometerKm));
  return (Object.keys(WEAR_COMPONENTS) as WearComponent[])
    .map((component) => {
      const rate = (wear[component] + PRIOR_KM / NOMINAL_LIFE_KM[component]) / (odometerKm + PRIOR_KM);
      const km = Math.max(0, (REPLACE_AT_WEAR - wear[component]) / rate);
      return {
        component,
        label: WEAR_COMPONENTS[component].label,
        wear: wear[component],
        km: Math.round(km),
        lowKm: Math.round(km * (1 - spread)),
        highKm: Math.round(km * (1 + spread)),
        days: Math.round(km / KM_PER_DAY),
      };
    })
    .sort((a, b) => a.km - b.km);
}

export const PACK_KWH = 75;
/** Cell groups in series: about 400 V. */
export const PACK_GROUPS = 96;
const KWH_PER_KM = 0.17;
/** Spread between strongest and weakest group above which the pack needs balancing. */
export const IMBALANCE_LIMIT_MV = 50;

export type BatteryReport = {
  healthPct: number;
  rangeKm: number;
  packVolts: number;
  groupVolts: number[];
  spreadMv: number;
  /** 1-based group number with the lowest voltage. */
  weakestGroup: number;
};

/** Simulated pack report. Each VIN has its own weak group, which sags further as the pack ages. */
export function batteryReport(
  vehicle: Pick<HeroVehicle, "vin">,
  { socPct, wear }: { socPct: number; wear: number },
): BatteryReport {
  const random = createRandom(hashString(vehicle.vin));
  const open = 3.3 + 0.85 * (socPct / 100);
  const weak = Math.floor(random() * PACK_GROUPS);
  const groupVolts = Array.from({ length: PACK_GROUPS }, (_, i) => {
    const scatter = (random() - 0.5) * 0.012;
    return open + scatter - (i === weak ? 0.008 + wear * 0.18 : 0);
  });
  const low = Math.min(...groupVolts);
  // Full wear corresponds to 70% of original capacity, the usual end of automotive life.
  const healthPct = 100 - wear * 30;
  return {
    healthPct,
    rangeKm: (PACK_KWH * (healthPct / 100) * (socPct / 100)) / KWH_PER_KM,
    packVolts: groupVolts.reduce((a, b) => a + b, 0),
    groupVolts,
    spreadMv: Math.round((Math.max(...groupVolts) - low) * 1000),
    weakestGroup: groupVolts.indexOf(low) + 1,
  };
}
