import { z } from "zod";

/** The eight ECUs simulated on every vehicle bus. */
export const ECU_IDS = ["GW", "ECM", "TCM", "ESC", "EPS", "BCM", "ACU", "CLU"] as const;
export const ecuIdSchema = z.enum(ECU_IDS);
export type EcuId = z.infer<typeof ecuIdSchema>;

export const ECU_NAMES: Record<EcuId, string> = {
  GW: "Central gateway",
  ECM: "Engine / inverter",
  TCM: "Transmission",
  ESC: "ABS / stability",
  EPS: "Steering",
  BCM: "Body control",
  ACU: "Airbag",
  CLU: "Instrument cluster",
};

export const powertrainSchema = z.enum(["ICE", "EV"]);
export type Powertrain = z.infer<typeof powertrainSchema>;

export const canFrameSchema = z.object({
  /** Milliseconds since the simulation started. */
  t: z.number().nonnegative(),
  id: z.number().int().min(0).max(0x7ff),
  data: z.array(z.number().int().min(0).max(255)).max(8),
  /** Set by the gateway when the frame fails authentication. */
  spoofed: z.boolean(),
});
export type CanFrame = z.infer<typeof canFrameSchema>;

export type CanMessage = {
  id: number;
  name: string;
  ecu: EcuId;
  cycleMs: number;
  dlc: number;
};

export const CAN_ID = {
  ACU_CRASH: 0x050,
  ECM_ENGINE: 0x0c0,
  ECM_TORQUE: 0x0c8,
  EPS_STEERING: 0x0d0,
  ESC_WHEEL_SPEEDS: 0x1a0,
  ESC_YAW: 0x1b0,
  ESC_BRAKE: 0x1c0,
  TCM_GEAR: 0x2c0,
  BMS_STATUS: 0x350,
  BCM_BODY: 0x3b0,
  CLU_DISPLAY: 0x4a0,
  ECM_THERMAL: 0x4e0,
  GW_NETWORK: 0x5f0,
} as const;

export const CAN_MESSAGES: readonly CanMessage[] = [
  { id: CAN_ID.ACU_CRASH, name: "ACU_Crash", ecu: "ACU", cycleMs: 20, dlc: 8 },
  { id: CAN_ID.ECM_ENGINE, name: "ECM_Engine", ecu: "ECM", cycleMs: 10, dlc: 8 },
  { id: CAN_ID.ECM_TORQUE, name: "ECM_Torque", ecu: "ECM", cycleMs: 10, dlc: 8 },
  { id: CAN_ID.EPS_STEERING, name: "EPS_Steering", ecu: "EPS", cycleMs: 10, dlc: 8 },
  { id: CAN_ID.ESC_WHEEL_SPEEDS, name: "ESC_WheelSpeeds", ecu: "ESC", cycleMs: 20, dlc: 8 },
  { id: CAN_ID.ESC_YAW, name: "ESC_YawRate", ecu: "ESC", cycleMs: 20, dlc: 8 },
  { id: CAN_ID.ESC_BRAKE, name: "ESC_Brake", ecu: "ESC", cycleMs: 20, dlc: 8 },
  { id: CAN_ID.TCM_GEAR, name: "TCM_Gear", ecu: "TCM", cycleMs: 50, dlc: 8 },
  { id: CAN_ID.BMS_STATUS, name: "ECM_Battery", ecu: "ECM", cycleMs: 100, dlc: 8 },
  { id: CAN_ID.BCM_BODY, name: "BCM_Body", ecu: "BCM", cycleMs: 100, dlc: 8 },
  { id: CAN_ID.CLU_DISPLAY, name: "CLU_Display", ecu: "CLU", cycleMs: 100, dlc: 8 },
  { id: CAN_ID.ECM_THERMAL, name: "ECM_Thermal", ecu: "ECM", cycleMs: 100, dlc: 8 },
  { id: CAN_ID.GW_NETWORK, name: "GW_NetworkMgmt", ecu: "GW", cycleMs: 200, dlc: 8 },
];

const MESSAGE_BY_ID = new Map(CAN_MESSAGES.map((m) => [m.id, m]));
export const getCanMessage = (id: number) => MESSAGE_BY_ID.get(id);

export const CAN_BITRATE = 500_000;
/** Standard 11-bit frame: 47 bits of overhead + payload, plus ~15% average bit stuffing. */
export const frameBits = (dlc: number) => Math.round((47 + dlc * 8) * 1.15);

export const NOMINAL_FRAMES_PER_SEC = CAN_MESSAGES.reduce((sum, m) => sum + 1000 / m.cycleMs, 0);
const NOMINAL_BITS_PER_SEC = CAN_MESSAGES.reduce(
  (sum, m) => sum + (1000 / m.cycleMs) * frameBits(m.dlc),
  0,
);

/** Bus statistics when `floodFramesPerSec` extra 8-byte frames share the bus. */
export function busStats(floodFramesPerSec = 0) {
  const bits = NOMINAL_BITS_PER_SEC + floodFramesPerSec * frameBits(8);
  return {
    framesPerSec: Math.round(NOMINAL_FRAMES_PER_SEC + floodFramesPerSec),
    loadPct: Math.min(99, (bits / CAN_BITRATE) * 100),
  };
}

/** Bus load above this is treated as a flood by the gateway firewall. */
export const GATEWAY_FLOOD_LOAD_PCT = 80;

export const formatCanId = (id: number) => `0x${id.toString(16).toUpperCase().padStart(3, "0")}`;
export const formatBytes = (data: readonly number[]) =>
  data.map((b) => b.toString(16).toUpperCase().padStart(2, "0")).join(" ");

/** XOR checksum over the first seven bytes, salted with the arbitration id. */
export function frameChecksum(id: number, data: readonly number[]) {
  let c = (id & 0xff) ^ (id >> 8);
  for (let i = 0; i < 7; i++) c ^= data[i] ?? 0;
  return c & 0xff;
}

/** Physical values the ECUs put on the bus. */
export type BusSignals = {
  powertrain: Powertrain;
  rpm: number;
  loadPct: number;
  torqueNm: number;
  steeringDeg: number;
  /** FL, FR, RL, RR in km/h; null encodes as 0xFFFF (invalid). */
  wheelKph: readonly (number | null)[];
  gear: Gear;
  ratio: number;
  brakePct: number;
  /** Hydraulic pressure at the master cylinder. */
  brakeBar: number;
  acceleratorPct: number;
  /** Acceleration in g: forwards and to the left are positive. */
  longitudinalG: number;
  lateralG: number;
  batteryTempC: number;
  socPct: number;
  coolantTempC: number;
  valvePositionPct: number;
  absEnabled: boolean;
};

export const GEARS = ["P", "R", "N", "D"] as const;
export const gearSchema = z.enum(GEARS);
export type Gear = z.infer<typeof gearSchema>;

const u16 = (v: number) => {
  const n = Math.max(0, Math.min(0xffff, Math.round(v)));
  return [n >> 8, n & 0xff] as const;
};
const i16 = (v: number) => u16(v < 0 ? v + 0x10000 : v);
const u8 = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
const readU16 = (d: readonly number[], i: number) => ((d[i] ?? 0) << 8) | (d[i + 1] ?? 0);
const readI16 = (d: readonly number[], i: number) => {
  const v = readU16(d, i);
  return v & 0x8000 ? v - 0x10000 : v;
};

export function encodeFrame(id: number, s: BusSignals, t: number, counter: number): CanFrame {
  let body: number[];
  switch (id) {
    case CAN_ID.ECM_ENGINE:
      body = [...u16(s.rpm * 2), u8(s.loadPct * 2.55), u8(s.acceleratorPct * 2.55), 0, 0];
      break;
    case CAN_ID.ECM_TORQUE:
      body = [...i16(s.torqueNm * 10), 0, 0, 0, 0];
      break;
    case CAN_ID.EPS_STEERING:
      body = [...i16(s.steeringDeg * 10), 0, 0, 0, 0];
      break;
    case CAN_ID.ESC_WHEEL_SPEEDS:
      // Four 16-bit wheel speeds fill the frame, so this message carries no counter.
      return {
        t,
        id,
        spoofed: false,
        data: s.wheelKph.flatMap((w) => [...(w === null ? u16(0xffff) : u16(w * 100))]),
      };
    case CAN_ID.ESC_YAW:
      body = [...i16(s.longitudinalG * 1000), ...i16(s.lateralG * 1000), 0, 0];
      break;
    case CAN_ID.ESC_BRAKE:
      body = [u8(s.brakePct), s.absEnabled ? 1 : 0, ...u16(s.brakeBar * 10), 0, 0];
      break;
    case CAN_ID.TCM_GEAR:
      body = [GEARS.indexOf(s.gear), s.ratio, 0, 0, 0, 0];
      break;
    case CAN_ID.BMS_STATUS:
      body = [u8(s.batteryTempC + 40), u8(s.socPct * 2), 0, 0, 0, 0];
      break;
    case CAN_ID.ECM_THERMAL:
      body = [u8(s.coolantTempC + 40), u8(s.valvePositionPct), 0, 0, 0, 0];
      break;
    default:
      body = [0, 0, 0, 0, 0, 0];
  }
  const data = [...body, counter & 0x0f];
  data.push(frameChecksum(id, data));
  return { t, id, data, spoofed: false };
}

/** A forged ECM_Engine frame: implausible RPM, frozen counter, wrong checksum. */
export function spoofEngineFrame(t: number, jitter: number): CanFrame {
  const data = [...u16((7600 + jitter * 1400) * 2), 0xff, 0xde, 0xad, 0x00, 0x00];
  data.push(frameChecksum(CAN_ID.ECM_ENGINE, data) ^ 0xff);
  return { t, id: CAN_ID.ECM_ENGINE, data, spoofed: true };
}

/** What the gateway firewall checks before routing a frame between domains. */
export function isFrameAuthentic(frame: Pick<CanFrame, "id" | "data">) {
  if (!MESSAGE_BY_ID.has(frame.id) || frame.data.length !== 8) return false;
  if (frame.id === CAN_ID.ESC_WHEEL_SPEEDS) return true;
  return frame.data[7] === frameChecksum(frame.id, frame.data);
}

export type DecodedFrame = Partial<{
  rpm: number;
  loadPct: number;
  torqueNm: number;
  steeringDeg: number;
  wheelKph: (number | null)[];
  gear: Gear;
  ratio: number;
  brakePct: number;
  brakeBar: number;
  acceleratorPct: number;
  longitudinalG: number;
  lateralG: number;
  absEnabled: boolean;
  batteryTempC: number;
  socPct: number;
  coolantTempC: number;
  valvePositionPct: number;
}>;

export function decodeFrame({ id, data: d }: Pick<CanFrame, "id" | "data">): DecodedFrame {
  switch (id) {
    case CAN_ID.ECM_ENGINE:
      return {
        rpm: readU16(d, 0) / 2,
        loadPct: (d[2] ?? 0) / 2.55,
        acceleratorPct: (d[3] ?? 0) / 2.55,
      };
    case CAN_ID.ECM_TORQUE:
      return { torqueNm: readI16(d, 0) / 10 };
    case CAN_ID.EPS_STEERING:
      return { steeringDeg: readI16(d, 0) / 10 };
    case CAN_ID.ESC_WHEEL_SPEEDS:
      return {
        wheelKph: [0, 2, 4, 6].map((i) => {
          const raw = readU16(d, i);
          return raw === 0xffff ? null : raw / 100;
        }),
      };
    case CAN_ID.ESC_YAW:
      return { longitudinalG: readI16(d, 0) / 1000, lateralG: readI16(d, 2) / 1000 };
    case CAN_ID.ESC_BRAKE:
      return { brakePct: d[0] ?? 0, absEnabled: d[1] === 1, brakeBar: readU16(d, 2) / 10 };
    case CAN_ID.TCM_GEAR:
      return { gear: GEARS[d[0] ?? 0] ?? "N", ratio: d[1] ?? 0 };
    case CAN_ID.BMS_STATUS:
      return { batteryTempC: (d[0] ?? 0) - 40, socPct: (d[1] ?? 0) / 2 };
    case CAN_ID.ECM_THERMAL:
      return { coolantTempC: (d[0] ?? 0) - 40, valvePositionPct: d[1] ?? 0 };
    default:
      return {};
  }
}

export function describeFrame(frame: CanFrame) {
  if (frame.spoofed) {
    if (!MESSAGE_BY_ID.has(frame.id)) return "Injected: ID is not in the network database";
    return isFrameAuthentic(frame)
      ? "Injected: valid checksum, stale counter"
      : "Rejected: bad checksum, frozen counter";
  }
  const v = decodeFrame(frame);
  if (v.rpm !== undefined) return `${Math.round(v.rpm)} rpm, load ${Math.round(v.loadPct ?? 0)}%`;
  if (v.torqueNm !== undefined) return `${Math.round(v.torqueNm)} Nm`;
  if (v.steeringDeg !== undefined) return `${v.steeringDeg.toFixed(1)}°`;
  if (v.longitudinalG !== undefined)
    return `${v.longitudinalG.toFixed(2)} g forward, ${(v.lateralG ?? 0).toFixed(2)} g left`;
  if (v.wheelKph) return v.wheelKph.map((w) => (w === null ? "INVALID" : w.toFixed(0))).join(" / ");
  if (v.gear !== undefined) return `Gear ${v.gear}`;
  if (v.brakePct !== undefined)
    return `Brake ${v.brakePct}%, ${(v.brakeBar ?? 0).toFixed(1)} bar, ABS ${v.absEnabled ? "ready" : "disabled"}`;
  if (v.batteryTempC !== undefined) return `${v.batteryTempC} °C, ${v.socPct}% charge`;
  if (v.coolantTempC !== undefined)
    return `Coolant ${v.coolantTempC} °C, valve ${v.valvePositionPct}%`;
  return "Keep-alive";
}
