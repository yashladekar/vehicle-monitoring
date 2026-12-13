import { z } from "zod";

import { DTC_CATALOG, DTC_CODES, type DtcCode, dtcCodeSchema, type TwinPart } from "./dtc";

const wearValue = z.number().min(0).max(1);
export const wearSchema = z.object({
  brakePads: wearValue,
  tyres: wearValue,
  battery: wearValue,
  coolingValve: wearValue,
});
export type Wear = z.infer<typeof wearSchema>;
export type WearComponent = keyof Wear;

export const WEAR_COMPONENTS: Record<
  WearComponent,
  { label: string; weight: number; part: TwinPart | null }
> = {
  brakePads: { label: "Brake pads", weight: 22, part: "esc_brakes" },
  tyres: { label: "Tyres", weight: 18, part: null },
  battery: { label: "Battery", weight: 24, part: "hv_battery" },
  coolingValve: { label: "Cooling valve", weight: 26, part: "cooling_valve" },
};

export type WearStatus = "good" | "watch" | "replace";
export const wearStatus = (wear: number): WearStatus =>
  wear >= 0.8 ? "replace" : wear >= 0.55 ? "watch" : "good";

export const healthInputSchema = z.object({
  wear: wearSchema,
  dtcs: z.array(dtcCodeSchema).max(DTC_CODES.length),
});
export type HealthInput = z.infer<typeof healthInputSchema>;

const CRASHED_SCORE = 20;

export function healthScore({ wear, dtcs }: HealthInput) {
  let score = 100;
  for (const key of Object.keys(WEAR_COMPONENTS) as WearComponent[])
    score -= WEAR_COMPONENTS[key].weight * wear[key] ** 2;
  for (const code of new Set(dtcs))
    score -= DTC_CATALOG[code].severity === "critical" ? 22 : 14;
  // However good its parts are, a car that has crashed cannot be driven.
  const best = dtcs.includes("B0001") ? CRASHED_SCORE : 100;
  return Math.max(0, Math.min(best, Math.round(score)));
}

/** Efficiency score: overheating and unrepaired faults cost energy. */
export function ecoScore({ wear, dtcs }: HealthInput) {
  const faultCost = monthlyFaultCost(dtcs);
  return Math.max(
    0,
    Math.round(93 - 8 * wear.tyres - 14 * wear.coolingValve ** 2 - faultCost * 0.5),
  );
}

export const monthlyFaultCost = (dtcs: readonly DtcCode[]) =>
  [...new Set(dtcs)].reduce((sum, c) => sum + DTC_CATALOG[c].plain.monthlyCostUsd, 0);

export const healthGrade = (score: number) =>
  score >= 85 ? "Excellent" : score >= 70 ? "Good" : score >= 50 ? "Needs attention" : "Poor";
