import { DRIVER_VEHICLE_ID, HERO_FLEET, projectFrom, setOrigin } from "@vehicle-monitoring/voc-core";
import { afterEach, describe, expect, it } from "vitest";

import { SimulationEngine, STEP_S } from "./engine";
import { getNetwork, pointOnEdge, setNetwork } from "./network";
import { buildOsmNetwork } from "./osm-network";
import type { ScenarioId, SimMessage } from "./protocol";
import { signalFor } from "./signals";
import { flyoverStage, junctionStage, roadStage, straightOn } from "./staging";
import { TOWN, town } from "./town.fixture";

const CAR_LENGTH_M = 4.6;

function setup() {
  const messages: SimMessage[] = [];
  const engine = new SimulationEngine((m) => messages.push(structuredClone(m)));
  const run = (seconds: number, until?: () => boolean) => {
    for (let t = 0; t < seconds; t += STEP_S) {
      engine.step();
      if (until?.()) return true;
    }
    return until === undefined;
  };
  const vehicle = (id: string) => engine.snapshot().vehicles.find((v) => v.id === id)!;
  const start = (scenario: ScenarioId) => {
    engine.command({ type: "scenario", scenario });
    const { scenario: state } = engine.snapshot();
    expect(state?.id).toBe(scenario);
    return state!.vehicleId;
  };
  const done = (step: string) => engine.snapshot().scenario!.done.includes(step);
  const texts = () => messages.flatMap((m) => (m.type === "event" ? [m.event.text] : []));
  return { engine, messages, run, vehicle, start, done, texts };
}

afterEach(() => {
  setNetwork(null);
  setOrigin(null);
});

const PLACES = {
  "demo city": () => undefined,
  "real roads": () => {
    setOrigin(TOWN);
    const roads = town().map((e) =>
      e.type === "way" && e.tags?.name === "Street 2"
        ? { ...e, tags: { ...e.tags, bridge: "yes", layer: "1" } }
        : e,
    );
    const options = { halfSizeM: 3000, focus: { x: 40, y: 30 }, driveOnLeft: true };
    setNetwork(buildOsmNetwork(roads, { project: projectFrom(TOWN), ...options })!);
  },
};

describe.each(Object.entries(PLACES))("scenarios in the %s", (_, enter) => {
  it.each([5, 31, 77])("collision after %i s: stops, calls for help and protects others", (warmUp) => {
    enter();
    const { engine, messages, run, vehicle, start, done } = setup();
    run(warmUp);
    const id = start("collision");
    expect(id).toBe(DRIVER_VEHICLE_ID);
    engine.command({ type: "watch", vehicleId: id });

    expect(run(60, () => done("impact"))).toBe(true);
    const hit = messages.findLast((m) => m.type === "incident" && m.incident.dtc === "B0001");
    expect(hit?.type === "incident" && hit.incident.speedKph).toBeGreaterThan(21);
    let peak = 0;
    const halted = run(1.2, () => {
      const { detail } = engine.snapshot();
      peak = Math.min(peak, ...detail!.wave.map((w) => w.longitudinalG));
      return vehicle(id).speedKph === 0;
    });
    expect(halted).toBe(true);
    expect(peak).toBeLessThan(-0.8);

    const net = getNetwork();
    const at = vehicle(id);
    const nearest = Math.min(
      ...net.nodes.filter((n) => n.signal).map((n) => Math.hypot(n.x - at.x, n.y - at.y)),
    );
    expect(nearest).toBeLessThan(15);
    expect(at).toMatchObject({ crashed: true, dtcs: ["B0001"], status: "critical" });
    expect(engine.snapshot().links.some((l) => l.kind === "v2v_alert")).toBe(true);
    expect(engine.snapshot().roadIncidents[0]).toMatchObject({ kind: "accident", source: "simulated" });

    expect(run(3, () => done("ecall"))).toBe(true);
    expect(engine.snapshot().ecalls[0]).toMatchObject({ vehicleId: id, phase: "sent" });
    let closest = Infinity;
    // After 14 seconds a car on a one-way road is moved aside and others may pass it.
    run(11, () => {
      const me = vehicle(id);
      expect(me.speedKph).toBe(0);
      for (const v of engine.snapshot().vehicles)
        if (
          v.id !== id &&
          v.gear === "D" &&
          Math.cos(v.heading - me.heading) > 0.97 &&
          Math.abs((v.x - me.x) * Math.sin(me.heading) - (v.y - me.y) * Math.cos(me.heading)) < 1
        ) {
          const behind = (me.x - v.x) * Math.cos(me.heading) + (me.y - v.y) * Math.sin(me.heading);
          if (behind > 0) closest = Math.min(closest, behind);
        }
      return false;
    });
    expect(closest).toBeGreaterThan(CAR_LENGTH_M);
    expect(done("warned")).toBe(true);

    expect(run(42, () => done("cleared"))).toBe(true);
    run(2);
    expect(engine.snapshot().scenario!.done).toHaveLength(6);
    expect(engine.snapshot().roadIncidents).toEqual([]);
    expect(vehicle(id).gear).toBe("P");

    // Only a repair puts it back on the road.
    engine.command({ type: "resume", vehicleId: id });
    run(5);
    expect(vehicle(id).gear).toBe("P");
    engine.command({ type: "service_completed", vehicleId: id, dtc: "B0001" });
    expect(vehicle(id)).toMatchObject({ gear: "D", crashed: false, dtcs: [] });
    // It may have to wait for the light first.
    expect(run(50, () => vehicle(id).speedKph > 3)).toBe(true);
    expect(engine.snapshot().ecalls).toEqual([]);
  });

  it("a hit on a waterlogged road is shared and slows the car behind", () => {
    enter();
    const { engine, messages, run, start, done, vehicle } = setup();
    run(12);
    const id = start("road_hazard");
    engine.command({ type: "watch", vehicleId: id });
    expect(id).not.toBe(DRIVER_VEHICLE_ID);
    expect(run(30, () => done("strike"))).toBe(true);
    run(1.4);
    const { wave } = engine.snapshot().detail!;
    expect(Math.max(...wave.map((w) => Math.abs(w.verticalG)))).toBeGreaterThan(1.2);
    expect(Math.max(...wave.map((w) => w.wheelFl! / Math.max(1, vehicle(id).speedKph)))).toBeGreaterThan(1.15);
    expect(run(90, () => done("warned"))).toBe(true);
    const shared = messages.filter((m) => m.type === "hazard" && m.hazard.kind === "waterlogging");
    expect(shared).toHaveLength(1);
    run(120);
    expect(engine.snapshot().hazards.some((h) => h.kind === "waterlogging")).toBe(true);
  });

  it("a breakdown limps to a safe place, opens a ticket and drives again after the repair", () => {
    enter();
    const { engine, messages, run, start, done, vehicle } = setup();
    for (const dtc of ["C0750", "P0A7C"] as const) {
      run(10);
      const id = start("breakdown");
      expect(run(30, () => done("limp"))).toBe(true);
      expect(vehicle(id).dtcs).toEqual([dtc]);
      expect(messages.findLast((m) => m.type === "service_ticket")).toMatchObject({ vehicleId: id, dtc });
      expect(run(90, () => done("parked"))).toBe(true);
      const at = vehicle(id);
      const under = getNetwork().edges.filter((e) =>
        [0.25, 0.5, 0.75].some((k) => {
          const p = pointOnEdge(e, e.length * k, 1);
          return Math.hypot(p.x - at.x, p.y - at.y) < 1;
        }),
      );
      expect(under.some((e) => e.bridge || e.tunnel)).toBe(false);
      expect(engine.snapshot().roadIncidents).toMatchObject([{ kind: "breakdown" }]);
      engine.command({ type: "service_booked", vehicleId: id, dtc });
      engine.command({ type: "service_completed", vehicleId: id, dtc });
      run(8);
      expect(engine.snapshot().scenario!.done).toHaveLength(5);
      expect(vehicle(id)).toMatchObject({ gear: "D", dtcs: [] });
    }
  });

  it.each([3, 20, 41])("flags the car that runs a red light after %i s", (warmUp) => {
    enter();
    const { engine, messages, run, start, done } = setup();
    run(warmUp);
    const id = start("red_light");
    expect(run(60, () => done("crossed"))).toBe(true);
    const [flag] = engine.snapshot().redLights;
    expect(flag).toMatchObject({ vehicleId: id });
    expect(flag!.speedKph).toBeGreaterThan(15);
    expect(run(15, () => done("recorded"))).toBe(true);
    const last = messages.findLast((m) => m.type === "recording" && m.recording.vehicleId === id);
    expect(last?.type === "recording" && last.recording.reason).toMatch(/^Crossed a red light/);
  });

  it("never flags ordinary traffic for a red light", () => {
    enter();
    const { engine, run } = setup();
    run(600);
    expect(engine.snapshot().redLights).toEqual([]);
  });
});

describe("accidents", () => {
  it("keep other cars off the blocked road until the scene is cleared", () => {
    const { engine, run, start, done, texts } = setup();
    run(20);
    start("collision");
    run(60, () => done("impact"));
    expect(run(44, () => done("rerouted"))).toBe(true);
    expect(texts().some((t) => /around the accident|avoid the accident/.test(t))).toBe(true);
    // Nobody is left stuck once the road is open.
    run(90);
    const driving = engine.snapshot().vehicles.filter((v) => v.gear === "D");
    expect(driving.filter((v) => v.speedKph > 3).length).toBeGreaterThan(driving.length * 0.5);
  });

  it("are cleared when another scenario starts, and reset removes them", () => {
    const { engine, run, start, done } = setup();
    start("collision");
    run(60, () => done("impact"));
    start("tunnel");
    expect(engine.snapshot().roadIncidents).toEqual([]);
    start("collision");
    run(60, () => done("impact"));
    engine.command({ type: "reset" });
    run(5);
    expect(engine.snapshot()).toMatchObject({ ecalls: [], redLights: [], roadIncidents: [] });
    expect(engine.snapshot().vehicles[0]).toMatchObject({ crashed: false, dtcs: [] });
  });

  it("can be injected on any moving car, but not on a parked or real one", () => {
    const { engine, run, vehicle } = setup();
    run(20);
    const moving = engine.snapshot().vehicles.find((v) => v.speedKph > 35 && v.id !== DRIVER_VEHICLE_ID)!.id;
    const parked = HERO_FLEET[70]!.id;
    for (const vehicleId of [moving, parked]) engine.command({ type: "inject", vehicleId, dtc: "B0001" });
    run(2);
    expect(vehicle(moving)).toMatchObject({ speedKph: 0, crashed: true });
    expect(vehicle(parked)).toMatchObject({ crashed: false, dtcs: [] });
    engine.command({
      type: "live",
      vehicleId: DRIVER_VEHICLE_ID,
      sample: { speedKph: 40 },
      ageMs: 0,
    });
    run(3);
    engine.command({ type: "inject", vehicleId: DRIVER_VEHICLE_ID, dtc: "B0001" });
    expect(vehicle(DRIVER_VEHICLE_ID).crashed).toBe(false);
    engine.command({ type: "scenario", scenario: "collision" });
    expect(engine.snapshot().scenario).toBeNull();
  });

  it("keep the car parked after a reload", () => {
    const { engine, run, vehicle } = setup();
    const id = HERO_FLEET[20]!.id;
    engine.command({
      type: "restore",
      hazards: [],
      patched: [],
      faults: [{ vehicleId: id, dtc: "B0001", scheduled: false }],
    });
    run(5);
    expect(vehicle(id)).toMatchObject({ gear: "P", speedKph: 0, crashed: true });
    expect(engine.snapshot().roadIncidents).toEqual([]);
  });
});

describe("staging", () => {
  it("finds junctions with the wanted light, open road and the bridge", () => {
    const net = getNetwork();
    const near = { x: 0, y: 0 };
    for (const color of ["green", "red"] as const)
      for (let timeS = 0; timeS < 44; timeS += 4) {
        const stage = junctionStage(net, near, { color, metres: 120, timeS })!;
        const step = stage.steps.at(-2)!;
        const edge = net.edges[step.edge]!;
        expect(straightOn(net, step)).toEqual(stage.steps.at(-1));
        const { heading } = pointOnEdge(edge, edge.length, step.dir);
        const arrival = timeS + 120 / Math.min(edge.limitMps, 14.5);
        const node = step.dir === 1 ? edge.b : edge.a;
        expect(signalFor(net, node, heading, arrival).color).toBe(color);
      }
    expect(roadStage(net, near, 480)!.at).toBeGreaterThan(450);
    expect(net.edges[flyoverStage(net, 220)!.steps[0]!.edge]!.bridge).toBe(true);
  });
});
