import {
  type AttackKind,
  DRIVER_VEHICLE_ID,
  forecastWear,
  type Geofence,
  HERO_FLEET,
  keyForSeed,
  pointToCell,
} from "@vehicle-monitoring/voc-core";
import { describe, expect, it } from "vitest";

import { SimulationEngine, STEP_S } from "./engine";
import { getNetwork } from "./network";
import type { SimMessage } from "./protocol";
import { signalFor, signalPriority } from "./signals";

function setup() {
  const messages: SimMessage[] = [];
  const engine = new SimulationEngine((m) => messages.push(structuredClone(m)));
  const run = (seconds: number) => {
    for (let t = 0; t < seconds; t += STEP_S) engine.step();
  };
  const vehicle = (id: string) => engine.snapshot().vehicles.find((v) => v.id === id)!;
  const recordings = () => messages.flatMap((m) => (m.type === "recording" ? [m.recording] : []));
  return { engine, messages, run, vehicle, recordings };
}

/** An ordinary car that no scenario uses. */
const TARGET = HERO_FLEET[20]!.id;

describe("intrusion detection", () => {
  it("scans the whole fleet without false alarms", () => {
    const { engine, run } = setup();
    run(600);
    expect(engine.snapshot().alerts).toEqual([]);
  });

  it("finds an attack on any car, watched or not", () => {
    const { engine, run } = setup();
    run(5);
    const targets = [11, 30, 45, 71].map((i) => HERO_FLEET[i]!.id);
    for (const vehicleId of targets) engine.command({ type: "attack", vehicleId, kind: "fuzz" });
    run(3);
    const { alerts } = engine.snapshot();
    expect(alerts.map((a) => a.vehicleId).sort()).toEqual([...targets].sort());
    for (const a of alerts) expect(a.detectedInS).toBeLessThanOrEqual(2.2);
  });

  it("raises nothing on a watched, healthy car", () => {
    const { engine, run } = setup();
    for (const id of [DRIVER_VEHICLE_ID, TARGET]) {
      engine.command({ type: "watch", vehicleId: id });
      run(60);
    }
    expect(engine.snapshot().alerts).toEqual([]);
  });

  it.each(["fuzz", "replay"] as AttackKind[])("detects, contains and closes a %s attack", (kind) => {
    const { engine, run, vehicle, recordings } = setup();
    run(5);
    engine.command({ type: "attack", vehicleId: TARGET, kind });
    run(4);
    expect(engine.snapshot().alerts[0]).toMatchObject({ vehicleId: TARGET, kind, status: "open" });
    expect(engine.snapshot().alerts[0]!.detectedInS).toBeLessThan(3);
    // Too little traffic to trip the flood firewall: only the IDS sees these.
    expect(vehicle(TARGET)).toMatchObject({ quarantined: false, dtcs: [] });

    engine.command({ type: "evict_node", vehicleId: TARGET });
    expect(engine.snapshot().alerts[0]!.status).toBe("open");
    engine.command({ type: "isolate", vehicleId: TARGET });
    run(2);
    expect(vehicle(TARGET).quarantined).toBe(true);
    expect(engine.snapshot().alerts[0]).toMatchObject({ status: "contained" });
    expect(engine.snapshot().alerts[0]!.blockedFrames).toBeGreaterThan(50);
    expect(engine.snapshot().alerts[0]!.containedInS).toBeGreaterThan(0);
    engine.command({ type: "evict_node", vehicleId: TARGET });
    run(1);
    expect(vehicle(TARGET)).toMatchObject({ quarantined: false, status: "healthy" });
    expect(engine.snapshot().alerts).toHaveLength(1);
    expect(engine.snapshot().alerts[0]!.status).toBe("closed");
    run(10);
    expect(recordings().some((r) => r.vehicleId === TARGET)).toBe(true);
  });

  it("only ends a flood by patching, and a patched car shrugs the next one off", () => {
    const { engine, run, vehicle } = setup();
    engine.command({ type: "attack", vehicleId: TARGET, kind: "flood" });
    run(5);
    engine.command({ type: "evict_node", vehicleId: TARGET });
    expect(vehicle(TARGET)).toMatchObject({ quarantined: true, dtcs: ["U0100"] });
    expect(engine.snapshot().alerts[0]).toMatchObject({ kind: "flood", status: "contained" });

    const other = HERO_FLEET[22]!.id;
    engine.command({
      type: "restore",
      hazards: [],
      patched: [{ vehicleId: other, version: "4.2.2" }],
      faults: [],
    });
    engine.command({ type: "attack", vehicleId: other, kind: "flood" });
    run(5);
    expect(vehicle(other)).toMatchObject({ quarantined: false, dtcs: [] });
  });
});

describe("geofences", () => {
  it("slows connected cars, reports the others, and forgets removed zones", () => {
    const { engine, run } = setup();
    // Covers the inner city, so plenty of cars pass through.
    const zone: Geofence = {
      id: crypto.randomUUID(),
      name: "Test zone",
      kind: "speed_limit",
      center: pointToCell({ x: -900, y: 900 }, 9),
      rings: 4,
      limitKph: 20,
    };
    engine.command({ type: "geofences", zones: [zone] });
    run(240);
    const mine = () => engine.snapshot().violations.filter((v) => v.geofenceId === zone.id);
    expect(mine().length).toBeGreaterThan(0);
    for (const { vehicleId } of mine()) {
      const index = HERO_FLEET.findIndex((v) => v.id === vehicleId);
      expect(index % 5).toBe(2);
    }
    expect(engine.snapshot().geofences.find((g) => g.id === zone.id)!.inside).toBeGreaterThan(0);
    engine.command({ type: "geofences", zones: [] });
    expect(mine()).toEqual([]);
  });

  it("flags combustion cars in the old town but never electric ones", () => {
    const { engine, run } = setup();
    run(400);
    const { violations, geofences } = engine.snapshot();
    const oldTown = geofences.find((g) => g.kind === "low_emission")!;
    const found = violations.filter((v) => v.geofenceId === oldTown.id);
    expect(found.length).toBeGreaterThan(0);
    for (const { vehicleId } of found)
      expect(HERO_FLEET.find((v) => v.id === vehicleId)!.powertrain).toBe("ICE");
  });
});

describe("corridor priority", () => {
  it("never gives both phases green, and lengthens only the corridor's", () => {
    const net = getNetwork();
    for (const corridor of net.corridors) {
      expect(corridor.edges.length).toBeGreaterThan(9);
      expect(corridor.signals.length).toBeGreaterThan(3);
      const priority = signalPriority(net, (id) => id === corridor.id);
      for (const { node, axis } of corridor.signals) {
        const along = axis === "ew" ? 0 : Math.PI / 2;
        const across = axis === "ew" ? Math.PI / 2 : 0;
        const green = { along: 0, across: 0 };
        for (let t = 0; t < 44; t += 0.25) {
          const a = signalFor(net, node, along, t, priority);
          const b = signalFor(net, node, across, t, priority);
          expect(a.green && b.green).toBe(false);
          // The countdown has to match what the light does next.
          const next = signalFor(net, node, across, t + b.secondsToChange + 0.01, priority);
          expect(next.green).toBe(!b.green);
          if (a.green) green.along++;
          if (b.green) green.across++;
        }
        expect(green.along / 4).toBeCloseTo(27, 0);
        expect(green.across / 4).toBeCloseTo(11, 0);
      }
    }
  });

  it("reports corridor traffic and speeds it up on average", () => {
    const mean = (enabled: boolean) => {
      const { engine, run } = setup();
      for (const { id } of getNetwork().corridors)
        engine.command({ type: "corridor_priority", corridorId: id, enabled });
      const samples: number[] = [];
      for (let i = 0; i < 60; i++) {
        run(30);
        for (const c of engine.snapshot().corridors) if (c.meanKph !== null) samples.push(c.meanKph);
      }
      return samples.reduce((a, b) => a + b, 0) / samples.length;
    };
    const [off, on] = [mean(false), mean(true)];
    expect(on).toBeGreaterThan(off);
  }, 60_000);
});

describe("remote diagnostics", () => {
  it("answers the watched car's terminal and unlocks with the right key", () => {
    const { engine, run } = setup();
    engine.command({ type: "watch", vehicleId: DRIVER_VEHICLE_ID });
    run(1);
    const send = (...bytes: number[]) => {
      engine.command({ type: "uds", vehicleId: DRIVER_VEHICLE_ID, bytes });
      return engine.snapshot().detail!.uds.at(-1)!.bytes;
    };
    expect(String.fromCharCode(...send(0x22, 0xf1, 0x90).slice(3))).toBe(HERO_FLEET[0]!.vin);
    send(0x10, 0x03);
    const seed = send(0x27, 0x01).slice(2);
    expect(send(0x27, 0x02, ...keyForSeed(seed))).toEqual([0x67, 0x02]);
    // Moving, so a reset is still refused.
    expect(send(0x11, 0x01)).toEqual([0x7f, 0x11, 0x22]);
  });

  it("lifts the wrong-key lockout after ten seconds", () => {
    const { engine, run } = setup();
    engine.command({ type: "watch", vehicleId: DRIVER_VEHICLE_ID });
    run(1);
    const send = (...bytes: number[]) => {
      engine.command({ type: "uds", vehicleId: DRIVER_VEHICLE_ID, bytes });
      return engine.snapshot().detail!.uds.at(-1)!.bytes;
    };
    send(0x10, 0x03);
    for (let i = 0; i < 3; i++) {
      send(0x27, 0x01);
      send(0x27, 0x02, 0, 0, 0, 0);
    }
    expect(send(0x27, 0x01)).toEqual([0x7f, 0x27, 0x36]);
    run(11);
    expect(send(0x27, 0x01)[0]).toBe(0x67);
  });
});

describe("black box and prognosis", () => {
  it("records 30 seconds before and 10 after a fault, once per event", () => {
    const { engine, messages, run, recordings } = setup();
    run(40);
    engine.command({ type: "scenario", scenario: "cooling_drift" });
    run(25);
    const mine = recordings().filter((r) => r.vehicleId === DRIVER_VEHICLE_ID);
    expect(mine).toHaveLength(1);
    const { samples, triggerS, reason } = mine[0]!;
    expect(reason).toContain("P0118");
    expect(triggerS - samples[0]!.t).toBeCloseTo(30, 0);
    expect(samples.at(-1)!.t - triggerS).toBeCloseTo(10, 0);
    for (let i = 1; i < samples.length; i++)
      expect(Math.hypot(samples[i]!.x - samples[i - 1]!.x, samples[i]!.y - samples[i - 1]!.y)).toBeLessThan(8);

    const at = (match: string) =>
      messages.findIndex((m) => m.type === "event" && m.event.text.includes(match));
    const fault = messages.findIndex((m) => m.type === "incident" && m.incident.dtc === "P0118");
    expect(at("Failure predicted")).toBeGreaterThan(-1);
    expect(at("Failure predicted")).toBeLessThan(fault);
  });
});

describe("upkeep", () => {
  it("starts with some parts due within 90 days, but not most of the fleet", () => {
    const { vehicles } = setup().engine.snapshot();
    const due = vehicles.filter((v) =>
      forecastWear(v.wear, v.odometerKm).some((f) => f.days <= 90),
    );
    expect(due.length).toBeGreaterThan(3);
    expect(due.length).toBeLessThan(vehicles.length / 3);
  });
});
