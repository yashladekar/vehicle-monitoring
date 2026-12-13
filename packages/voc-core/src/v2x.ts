import { z } from "zod";

import { vehicleIdSchema } from "./fleet";
import { h3CellSchema } from "./geo";

/** Direct radio range between vehicles, in metres. */
export const V2V_RANGE_M = 800;

export const hazardKindSchema = z.enum(["pothole", "black_ice", "debris", "waterlogging"]);
export type HazardKind = z.infer<typeof hazardKindSchema>;
export const HAZARD_LABEL: Record<HazardKind, string> = {
  pothole: "Pothole",
  black_ice: "Black ice",
  debris: "Debris on road",
  waterlogging: "Waterlogged road",
};
/** How far the danger reaches from the reported point: the area in a DENM hazard message. */
export const HAZARD_RADIUS_M: Record<HazardKind, number> = {
  pothole: 12,
  black_ice: 45,
  debris: 18,
  waterlogging: 40,
};

/** V2N cloud hazard memory entry, tagged to a street-level cell. */
export const hazardSchema = z.object({
  id: z.uuid(),
  kind: hazardKindSchema,
  cell: h3CellSchema,
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  reportedBy: vehicleIdSchema,
});
export type Hazard = z.infer<typeof hazardSchema>;

export const v2xMessageSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("v2v.emergency_brake"),
    from: vehicleIdSchema,
    decelMps2: z.number(),
  }),
  z.object({
    type: z.literal("v2v.quarantine"),
    from: vehicleIdSchema,
    subject: vehicleIdSchema,
  }),
  z.object({ type: z.literal("v2v.trust_restored"), subject: vehicleIdSchema }),
  z.object({ type: z.literal("v2n.hazard"), hazard: hazardSchema }),
  z.object({
    type: z.literal("v2i.signal_advice"),
    to: vehicleIdSchema,
    advisedKph: z.number(),
    secondsToGreen: z.number(),
  }),
  z.object({
    type: z.literal("v2g.charge_limit"),
    vehicle: vehicleIdSchema,
    limitKw: z.number(),
    batteryTempC: z.number(),
  }),
]);
export type V2xMessage = z.infer<typeof v2xMessageSchema>;

export const MAX_CHARGE_KW = 150;

/** ISO 15118 charge-loop limit: full power to 42 °C, tapering to 20% at 58 °C and above. */
export function thermalChargeLimitKw(batteryTempC: number) {
  const t = Math.max(0, Math.min(1, (batteryTempC - 42) / 16));
  return MAX_CHARGE_KW * (1 - 0.8 * t);
}
