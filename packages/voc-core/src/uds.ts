import { z } from "zod";

import { formatBytes, gearSchema } from "./can";
import { decodeDtc, type DtcCode, encodeDtc } from "./dtc";

export const NRC = {
  CONDITIONS_NOT_CORRECT: 0x22,
  SECURITY_ACCESS_DENIED: 0x33,
  RESPONSE_PENDING: 0x78,
} as const;

const NRC_NAMES: Record<number, string> = {
  0x22: "conditionsNotCorrect",
  0x33: "securityAccessDenied",
  0x78: "responsePending",
};

const SERVICE_NAMES: Record<number, string> = {
  0x10: "DiagnosticSessionControl",
  0x11: "ECUReset",
  0x14: "ClearDiagnosticInformation",
  0x19: "ReadDTCInformation",
  0x27: "SecurityAccess",
  0x31: "RoutineControl",
  0x34: "RequestDownload",
  0x36: "TransferData",
  0x37: "RequestTransferExit",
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
const DTC_STATUS = 0x89;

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
  if (sid === 0x10 && b1 === 0x02) return `${name}: request programming session`;
  return positive ? `${name}: positive response` : name;
}

export const formatUds = (m: Pick<UdsMessage, "bytes">) => formatBytes(m.bytes);
