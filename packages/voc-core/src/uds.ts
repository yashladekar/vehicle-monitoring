import { z } from "zod";

import { formatBytes, gearSchema } from "./can";
import { decodeDtc, type DtcCode, encodeDtc } from "./dtc";

export const NRC = {
  SERVICE_NOT_SUPPORTED: 0x11,
  SUBFUNCTION_NOT_SUPPORTED: 0x12,
  INCORRECT_LENGTH: 0x13,
  CONDITIONS_NOT_CORRECT: 0x22,
  SEQUENCE_ERROR: 0x24,
  REQUEST_OUT_OF_RANGE: 0x31,
  SECURITY_ACCESS_DENIED: 0x33,
  INVALID_KEY: 0x35,
  TOO_MANY_ATTEMPTS: 0x36,
  RESPONSE_PENDING: 0x78,
  NOT_IN_ACTIVE_SESSION: 0x7f,
} as const;

const NRC_NAMES: Record<number, string> = {
  0x11: "serviceNotSupported",
  0x12: "subFunctionNotSupported",
  0x13: "incorrectMessageLength",
  0x22: "conditionsNotCorrect",
  0x24: "requestSequenceError",
  0x31: "requestOutOfRange",
  0x33: "securityAccessDenied",
  0x35: "invalidKey",
  0x36: "exceededNumberOfAttempts",
  0x78: "responsePending",
  0x7f: "serviceNotSupportedInActiveSession",
};

/** Data identifiers: ISO 14229 ones at 0xF1xx, manufacturer ones at 0x20xx. */
export const DID = {
  ACTIVE_SESSION: 0xf186,
  SOFTWARE_VERSION: 0xf189,
  VIN: 0xf190,
  STATE_OF_CHARGE: 0x2010,
  BATTERY_TEMP: 0x2011,
  COOLANT_TEMP: 0x2012,
  ODOMETER: 0x2013,
} as const;

const asText = (d: readonly number[]) => String.fromCharCode(...d);
const DID_INFO: Record<number, { name: string; read: (d: readonly number[]) => string }> = {
  [DID.ACTIVE_SESSION]: { name: "Session", read: (d) => (d[0] === 3 ? "extended" : "default") },
  [DID.SOFTWARE_VERSION]: { name: "Software version", read: asText },
  [DID.VIN]: { name: "VIN", read: asText },
  [DID.STATE_OF_CHARGE]: { name: "State of charge", read: (d) => `${(d[0] ?? 0) / 2}%` },
  [DID.BATTERY_TEMP]: { name: "Battery temperature", read: (d) => `${(d[0] ?? 0) - 40} °C` },
  [DID.COOLANT_TEMP]: { name: "Coolant temperature", read: (d) => `${(d[0] ?? 0) - 40} °C` },
  [DID.ODOMETER]: {
    name: "Odometer",
    read: (d) => `${(((d[0] ?? 0) << 16) | ((d[1] ?? 0) << 8) | (d[2] ?? 0)).toLocaleString("en-US")} km`,
  },
};

const SERVICE_NAMES: Record<number, string> = {
  0x10: "DiagnosticSessionControl",
  0x11: "ECUReset",
  0x14: "ClearDiagnosticInformation",
  0x19: "ReadDTCInformation",
  0x22: "ReadDataByIdentifier",
  0x27: "SecurityAccess",
  0x31: "RoutineControl",
  0x34: "RequestDownload",
  0x36: "TransferData",
  0x37: "RequestTransferExit",
  0x3e: "TesterPresent",
};

export const vehicleMotionSchema = z.object({
  gear: gearSchema,
  speedKph: z.number().min(0).max(400),
});
export type VehicleMotion = z.infer<typeof vehicleMotionSchema>;

export type SafeStateResult = { safe: true } | { safe: false; nrc: 0x22; reason: string };

/**
 * Safe-state interlock for reprogramming. Both the API and the simulated ECU call this, so a
 * flash is refused even if the car moves off between the request and the first block.
 */
export function checkFlashSafeState({ gear, speedKph }: VehicleMotion): SafeStateResult {
  const problems: string[] = [];
  if (gear !== "P") problems.push(`gear is ${gear}, not P`);
  if (speedKph > 0) problems.push(`speed is ${Math.max(1, Math.round(speedKph))} km/h`);
  return problems.length === 0
    ? { safe: true }
    : { safe: false, nrc: NRC.CONDITIONS_NOT_CORRECT, reason: problems.join(" and ") };
}

export type UdsMessage = { t: number; dir: "req" | "res"; bytes: number[] };

/** DTC status byte: testFailed + confirmed + warningIndicatorRequested. */
export const DTC_STATUS = 0x89;

export function readDtcExchange(codes: readonly DtcCode[], t: number): UdsMessage[] {
  return [
    { t, dir: "req", bytes: [0x19, 0x02, 0xff] },
    {
      t: t + 8,
      dir: "res",
      bytes: [0x59, 0x02, 0xff, ...codes.flatMap((c) => [...encodeDtc(c), 0x00, DTC_STATUS])],
    },
  ];
}

export function refusedFlashExchange(t: number): UdsMessage[] {
  return [
    { t, dir: "req", bytes: [0x10, 0x02] },
    { t: t + 6, dir: "res", bytes: [0x7f, 0x10, NRC.CONDITIONS_NOT_CORRECT] },
  ];
}

export function acceptedFlashExchange(t: number): UdsMessage[] {
  const pairs: [number[], number[]][] = [
    [
      [0x10, 0x02],
      [0x50, 0x02, 0x00, 0x32, 0x01, 0xf4],
    ],
    [
      [0x27, 0x01],
      [0x67, 0x01, 0x4b, 0x9e, 0x21, 0x7c],
    ],
    [
      [0x27, 0x02, 0xd3, 0x18, 0x66, 0xa0],
      [0x67, 0x02],
    ],
    [
      [0x34, 0x00, 0x44, 0x08, 0x00, 0x00, 0x00, 0x00, 0x04, 0x00, 0x00],
      [0x74, 0x20, 0x04, 0x02],
    ],
    [
      [0x36, 0x01],
      [0x76, 0x01],
    ],
  ];
  return exchange(pairs, t);
}

export function completedFlashExchange(t: number): UdsMessage[] {
  return exchange(
    [
      [[0x37], [0x77]],
      [
        [0x31, 0x01, 0xff, 0x01],
        [0x71, 0x01, 0xff, 0x01, 0x00],
      ],
      [[0x14, 0xff, 0xff, 0xff], [0x54]],
      [
        [0x11, 0x01],
        [0x51, 0x01],
      ],
    ],
    t,
  );
}

const exchange = (pairs: [number[], number[]][], t: number) =>
  pairs.flatMap<UdsMessage>(([req, res], i) => [
    { t: t + i * 20, dir: "req", bytes: req },
    { t: t + i * 20 + 8, dir: "res", bytes: res },
  ]);

const hex = (n: number) => `0x${n.toString(16).toUpperCase().padStart(2, "0")}`;

/** Human-readable decode of a UDS request or response. */
export function describeUds({ bytes }: Pick<UdsMessage, "bytes">): string {
  const [sid = 0, b1 = 0, b2 = 0] = bytes;
  if (sid === 0x7f) {
    const service = SERVICE_NAMES[b1] ?? hex(b1);
    return `Negative response to ${service}: NRC ${hex(b2)} (${NRC_NAMES[b2] ?? "unknown"})`;
  }
  const positive = sid >= 0x40;
  const name = SERVICE_NAMES[positive ? sid - 0x40 : sid] ?? hex(sid);
  if (sid === 0x59) {
    const codes: string[] = [];
    for (let i = 3; i + 3 < bytes.length; i += 4)
      codes.push(decodeDtc(bytes[i] ?? 0, bytes[i + 1] ?? 0));
    return codes.length ? `Stored faults: ${codes.join(", ")}` : "No stored faults";
  }
  if (sid === 0x22 || sid === 0x62) {
    const did = (b1 << 8) | b2;
    const info = DID_INFO[did];
    const label = info?.name ?? `0x${did.toString(16).toUpperCase().padStart(4, "0")}`;
    return positive && info ? `${label}: ${info.read(bytes.slice(3))}` : `${name}: ${label}`;
  }
  if (sid === 0x67)
    return b1 === 0x01
      ? bytes.slice(2).every((b) => b === 0)
        ? `${name}: already unlocked`
        : `${name}: seed issued`
      : `${name}: unlocked`;
  if (sid === 0x10 && b1 === 0x02) return `${name}: request programming session`;
  return positive ? `${name}: positive response` : name;
}

/** A request typed as hex, with or without spaces and 0x prefixes; null when it is not valid. */
export function parseUds(text: string): number[] | null {
  const hexText = text.replace(/0x/gi, "").replace(/[\s,]+/g, "");
  if (!/^([0-9a-f]{2}){1,32}$/i.test(hexText)) return null;
  return hexText.match(/../g)!.map((b) => Number.parseInt(b, 16));
}

export const formatUds = (m: Pick<UdsMessage, "bytes">) => formatBytes(m.bytes);
