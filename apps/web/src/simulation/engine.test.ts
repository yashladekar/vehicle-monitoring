import {
  districtFleet,
  DRIVER_VEHICLE_ID,
  healthScore,
  pointToCell,
} from "@vehicle-monitoring/voc-core";
import { describe, expect, it } from "vitest";

import { SimulationEngine, STEP_S } from "./engine";
import { bendsOf, getNetwork, pointOnEdge, type RoadEdge } from "./network";
import type { SimMessage } from "./protocol";
import { signalFor } from "./signals";

function setup() {
  const messages: SimMessage[] = [];
  const engine = new SimulationEngine((m) => messages.push(structuredClone(m)));
  /** Advances up to `seconds`; with a condition, reports whether it was met. */
  const run = (seconds: number, until?: () => boolean) => {
    for (let t = 0; t < seconds; t += STEP_S) {
      engine.step();
      if (until?.()) return true;
    }
    return until === undefined;
  };
  const vehicle = (id: string) => engine.snapshot().vehicles.find((v) => v.id === id)!;
  const started = () => {
    const m = messages.findLast((x) => x.type === "scenario_started");
    if (!m) throw new Error("No scenario started");
    return m.vehicleId;
  };
  return { engine, messages, run, vehicle, started };
}

describe("road network", () => {
  it("is connected, with a tunnel that joins the approach and exit roads", () => {
    const net = getNetwork();
    const seen = new Set([0]);
    const queue = [0];
    while (queue.length > 0) {
      for (const id of net.nodes[queue.pop()!]!.edges) {
        const e = net.edges[id]!;
        for (const n of [e.a, e.b])
          if (!seen.has(n)) {
            seen.add(n);
            queue.push(n);
          }
      }
    }
    expect(seen.size).toBe(net.nodes.length);
    const [approach, tunnel, exit] = net.tunnelRoute.map((id) => net.edges[id]!);
    expect(tunnel!.tunnel).toBe(true);
    expect(approach!.b).toBe(tunnel!.a);
    expect(tunnel!.b).toBe(exit!.a);
    expect(tunnel!.length).toBeGreaterThan(500);
    expect(net.edges.filter((e) => e.tunnel)).toHaveLength(1);
    expect(net.nodes.filter((n) => n.signal).length).toBeGreaterThan(8);
  });
});

describe("background traffic", () => {
  it("keeps moving for ten minutes with finite values and no gridlock", () => {
    const { engine, run } = setup();
    run(600);
    const { vehicles, uplink, links } = engine.snapshot();
    for (const v of vehicles) {
      expect(Number.isFinite(v.x + v.y + v.speedKph + v.batteryTempC)).toBe(true);
      expect(v.speedKph).toBeLessThan(85);
    }
    const driving = vehicles.filter((v) => v.gear === "D");
    expect(driving.filter((v) => v.speedKph > 3).length).toBeGreaterThan(driving.length * 0.5);
    expect(uplink.bytesPerSec).toBeGreaterThan(0);
    expect(links.some((l) => l.kind === "v2v")).toBe(true);
  });

  it("throttles charging when batteries run hot", () => {
    const { engine, run } = setup();
    run(180);
    const charging = engine.snapshot().vehicles.filter((v) => v.charging && v.charging.kw > 0);
    expect(charging.length).toBeGreaterThan(0);
    expect(charging.some((v) => v.charging!.limitKw < 150)).toBe(true);
  });
});

describe("traffic lights", () => {
  it("shows yellow between green and red, and never two greens at once", () => {
    const net = getNetwork();
    const { id } = net.nodes.find((n) => n.signal)!;
    const colors: string[] = [];
    for (let t = 0; t < 88; t += 0.5) {
      const along = signalFor(net, id, 0, t);
      const across = signalFor(net, id, Math.PI / 2, t);
      // The cross street stays red until yellow has cleared.
      if (along.color !== "red") expect(across.color).toBe("red");
      if (colors.at(-1) !== along.color) colors.push(along.color);
    }
    expect(colors.join(" ")).toContain("green yellow red green");
  });

  it("stops a car before a red signal and lets it go on green", () => {
    const { engine, run, vehicle } = setup();
    const net = getNetwork();
    const held = () =>
      engine.snapshot().links.find((l) => l.kind === "v2i" && vehicle(l.toId!).speedKph < 0.5);
    expect(run(120, () => held() !== undefined)).toBe(true);
    const link = held()!;
    const node = net.nodes[Number(link.fromId.replace("signal-", ""))]!;
    const car = vehicle(link.toId!);
    const ahead = (v: { x: number; y: number }) =>
      (node.x - v.x) * Math.cos(car.heading) + (node.y - v.y) * Math.sin(car.heading);
    expect(ahead(car)).toBeGreaterThan(0);

    const light = () => signalFor(net, node.id, car.heading, engine.snapshot().timeS);
    expect(light().color).not.toBe("green");
    expect(run(60, () => light().green || ahead(vehicle(car.id)) <= 0)).toBe(true);
    // Still behind the line when the light changed, then away.
    expect(ahead(vehicle(car.id))).toBeGreaterThan(0);
    expect(run(30, () => ahead(vehicle(car.id)) < -5)).toBe(true);
  });
});

describe("bends", () => {
  it("asks for less speed the tighter a road turns", () => {
    const road = (degrees: number): RoadEdge => {
      const a = (degrees * Math.PI) / 180;
      const points = [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
        { x: 100 + 100 * Math.cos(a), y: 100 * Math.sin(a) },
      ];
      return {
        id: 0, a: 0, b: 1, points, cumulative: [0, 100, 200], length: 200,
        class: "primary", limitMps: 15.5, tunnel: false, bridge: false,
      };
    };
    expect(bendsOf(road(3))).toEqual([]);
    const [gentle] = bendsOf(road(30));
    const [sharp] = bendsOf(road(90));
    expect(gentle!.speed).toBeLessThan(15.5);
    expect(sharp!.speed).toBeLessThan(gentle!.speed);
    expect(pointOnEdge(road(90), 150, 1).z).toBe(0);
  });
});

describe("CAN spoof scenario", () => {
  it("quarantines, refuses a moving flash, then patches from Park", () => {
    const { engine, messages, run, vehicle, started } = setup();
    run(20);
    engine.command({ type: "scenario", scenario: "can_spoof" });
    const id = started();
    engine.command({ type: "watch", vehicleId: id });
    expect(run(5, () => vehicle(id).quarantined)).toBe(true);
    expect(vehicle(id).busLoadPct).toBeGreaterThan(80);
    const snap = engine.snapshot();
    expect(snap.links.some((l) => l.kind === "v2v_quarantine")).toBe(true);
    expect(snap.detail!.frames.some((f) => f.spoofed)).toBe(true);
    // Forged engine speed must never reach the normalised signals.
    const rpm =
      snap.detail!.vss["Vehicle.Powertrain.CombustionEngine.Speed"] ??
      snap.detail!.vss["Vehicle.Powertrain.ElectricMotor.Speed"]!;
    expect(rpm).toBeLessThan(7000);

    const district = pointToCell(vehicle(id), 7);
    const ota = {
      type: "ota_start" as const,
      rolloutId: crypto.randomUUID(),
      vehicleId: id,
      district,
      zoneFleet: districtFleet(district),
      version: "4.2.2",
    };
    expect(vehicle(id).gear).toBe("D");
    engine.command(ota);
    expect(engine.snapshot().rollout).toBeNull();
    expect(engine.snapshot().scenario!.done).toContain("refused");
    expect(engine.snapshot().detail!.uds.at(-1)!.bytes).toEqual([0x7f, 0x10, 0x22]);

    engine.command({ type: "safe_stop", vehicleId: id });
    expect(run(60, () => vehicle(id).gear === "P")).toBe(true);
    expect(vehicle(id).speedKph).toBe(0);
    engine.command(ota);
    engine.command({ type: "resume", vehicleId: id });
    expect(vehicle(id).gear).toBe("P");

    expect(run(15, () => messages.some((m) => m.type === "canary_reported"))).toBe(true);
    expect(vehicle(id)).toMatchObject({ firmware: "4.2.2", quarantined: false, dtcs: [] });
    run(5);
    expect(engine.snapshot().rollout!.stage).toBe("verifying");
    engine.command({ type: "ota_promote", rolloutId: ota.rolloutId });
    run(10);
    const end = engine.snapshot();
    expect(end.rollout).toMatchObject({ stage: "complete", updated: ota.zoneFleet });
    expect(end.scenario!.done).toEqual([
      "flood",
      "quarantine",
      "refused",
      "parked",
      "canary",
      "promoted",
    ]);
  });
});

describe("cooling drift scenario", () => {
  it("stores P0118, drops the score and recovers after service", () => {
    const { engine, messages, run } = setup();
    engine.command({ type: "watch", vehicleId: DRIVER_VEHICLE_ID });
    run(1);
    const score = () => {
      const s = engine.snapshot();
      const v = s.vehicles.find((x) => x.id === DRIVER_VEHICLE_ID)!;
      return healthScore({ wear: s.detail!.wear, dtcs: v.dtcs });
    };
    const before = score();
    engine.command({ type: "scenario", scenario: "cooling_drift" });
    run(14);
    expect(before - score()).toBeGreaterThan(25);
    expect(messages.some((m) => m.type === "incident" && m.incident.dtc === "P0118")).toBe(true);
    engine.command({ type: "service_booked", vehicleId: DRIVER_VEHICLE_ID, dtc: "P0118" });
    engine.command({ type: "service_completed", vehicleId: DRIVER_VEHICLE_ID, dtc: "P0118" });
    run(5);
    expect(score()).toBeGreaterThanOrEqual(before);
    expect(engine.snapshot().scenario!.done).toEqual(["drift", "fault", "booked", "serviced"]);
  });
});

describe("tunnel scenario", () => {
  it.each([0, 37, 140])("stops the convoy safely and syncs logs (started at %is)", (warmup) => {
    const { engine, messages, run, vehicle, started } = setup();
    run(warmup);
    engine.command({ type: "scenario", scenario: "tunnel" });
    const id = started();
    engine.command({ type: "watch", vehicleId: id });
    const debris = () => messages.some((m) => m.type === "hazard" && m.hazard.kind === "debris");
    expect(run(40, () => !vehicle(id).cloudLink)).toBe(true);
    run(10);
    expect(vehicle(id).bufferedRecords).toBeGreaterThan(10);
    expect(debris()).toBe(false);
    expect(run(150, () => engine.snapshot().scenario!.done.includes("synced"))).toBe(true);
    expect(engine.snapshot().scenario!.done).toHaveLength(5);
    expect(engine.tunnelMinGap).toBeGreaterThan(1.5);
    expect(debris()).toBe(true);
    expect(vehicle(id).bufferedRecords).toBe(0);
  });
});

describe("shared workspace", () => {
  it("makes up no faults or hazards for a viewer, and still shows those of others", () => {
    const { engine, messages, run, vehicle } = setup();
    engine.command({ type: "background_activity", enabled: false });
    run(120);
    expect(messages.filter((m) => m.type === "incident" || m.type === "hazard")).toEqual([]);

    engine.command({
      type: "restore",
      hazards: [],
      patched: [],
      faults: [{ vehicleId: "VOC-5480", dtc: "P0118", scheduled: false }],
    });
    expect(vehicle("VOC-5480").dtcs).toEqual(["P0118"]);
    engine.command({ type: "fault_cleared", vehicleId: "VOC-5480", dtc: "P0118" });
    expect(vehicle("VOC-5480").dtcs).toEqual([]);
  });
});

describe("reset", () => {
  it("returns to a clean fleet", () => {
    const { engine, run } = setup();
    engine.command({ type: "scenario", scenario: "can_spoof" });
    run(10);
    engine.command({ type: "reset" });
    const s = engine.snapshot();
    expect(s.scenario).toBeNull();
    expect(s.vehicles.every((v) => v.dtcs.length === 0 && !v.quarantined)).toBe(true);
  });
});
