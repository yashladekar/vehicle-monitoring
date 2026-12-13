import { z } from "zod";

import { type Powertrain, powertrainSchema } from "./can";
import { createRandom } from "./random";

export const vehicleIdSchema = z.string().regex(/^VOC-\d{4}$/);
export const vinSchema = z.string().regex(/^[A-HJ-NPR-Z0-9]{17}$/);

export const heroVehicleSchema = z.object({
  id: vehicleIdSchema,
  vin: vinSchema,
  model: z.string(),
  modelCode: z.string(),
  powertrain: powertrainSchema,
  firmware: z.string(),
});
export type HeroVehicle = z.infer<typeof heroVehicleSchema>;

const MODELS: { model: string; code: string; powertrain: Powertrain }[] = [
  { model: "Aster E1", code: "E1", powertrain: "EV" },
  { model: "Corvid 20T", code: "C2", powertrain: "ICE" },
  { model: "Aster E3", code: "E3", powertrain: "EV" },
  { model: "Corvid 30", code: "C3", powertrain: "ICE" },
];

const TRANSLITERATION: Record<string, number> = {
  A: 1,
  B: 2,
  C: 3,
  D: 4,
  E: 5,
  F: 6,
  G: 7,
  H: 8,
  J: 1,
  K: 2,
  L: 3,
  M: 4,
  N: 5,
  P: 7,
  R: 9,
  S: 2,
  T: 3,
  U: 4,
  V: 5,
  W: 6,
  X: 7,
  Y: 8,
  Z: 9,
};
const VIN_WEIGHTS = [8, 7, 6, 5, 4, 3, 2, 10, 0, 9, 8, 7, 6, 5, 4, 3, 2];

export function vinCheckDigit(vin: string) {
  let sum = 0;
  for (let i = 0; i < 17; i++) {
    const c = vin[i] ?? "0";
    sum += (TRANSLITERATION[c] ?? Number(c)) * (VIN_WEIGHTS[i] ?? 0);
  }
  const r = sum % 11;
  return r === 10 ? "X" : String(r);
}

function buildVin(modelCode: string, powertrain: Powertrain, serial: number) {
  // Fictional manufacturer code, model descriptor, check digit, model year, plant, serial.
  const raw = `V0C${modelCode}${powertrain === "EV" ? "E" : "G"}5A0TM${String(serial).padStart(6, "0")}`;
  return raw.slice(0, 8) + vinCheckDigit(raw) + raw.slice(9);
}

export const HERO_COUNT = 72;
export const BASE_FIRMWARE = "4.2.1";
export const DRIVER_VEHICLE_ID = "VOC-0001";

function buildHeroFleet(): HeroVehicle[] {
  const random = createRandom(4201);
  return Array.from({ length: HERO_COUNT }, (_, i) => {
    const spec = MODELS[i % MODELS.length] ?? MODELS[0]!;
    const serial = 120_000 + i * 811 + Math.floor(random() * 700);
    return {
      id: i === 0 ? DRIVER_VEHICLE_ID : `VOC-${1000 + ((i * 1237) % 9000)}`,
      vin: buildVin(spec.code, spec.powertrain, serial),
      model: spec.model,
      modelCode: spec.code,
      powertrain: spec.powertrain,
      firmware: BASE_FIRMWARE,
    };
  });
}

/** The full-physics fleet. Derived, not random at runtime, so browser and API always agree. */
export const HERO_FLEET: readonly HeroVehicle[] = buildHeroFleet();
const BY_ID = new Map(HERO_FLEET.map((v) => [v.id, v]));
export const getHeroVehicle = (id: string) => BY_ID.get(id);
