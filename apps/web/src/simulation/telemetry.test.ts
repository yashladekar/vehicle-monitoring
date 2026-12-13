import { DRIVER_VEHICLE_ID, HERO_FLEET, LIVE_STALE_MS } from "@vehicle-monitoring/voc-core";
import { createRandom } from "@vehicle-monitoring/voc-core/random";
import { describe, expect, it } from "vitest";

import { SimulationEngine } from "./engine";
import type { SimEvent, WaveSample } from "./protocol";
import { TracePlayer } from "./trace";

const PETROL = HERO_FLEET.find((v, i) => i > 10 && v.powertrain === "ICE")!.id;

function setup(watch = PETROL) {
  const clock = { ms: 0 };
  const events: SimEvent[] = [];
  const engine = new SimulationEngine(
    (m) => m.type === "event" && events.push(m.event),
    () => clock.ms,
  );
  engine.command({ type: "watch", vehicleId: watch });
  const run = (seconds: number, each?: () => void) => {
    for (let i = 0; i < seconds * 5; i++) {
      engine.step();
      clock.ms += 200;
      each?.();
    }
  };
  const vehicle = (id = watch) => engine.snapshot().vehicles.find((v) => v.id === id)!;
  return { engine, events, run, vehicle, detail: () => engine.snapshot().detail! };
}

/** How much a signal changes direction from sample to sample: near zero for a smooth curve. */
const roughness = (wave: WaveSample[], read: (s: WaveSample) => number) => {
  const v = wave.map(read);
  return v.slice(2).reduce((sum, x, i) => sum + Math.abs(x - 2 * v[i + 1]! + v[i]!), 0) / v.length;
};

describe("trace player", () => {
  it("stays sensor-sized and never repeats the same two seconds back to back", () => {
    const player = new TracePlayer(createRandom(1));
    const seen: number[] = [];
    for (let i = 0; i < 600; i++) {
      player.advance(45, 0, 0.2);
      const t = player.at();
      expect(Object.values(t).every(Number.isFinite)).toBe(true);
      expect(Math.abs(t.rpm)).toBeLessThanOrEqual(0.08);
      expect(Math.abs(t.longitudinalG)).toBeLessThan(0.35);
      seen.push(t.steeringDeg);
    }
    expect(new Set(seen.map((s) => s.toFixed(2))).size).toBeGreaterThan(100);
  });

  it("is calm while the car stands still", () => {
    const player = new TracePlayer(createRandom(2));
    for (let i = 0; i < 100; i++) player.advance(0, 0, 0.2);
    for (let i = 0; i < 50; i++) {
      player.advance(0, 0, 0.2);
      expect(Math.abs(player.at().longitudinalG)).toBeLessThan(0.05);
    }
  });
});

describe("telemetry modes", () => {
  it("replays traces by default and is smooth in synthetic mode", () => {
    const measure = (mode?: "synthetic") => {
      const { engine, run, detail } = setup();
      if (mode) engine.command({ type: "telemetry_mode", mode });
      const total = { g: 0, steering: 0 };
      for (let i = 0; i < 20; i++) {
        run(12);
        total.g += roughness(detail().wave, (s) => s.longitudinalG);
        total.steering += roughness(detail().wave, (s) => s.steeringDeg);
      }
      return { ...total, mode: detail().telemetryMode };
    };
    const trace = measure();
    const synthetic = measure("synthetic");
    expect(trace.mode).toBe("trace");
    expect(synthetic.mode).toBe("synthetic");
    expect(trace.g).toBeGreaterThan(synthetic.g * 1.5);
    expect(trace.steering).toBeGreaterThan(synthetic.steering);
  });

  it("changes only what sensors read, never how traffic moves", () => {
    const positions = (mode: "trace" | "synthetic") => {
      const { engine, run } = setup();
      engine.command({ type: "telemetry_mode", mode });
      run(120);
      return engine.snapshot().vehicles.map((v) => [v.x, v.y, v.speedKph]);
    };
    expect(positions("trace")).toEqual(positions("synthetic"));
  });

  it("puts brake pressure and g-forces on the bus within believable limits", () => {
    const { run, detail } = setup();
    let peakBar = 0;
    let moved = false;
    run(300, () => {
      const { vss, drive } = detail();
      peakBar = Math.max(peakBar, drive.brakeBar);
      moved ||= Math.abs(vss["Vehicle.Acceleration.Longitudinal"]!) > 0.5;
      expect(Math.abs(drive.longitudinalG)).toBeLessThan(1.3);
      expect(Math.abs(drive.lateralG)).toBeLessThan(1.1);
      expect(drive.rpm).toBeLessThan(7000);
    });
    expect(peakBar).toBeGreaterThan(5);
    expect(moved).toBe(true);
  });
});

describe("a real car", () => {
  it("drives its vehicle, then hands back when the readings stop", () => {
    const { engine, run, vehicle, detail, events } = setup();
    const send = (speedKph: number) =>
      engine.command({ type: "live", vehicleId: PETROL, sample: { speedKph, rpm: 2345 }, ageMs: 300 });
    const before = vehicle();
    run(8, () => send(31));
    expect(vehicle().live).toBe(true);
    expect(vehicle().speedKph).toBeCloseTo(31, 0);
    expect(detail().vss["Vehicle.Powertrain.CombustionEngine.Speed"]).toBe(2345);
    expect(Math.hypot(vehicle().x - before.x, vehicle().y - before.y)).toBeGreaterThan(5);

    engine.command({ type: "safe_stop", vehicleId: PETROL });
    expect(vehicle().parkRequested).toBe(false);

    run(LIVE_STALE_MS / 1000 + 1);
    expect(vehicle().live).toBe(false);
    expect(events.filter((e) => e.text.startsWith("Live data")).map((e) => e.vehicleId)).toEqual([
      PETROL,
      PETROL,
    ]);
  });

  it("ignores readings that are already too old", () => {
    const { engine, vehicle } = setup(DRIVER_VEHICLE_ID);
    engine.command({
      type: "live",
      vehicleId: DRIVER_VEHICLE_ID,
      sample: { speedKph: 90 },
      ageMs: LIVE_STALE_MS,
    });
    expect(vehicle().live).toBe(false);
  });
});
