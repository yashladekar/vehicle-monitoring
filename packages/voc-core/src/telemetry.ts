import { ECU_IDS, GEARS, type Gear } from "./can";
import type { Wear } from "./health";

export const HEARTBEAT_INTERVAL_MS = 5000;
export const STREAM_INTERVAL_MS = 200;

export type TelemetryTier = "heartbeat" | "streaming";

export type HeartbeatInput = {
  vin: string;
  sequence: number;
  epochMs: number;
  lat: number;
  lng: number;
  speedKph: number;
  headingDeg: number;
  gear: Gear;
  socPct: number;
  busLoadPct: number;
  coolantTempC: number;
  batteryTempC: number;
  odometerKm: number;
  firmware: string;
  /** Bit per ECU in ECU_IDS order; set means healthy. */
  ecuHealthyMask: number;
  dtcCount: number;
  wear: Wear;
  cell: string;
};

/**
 * Packs the healthy-state heartbeat. It is a real binary layout rather than a claimed size:
 * 4 header + 17 VIN + 8 time + 4 sequence + 8 position + 8 dynamics + 8 H3 cell + 8 ECU
 * + 12 thermal and odometer + 4 wear + 3 firmware + 4 CRC, padded to a 96-byte record.
 */
export const HEARTBEAT_BYTES = 96;

export function encodeHeartbeat(h: HeartbeatInput): Uint8Array {
  const out = new Uint8Array(HEARTBEAT_BYTES);
  const v = new DataView(out.buffer);
  let o = 0;
  v.setUint32(o, 0x564f4301);
  o += 4;
  for (let i = 0; i < 17; i++) v.setUint8(o + i, h.vin.charCodeAt(i));
  o += 17;
  v.setBigUint64(o, BigInt(Math.round(h.epochMs)));
  o += 8;
  v.setUint32(o, h.sequence);
  o += 4;
  v.setInt32(o, Math.round(h.lat * 1e7));
  v.setInt32(o + 4, Math.round(h.lng * 1e7));
  o += 8;
  v.setUint16(o, Math.round(h.speedKph * 100));
  v.setUint16(o + 2, Math.round(h.headingDeg * 100));
  v.setUint8(o + 4, GEARS.indexOf(h.gear));
  v.setUint8(o + 5, Math.round(h.socPct * 2));
  v.setUint8(o + 6, Math.round(h.busLoadPct * 2));
  v.setUint8(o + 7, h.dtcCount);
  o += 8;
  v.setBigUint64(o, BigInt(`0x${h.cell}`));
  o += 8;
  for (let i = 0; i < ECU_IDS.length; i++) v.setUint8(o + i, (h.ecuHealthyMask >> i) & 1);
  o += ECU_IDS.length;
  v.setFloat32(o, h.coolantTempC);
  v.setFloat32(o + 4, h.batteryTempC);
  v.setUint32(o + 8, Math.round(h.odometerKm * 10));
  o += 12;
  for (const w of [h.wear.brakePads, h.wear.tyres, h.wear.battery, h.wear.coolingValve])
    v.setUint8(o++, Math.round(w * 255));
  for (const part of h.firmware.split(".").slice(0, 3)) v.setUint8(o++, Number(part));
  v.setUint32(HEARTBEAT_BYTES - 4, crc32(out.subarray(0, HEARTBEAT_BYTES - 4)));
  return out;
}

export function crc32(bytes: Uint8Array) {
  let crc = 0xffffffff;
  for (const b of bytes) {
    crc ^= b;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** Streaming batch size: 24-byte header plus 13 bytes (time, id, length, payload) per frame. */
export const streamBatchBytes = (frames: number) => 24 + frames * 13;
