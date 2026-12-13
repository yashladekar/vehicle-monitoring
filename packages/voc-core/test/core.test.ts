import { cellToParent } from "h3-js";
import { describe, expect, it } from "vitest";

import {
  apportion,
  type BusSignals,
  busStats,
  CAN_ID,
  canarySize,
  checkFlashSafeState,
  childClusters,
  completedFlashExchange,
  crc32,
  decodeDtc,
  decodeFrame,
  describeUds,
  districtFleet,
  DRIVER_VEHICLE_ID,
  DTC_CATALOG,
  DTC_CODES,
  encodeDtc,
  encodeFrame,
  encodeHeartbeat,
  evaluateCanary,
  FLEET_TOTAL,
  fromLatLng,
  GARAGES,
  GATEWAY_FLOOD_LOAD_PCT,
  healthGrade,
  healthScore,
  HERO_COUNT,
  HERO_FLEET,
  HOME_METRO,
  isFrameAuthentic,
  metroClusters,
  normalizeToVss,
  readDtcExchange,
  refusedFlashExchange,
  resolvePart,
  spoofEngineFrame,
  thermalChargeLimitKw,
  toLatLng,
  upcomingSlots,
  vinCheckDigit,
  vinSchema,
} from "../src";

const signals: BusSignals = {
  powertrain: "EV",
  rpm: 4210.5,
  loadPct: 40,
  torqueNm: -62.5,
  steeringDeg: -14.3,
  wheelKph: [52.11, 52.2, 52.3, 52.4],
  gear: "D",
  ratio: 1,
  brakePct: 12,
  brakeBar: 12.5,
  acceleratorPct: 20,
  longitudinalG: -0.21,
  lateralG: 0.08,
  batteryTempC: 33,
  socPct: 71.5,
  coolantTempC: 44,
  valvePositionPct: 60,
  absEnabled: true,
};

describe("CAN", () => {
  it("round-trips physical values through frames, including negatives", () => {
    expect(decodeFrame(encodeFrame(CAN_ID.ECM_ENGINE, signals, 0, 3)).rpm).toBe(4210.5);
    expect(decodeFrame(encodeFrame(CAN_ID.ECM_TORQUE, signals, 0, 3)).torqueNm).toBe(-62.5);
    expect(decodeFrame(encodeFrame(CAN_ID.EPS_STEERING, signals, 0, 3)).steeringDeg).toBe(-14.3);
    expect(decodeFrame(encodeFrame(CAN_ID.ESC_BRAKE, signals, 0, 3)).brakeBar).toBe(12.5);
    expect(decodeFrame(encodeFrame(CAN_ID.ESC_YAW, signals, 0, 3))).toEqual({
      longitudinalG: -0.21,
      lateralG: 0.08,
    });
    expect(decodeFrame(encodeFrame(CAN_ID.BMS_STATUS, signals, 0, 3))).toEqual({
      batteryTempC: 33,
      socPct: 71.5,
    });
  });

  it("encodes a failed wheel speed sensor as 0xFFFF and keeps it out of VSS", () => {
    const frame = encodeFrame(
      CAN_ID.ESC_WHEEL_SPEEDS,
      { ...signals, wheelKph: [null, 50, 50, 50] },
      0,
      0,
    );
    expect(frame.data.slice(0, 2)).toEqual([0xff, 0xff]);
    const vss = normalizeToVss(decodeFrame(frame), "EV");
    expect(vss["Vehicle.Chassis.Axle.Row1.Wheel.Left.Speed"]).toBeUndefined();
    expect(vss["Vehicle.Speed"]).toBe(50);
  });

  it("accepts real frames and rejects spoofed ones", () => {
    for (const id of Object.values(CAN_ID)) {
      const frame = encodeFrame(id, signals, 0, 7);
      expect(frame.data).toHaveLength(8);
      expect(isFrameAuthentic(frame)).toBe(true);
    }
    expect(isFrameAuthentic(spoofEngineFrame(0, 0.5))).toBe(false);
  });

  it("stays well under the flood threshold until attacked", () => {
    expect(busStats().loadPct).toBeLessThan(25);
    expect(busStats(2750).loadPct).toBeGreaterThan(GATEWAY_FLOOD_LOAD_PCT);
  });
});

describe("UDS", () => {
  it("refuses a flash with NRC 0x22 unless parked and stationary", () => {
    expect(checkFlashSafeState({ gear: "P", speedKph: 0 })).toEqual({ safe: true });
    expect(checkFlashSafeState({ gear: "D", speedKph: 0 })).toMatchObject({ nrc: 0x22 });
    expect(checkFlashSafeState({ gear: "P", speedKph: 0.4 })).toMatchObject({ nrc: 0x22 });
  });

  it("encodes trouble codes per SAE J2012", () => {
    expect(encodeDtc("P0118")).toEqual([0x01, 0x18]);
    expect(encodeDtc("C0035")).toEqual([0x40, 0x35]);
    expect(encodeDtc("U0100")).toEqual([0xc1, 0x00]);
    for (const code of DTC_CODES) expect(decodeDtc(...encodeDtc(code))).toBe(code);
  });

  it("describes exchanges", () => {
    expect(describeUds(refusedFlashExchange(0)[1]!)).toContain("0x22 (conditionsNotCorrect)");
    expect(describeUds(readDtcExchange(["P0118", "U0100"], 0)[1]!)).toBe(
      "Stored faults: P0118, U0100",
    );
    expect(describeUds(completedFlashExchange(0).at(-1)!)).toBe("ECUReset: positive response");
  });
});

describe("fleet", () => {
  it("has unique ids and valid VINs with correct check digits", () => {
    expect(new Set(HERO_FLEET.map((v) => v.id)).size).toBe(HERO_COUNT);
    expect(new Set(HERO_FLEET.map((v) => v.vin)).size).toBe(HERO_COUNT);
    for (const { vin } of HERO_FLEET) {
      expect(vinSchema.safeParse(vin).success).toBe(true);
      expect(vin[8]).toBe(vinCheckDigit(vin));
    }
    expect(vinCheckDigit("1M8GDM9AXKP042788")).toBe("X");
  });
});

describe("H3 clusters", () => {
  it("conserves the fleet count down the hierarchy", () => {
    const sum = (list: { vehicles: number }[]) => list.reduce((a, c) => a + c.vehicles, 0);
    expect(sum(metroClusters())).toBe(FLEET_TOTAL);
    const home = metroClusters().find((c) => c.cell === HOME_METRO)!;
    const districts = childClusters(HOME_METRO);
    expect(sum(districts)).toBe(home.vehicles);
    const busiest = districts.reduce((a, b) => (a.vehicles > b.vehicles ? a : b));
    const streets = childClusters(busiest.cell);
    expect(sum(streets)).toBe(busiest.vehicles);
    expect(districtFleet(busiest.cell)).toBe(busiest.vehicles);
    expect(streets.every((s) => cellToParent(s.cell, 7) === busiest.cell)).toBe(true);
  });

  it("apportions exactly", () => {
    expect(apportion(10, [1, 1, 1]).reduce((a, b) => a + b, 0)).toBe(10);
    expect(apportion(5, [0, 0])).toEqual([0, 0]);
  });

  it("projects there and back", () => {
    const p = fromLatLng(...toLatLng({ x: 1234, y: -987 }));
    expect(p.x).toBeCloseTo(1234, 3);
    expect(p.y).toBeCloseTo(-987, 3);
  });
});

describe("health, OTA and service", () => {
  it("drops sharply when the cooling valve fails", () => {
    const wear = { brakePads: 0.34, tyres: 0.4, battery: 0.18, coolingValve: 0.22 };
    expect(healthScore({ wear, dtcs: [] })).toBeGreaterThan(88);
    expect(
      healthScore({ wear: { ...wear, coolingValve: 0.92 }, dtcs: ["P0118"] }),
    ).toBeLessThan(65);
    expect(healthGrade(healthScore({ wear, dtcs: ["B0001"] }))).toBe("Poor");
  });

  it("gates promotion on canary health", () => {
    const n = canarySize(10_000);
    expect(n).toBe(500);
    expect(evaluateCanary({ sampled: n, failed: 1, meanBusLoadPct: 15 }, 10_000).healthy).toBe(true);
    expect(evaluateCanary({ sampled: 10, failed: 0, meanBusLoadPct: 15 }, 10_000).healthy).toBe(
      false,
    );
    expect(evaluateCanary({ sampled: n, failed: 20, meanBusLoadPct: 15 }, 10_000).healthy).toBe(
      false,
    );
    expect(evaluateCanary({ sampled: n, failed: 0, meanBusLoadPct: 84 }, 10_000).healthy).toBe(
      false,
    );
  });

  it("resolves VIN-exact parts and refuses parts that do not fit", () => {
    expect(resolvePart(DRIVER_VEHICLE_ID, "P0118")?.sku).toBe("17-114-E1-B");
    for (const code of DTC_CODES)
      if (DTC_CATALOG[code].remedy === "service" && DTC_CATALOG[code].powertrains.includes("EV")) {
        const part = resolvePart(DRIVER_VEHICLE_ID, code)!;
        expect(GARAGES.some((g) => g.stock[part.base]! > 0)).toBe(true);
      }
    expect(resolvePart(HERO_FLEET.at(-4)!.id, "P0118")?.sku).toBe("17-114-E1-C");
    expect(resolvePart(DRIVER_VEHICLE_ID, "P0302")).toBeUndefined();
    expect(resolvePart(DRIVER_VEHICLE_ID, "U0100")).toBeUndefined();
  });

  it("only offers weekday slots in the future", () => {
    const now = new Date("2026-12-11T18:00:00Z"); // Friday
    const slots = upcomingSlots(now);
    expect(slots).toHaveLength(12);
    expect(slots[0]).toBe("2026-12-14T08:00:00.000Z");
  });

  it("throttles charging as the battery heats", () => {
    expect(thermalChargeLimitKw(35)).toBe(150);
    expect(thermalChargeLimitKw(50)).toBe(90);
    expect(thermalChargeLimitKw(70)).toBeCloseTo(30);
  });
});

describe("telemetry", () => {
  it("packs a heartbeat of about 100 bytes with a valid CRC", () => {
    const bytes = encodeHeartbeat({
      vin: HERO_FLEET[0]!.vin,
      sequence: 1,
      epochMs: 1_780_000_000_000,
      lat: 48.1,
      lng: 11.5,
      speedKph: 50,
      headingDeg: 359,
      gear: "D",
      socPct: 80,
      busLoadPct: 15,
      coolantTempC: 45,
      batteryTempC: 30,
      odometerKm: 41_000,
      firmware: "4.2.1",
      ecuHealthyMask: 0xff,
      dtcCount: 0,
      wear: { brakePads: 0.3, tyres: 0.3, battery: 0.2, coolingValve: 0.2 },
      cell: HOME_METRO,
    });
    expect(bytes).toHaveLength(96);
    expect(new DataView(bytes.buffer).getUint32(92)).toBe(crc32(bytes.subarray(0, 92)));
  });
});
