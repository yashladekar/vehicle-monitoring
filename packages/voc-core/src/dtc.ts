import { z } from "zod";

import type { EcuId, Powertrain } from "./can";

export const DTC_CODES = [
  "P0118",
  "P0171",
  "P0302",
  "P0A7C",
  "B0001",
  "C0035",
  "C0750",
  "U0100",
] as const;
export const dtcCodeSchema = z.enum(DTC_CODES);
export type DtcCode = z.infer<typeof dtcCodeSchema>;

export const severitySchema = z.enum(["warning", "critical"]);
export type Severity = z.infer<typeof severitySchema>;

/** Clickable sub-meshes of the 3D twin. */
export const TWIN_PARTS = [
  "gateway_ecu",
  "engine_ecm",
  "hv_battery",
  "cooling_valve",
  "esc_brakes",
  "front_left_tyre",
  "airbag_module",
  "front_radar",
] as const;
export const twinPartSchema = z.enum(TWIN_PARTS);
export type TwinPart = z.infer<typeof twinPartSchema>;

export type DtcDefinition = {
  code: DtcCode;
  title: string;
  ecu: EcuId;
  part: TwinPart;
  severity: Severity;
  powertrains: readonly Powertrain[];
  /** Which remediations fix it. */
  remedy: "ota" | "service";
  plain: {
    headline: string;
    meaning: string;
    advice: string;
    /** Simulated estimate of extra running cost while unrepaired, USD per month. */
    monthlyCostUsd: number;
  };
};

export const DTC_CATALOG: Record<DtcCode, DtcDefinition> = {
  P0118: {
    code: "P0118",
    title: "Coolant temperature circuit high, thermal valve wear",
    ecu: "ECM",
    part: "cooling_valve",
    severity: "warning",
    powertrains: ["ICE", "EV"],
    remedy: "service",
    plain: {
      headline: "Your cooling valve is wearing out",
      meaning:
        "The car is running warmer than it should. It is safe to drive today, and fast charging is slowed to protect the battery.",
      advice: "Replace the valve within two weeks.",
      monthlyCostUsd: 24,
    },
  },
  P0171: {
    code: "P0171",
    title: "System too lean, fuel trim drift",
    ecu: "ECM",
    part: "engine_ecm",
    severity: "warning",
    powertrains: ["ICE"],
    remedy: "service",
    plain: {
      headline: "Your engine is using more fuel than it needs",
      meaning: "The air flow sensor is misreading, so the engine adds extra fuel to compensate.",
      advice: "Have the sensor replaced at your next convenient visit.",
      monthlyCostUsd: 31,
    },
  },
  P0302: {
    code: "P0302",
    title: "Cylinder 2 misfire detected",
    ecu: "ECM",
    part: "engine_ecm",
    severity: "critical",
    powertrains: ["ICE"],
    remedy: "service",
    plain: {
      headline: "One cylinder is misfiring",
      meaning:
        "You may feel shaking when accelerating. Driving on for long can damage the catalytic converter.",
      advice: "Drive gently and book a repair this week.",
      monthlyCostUsd: 46,
    },
  },
  P0A7C: {
    code: "P0A7C",
    title: "Drive inverter over temperature, power limited",
    ecu: "ECM",
    part: "engine_ecm",
    severity: "critical",
    powertrains: ["EV"],
    remedy: "service",
    plain: {
      headline: "Your motor electronics are too hot",
      meaning: "The car has cut its own power and speed so that nothing is damaged.",
      advice: "Pull over where it is safe and let it cool before the repair visit.",
      monthlyCostUsd: 0,
    },
  },
  B0001: {
    code: "B0001",
    title: "Collision detected, driver airbag deployed",
    ecu: "ACU",
    part: "airbag_module",
    severity: "critical",
    powertrains: ["ICE", "EV"],
    remedy: "service",
    plain: {
      headline: "Your car was in a collision",
      meaning: "The airbags went off. They work only once, so the car cannot be driven until they are replaced.",
      advice: "Do not drive. Have the car recovered to a garage.",
      monthlyCostUsd: 0,
    },
  },
  C0035: {
    code: "C0035",
    title: "Front-left wheel speed sensor circuit, ABS disabled",
    ecu: "ESC",
    part: "esc_brakes",
    severity: "critical",
    powertrains: ["ICE", "EV"],
    remedy: "service",
    plain: {
      headline: "Anti-lock braking is switched off",
      meaning:
        "Normal braking still works, but the wheels could lock in a hard stop on a wet road.",
      advice: "Leave extra distance and book a repair this week.",
      monthlyCostUsd: 0,
    },
  },
  C0750: {
    code: "C0750",
    title: "Front-left tyre pressure low, rapid loss",
    ecu: "ESC",
    part: "front_left_tyre",
    severity: "critical",
    powertrains: ["ICE", "EV"],
    remedy: "service",
    plain: {
      headline: "Your front left tyre is losing air",
      meaning: "The car holds its speed down, because a flat tyre makes it hard to steer and brake.",
      advice: "Stop at the next safe place and do not drive on this tyre.",
      monthlyCostUsd: 0,
    },
  },
  U0100: {
    code: "U0100",
    title: "Gateway flood, spoofed 0x0C0 traffic blocked",
    ecu: "GW",
    part: "gateway_ecu",
    severity: "critical",
    powertrains: ["ICE", "EV"],
    remedy: "ota",
    plain: {
      headline: "Your car blocked a tampering attempt",
      meaning:
        "Something sent false messages inside the car's network. The security gateway blocked them.",
      advice: "Park when it is safe and install the security update.",
      monthlyCostUsd: 0,
    },
  },
};

/** Faults that make the car limit its own speed until it can stop. */
export const LIMP_DTCS: readonly DtcCode[] = ["P0A7C", "C0750"];
export const LIMP_KPH = 35;

const LETTERS = ["P", "C", "B", "U"] as const;

/** SAE J2012 two-byte encoding, e.g. U0100 becomes C1 00. */
export function encodeDtc(code: string): [number, number] {
  const system = LETTERS.indexOf(code[0] as (typeof LETTERS)[number]);
  if (system < 0 || !/^[PCBU][0-3][0-9A-F]{3}$/.test(code)) throw new Error(`Invalid DTC: ${code}`);
  const high = (system << 6) | (Number(code[1]) << 4) | Number.parseInt(code[2] ?? "0", 16);
  return [high, Number.parseInt(code.slice(3), 16)];
}

export function decodeDtc(high: number, low: number) {
  const letter = LETTERS[high >> 6];
  return `${letter}${(high >> 4) & 3}${(high & 0xf).toString(16)}${low.toString(16).padStart(2, "0")}`.toUpperCase();
}
