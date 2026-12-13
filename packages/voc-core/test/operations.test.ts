import { describe, expect, it } from "vitest";

import {
  ALL_APPROVAL_ROLES,
  batteryReport,
  type BusSignals,
  CAN_MESSAGES,
  type CanFrame,
  checkFlashPreconditions,
  CITY_GEOFENCES,
  classifyIntrusion,
  describeUds,
  detectIntrusions,
  type DiagVehicle,
  encodeFrame,
  forecastWear,
  fuzzFrame,
  geofenceCells,
  geofenceSchema,
  geofenceViolation,
  HERO_FLEET,
  IMBALANCE_LIMIT_MV,
  keyForSeed,
  missingApprovals,
  newDiagState,
  parseUds,
  replayFrame,
  respondUds,
  spoofEngineFrame,
} from "../src";
import { createRandom } from "../src/random";

const signals: BusSignals = {
  powertrain: "EV",
  rpm: 3000,
  loadPct: 40,
  torqueNm: 60,
  steeringDeg: 3,
  wheelKph: [50, 50, 50, 50],
  gear: "D",
  ratio: 1,
  brakePct: 0,
  brakeBar: 12.5,
  acceleratorPct: 20,
  longitudinalG: -0.21,
  lateralG: 0.08,
  batteryTempC: 33,
  socPct: 70,
  coolantTempC: 44,
  valvePositionPct: 60,
  absEnabled: true,
};

/** Every scheduled message in one window, at its real cycle time. */
function cleanWindow(windowMs: number, startMs = 5000): CanFrame[] {
  return CAN_MESSAGES.flatMap((m) =>
    Array.from({ length: windowMs / m.cycleMs }, (_, i) => {
      const tick = startMs / m.cycleMs + i;
      return encodeFrame(m.id, signals, tick * m.cycleMs, tick & 15);
    }),
  );
}

describe("intrusion detection", () => {
  it("stays silent on clean traffic, including across counter wrap-around", () => {
    for (let start = 0; start < 20_000; start += 200)
      expect(detectIntrusions(cleanWindow(200, start), 200)).toEqual([]);
  });

  it("names each attack without reading the simulator's spoofed marker", () => {
    const random = createRandom(1);
    const attack = (n: number, make: (t: number) => CanFrame) => [
      ...cleanWindow(200),
      ...Array.from({ length: n }, (_, i) => make(5000 + (i * 200) / n)),
    ];
    const name = (frames: CanFrame[]) =>
      classifyIntrusion(
        detectIntrusions(
          frames.map((f) => ({ ...f, spoofed: false })),
          200,
        ),
      );
    expect(name(attack(550, (t) => spoofEngineFrame(t, random())))).toBe("flood");
    expect(name(attack(12, (t) => fuzzFrame(t, random)))).toBe("fuzz");
    expect(name(attack(20, replayFrame))).toBe("replay");
    expect(name(cleanWindow(200))).toBeNull();
  });
});

describe("UDS server", () => {
  const car: DiagVehicle = {
    vin: HERO_FLEET[0]!.vin,
    firmware: "4.2.1",
    gear: "P",
    speedKph: 0,
    dtcs: [],
    socPct: 64.5,
    batteryTempC: 31,
    coolantTempC: 44,
    odometerKm: 41_280,
  };
  function tester(vehicle = car) {
    let state = newDiagState();
    return (text: string | number[]) => {
      const request = typeof text === "string" ? parseUds(text)! : text;
      const result = respondUds(request, vehicle, state, 0x12345678);
      state = result.state;
      return result.response;
    };
  }

  it("reads identifiers and describes them", () => {
    const send = tester();
    expect(describeUds({ bytes: send("22 F1 90") })).toBe(`VIN: ${car.vin}`);
    expect(describeUds({ bytes: send("0x22 0x20 0x10") })).toBe("State of charge: 64.5%");
    expect(describeUds({ bytes: send("222013") })).toBe("Odometer: 41,280 km");
    expect(send("22 12 34")).toEqual([0x7f, 0x22, 0x31]);
    expect(tester({ ...car, socPct: null })("22 20 10")).toEqual([0x7f, 0x22, 0x31]);
  });

  it("needs an extended session and the right key before a reset", () => {
    const send = tester();
    expect(send("27 01")).toEqual([0x7f, 0x27, 0x7f]);
    send("10 03");
    expect(send("11 01")).toEqual([0x7f, 0x11, 0x33]);
    expect(send("27 02 00 00 00 00")).toEqual([0x7f, 0x27, 0x24]);
    const seed = send("27 01").slice(2);
    expect(send([0x27, 0x02, ...keyForSeed(seed)])).toEqual([0x67, 0x02]);
    expect(send("11 01")).toEqual([0x51, 0x01]);
    expect(send("22 F1 86")).toEqual([0x62, 0xf1, 0x86, 0x01]);
  });

  it("locks out after three wrong keys, even if the session is reopened", () => {
    const send = tester();
    send("10 03");
    for (let i = 0; i < 3; i++) {
      send("27 01");
      expect(send("27 02 00 00 00 00")).toEqual([0x7f, 0x27, 0x35]);
    }
    send("10 03");
    expect(send("27 01")).toEqual([0x7f, 0x27, 0x36]);
  });

  it("never opens programming interactively and will not hide a live fault", () => {
    expect(tester()("10 02")).toEqual([0x7f, 0x10, 0x33]);
    expect(tester({ ...car, gear: "D", speedKph: 40 })("10 02")).toEqual([0x7f, 0x10, 0x22]);
    expect(tester()("14 FF FF FF")).toEqual([0x54]);
    expect(tester({ ...car, dtcs: ["P0118"] })("14 FF FF FF")).toEqual([0x7f, 0x14, 0x22]);
    expect(describeUds({ bytes: tester({ ...car, dtcs: ["P0118"] })("19 02 FF") })).toBe(
      "Stored faults: P0118",
    );
  });

  it("rejects malformed input", () => {
    for (const bad of ["", "2", "22 F1 9", "zz", "00".repeat(33)]) expect(parseUds(bad)).toBeNull();
    const send = tester();
    expect(send("22 F1")).toEqual([0x7f, 0x22, 0x13]);
    expect(send("99")).toEqual([0x7f, 0x99, 0x11]);
  });
});

describe("geofences", () => {
  it("applies the rule for each kind", () => {
    const speed = { kind: "speed_limit", limitKph: 30 } as const;
    expect(geofenceViolation(speed, { powertrain: "EV", speedKph: 34 })).toBeNull();
    expect(geofenceViolation(speed, { powertrain: "EV", speedKph: 48 })).toContain("48 km/h");
    const clean = { kind: "low_emission", limitKph: null } as const;
    expect(geofenceViolation(clean, { powertrain: "EV", speedKph: 90 })).toBeNull();
    expect(geofenceViolation(clean, { powertrain: "ICE", speedKph: 5 })).not.toBeNull();
  });

  it("validates zones", () => {
    const [oldTown, school] = CITY_GEOFENCES;
    for (const zone of CITY_GEOFENCES) expect(geofenceSchema.safeParse(zone).success).toBe(true);
    expect(geofenceCells(school!)).toHaveLength(7);
    expect(geofenceSchema.safeParse({ ...school, limitKph: null }).success).toBe(false);
    expect(geofenceSchema.safeParse({ ...oldTown, limitKph: 30 }).success).toBe(false);
    expect(geofenceSchema.safeParse({ ...school, rings: 9 }).success).toBe(false);
  });
});

describe("forecasts", () => {
  const wear = { brakePads: 0.38, tyres: 0.42, battery: 0.14, coolingValve: 0.24 };

  it("ranks by distance left and narrows with more history", () => {
    const list = forecastWear(wear, 41_280);
    expect(list.map((f) => f.km)).toEqual(list.map((f) => f.km).toSorted((a, b) => a - b));
    for (const f of list) expect(f.lowKm <= f.km && f.km <= f.highKm).toBe(true);
    const relative = (km: number) => {
      const f = forecastWear(wear, km)[0]!;
      return (f.highKm - f.lowKm) / f.km;
    };
    expect(relative(150_000)).toBeLessThan(relative(5000));
    expect(forecastWear({ ...wear, coolingValve: 0.93 }, 41_280)[0]).toMatchObject({
      component: "coolingValve",
      km: 0,
    });
  });

  it("shows an ageing pack as less capacity and more imbalance", () => {
    const young = batteryReport(HERO_FLEET[0]!, { socPct: 80, wear: 0.05 });
    const old = batteryReport(HERO_FLEET[0]!, { socPct: 80, wear: 0.6 });
    expect(young.groupVolts).toHaveLength(96);
    expect(young.packVolts).toBeGreaterThan(350);
    expect(old.weakestGroup).toBe(young.weakestGroup);
    expect(old.rangeKm).toBeLessThan(young.rangeKm);
    expect(young.spreadMv).toBeLessThan(IMBALANCE_LIMIT_MV);
    expect(old.spreadMv).toBeGreaterThan(IMBALANCE_LIMIT_MV);
  });
});

describe("release governance", () => {
  it("needs both roles", () => {
    expect(missingApprovals([])).toEqual(ALL_APPROVAL_ROLES);
    expect(missingApprovals(["homologation"])).toEqual(["cybersecurity"]);
    expect(missingApprovals(["cybersecurity", "homologation"])).toEqual([]);
  });

  it("adds a power reserve to the motion interlock for electric cars", () => {
    const parked = { gear: "P", speedKph: 0 } as const;
    expect(checkFlashPreconditions({ ...parked, powertrain: "EV", socPct: 50 }).safe).toBe(true);
    expect(checkFlashPreconditions({ ...parked, powertrain: "ICE", socPct: 5 }).safe).toBe(true);
    expect(checkFlashPreconditions({ ...parked, powertrain: "EV", socPct: 12 })).toMatchObject({
      nrc: 0x22,
      reason: "battery is at 12%, below 20%",
    });
    expect(
      checkFlashPreconditions({ gear: "D", speedKph: 30, powertrain: "EV", socPct: 12 }),
    ).toMatchObject({ reason: expect.stringMatching(/gear is D.*battery is at 12%/) });
  });
});
