import {
  acceptedFlashExchange,
  BASE_FIRMWARE,
  type BusSignals,
  busStats,
  CAN_MESSAGES,
  type CanFrame,
  canarySize,
  checkFlashSafeState,
  completedFlashExchange,
  decodeFrame,
  type DecodedFrame,
  DRIVER_VEHICLE_ID,
  DTC_CATALOG,
  type DtcCode,
  ECU_IDS,
  encodeFrame,
  encodeHeartbeat,
  fromLatLng,
  GATEWAY_FLOOD_LOAD_PCT,
  type Gear,
  H3_RES,
  type Hazard,
  HAZARD_LABEL,
  HEARTBEAT_BYTES,
  HEARTBEAT_INTERVAL_MS,
  HERO_FLEET,
  type HeroVehicle,
  isFrameAuthentic,
  normalizeToVss,
  pointToCell,
  readDtcExchange,
  refusedFlashExchange,
  spoofEngineFrame,
  streamBatchBytes,
  thermalChargeLimitKw,
  toLatLng,
  type UdsMessage,
  V2V_RANGE_M,
  type VssSignals,
  type Wear,
} from "@vehicle-monitoring/voc-core";
import { createRandom } from "@vehicle-monitoring/voc-core/random";

import { getNetwork, pointOnEdge, type RoadEdge, type RoadNetwork } from "./network";
import type {
  RolloutState,
  ScenarioId,
  ScenarioState,
  SimCommand,
  SimEventKind,
  SimMessage,
  Snapshot,
  V2xLink,
  VehicleDetail,
  VehicleState,
  VehicleStatus,
  WaveSample,
} from "./protocol";
import { signalFor } from "./signals";

export const STEP_S = 0.2;
const CAR_LENGTH_M = 4.6;
const FLOOD_FPS = 2750;
const BATTERY_KWH = 75;
const CANARY_S = 7;
const PROMOTION_S = 7;
const MAX_OPEN_FAULTS = 4;
const HEALTHY_VALVE_WEAR = 0.24;
const FAILED_VALVE_WEAR = 0.93;

type PathStep = { edge: number; dir: 1 | -1 };
/** Convoy members share one path, so followers take every turn the leader takes. */
type Path = { steps: PathStep[]; allowTunnel: boolean };
type Role = "free" | "driver" | "spoof_convoy" | "tunnel_convoy" | "charger";

type Car = {
  spec: HeroVehicle;
  role: Role;
  path: Path;
  step: number;
  s: number;
  speed: number;
  accel: number;
  heading: number;
  x: number;
  y: number;
  gear: Gear;
  parkRequested: boolean;
  pulledOver: boolean;
  stoppedFor: number;
  emergencyUntil: number;
  cautionUntil: number;
  /** Signal currently advising this car, for drawing V2I links. */
  signalNode: number | null;
  exporting: boolean;
  chargeKw: number;
  rpm: number;
  steeringDeg: number;
  coolantTempC: number;
  batteryTempC: number;
  socPct: number;
  odometerKm: number;
  wear: Wear;
  dtcs: DtcCode[];
  attackFor: number | null;
  driftFrom: number | null;
  quarantined: boolean;
  peerAlerts: number;
  flashing: boolean;
  firmware: string;
  serviceBooked: boolean;
  sequence: number;
  nextHeartbeat: number;
  buffer: { records: number; bytes: number };
  pendingHazard: Hazard | null;
  hazardSeen: string | null;
  uds: UdsMessage[];
  prevWave: { rpm: number; steeringDeg: number; wheel: number };
};

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const angleDiff = (a: number, b: number) => Math.atan2(Math.sin(a - b), Math.cos(a - b));

/** Intelligent Driver Model acceleration towards a speed, limited by whatever is ahead. */
function idm(v: number, target: number, gap: number, leadSpeed: number) {
  const free = 1 - (v / Math.max(0.1, target)) ** 4;
  const desired = 4 + Math.max(0, v * 1.3 + (v * (v - leadSpeed)) / (2 * Math.sqrt(2.2 * 3)));
  const block = gap === Infinity ? 0 : (desired / Math.max(0.5, gap)) ** 2;
  return 2.2 * (free - block);
}

export class SimulationEngine {
  readonly network: RoadNetwork = getNetwork();
  private random = createRandom(9001);
  private cars: Car[] = [];
  private byId = new Map<string, Car>();
  private timeS = 0;
  private eventId = 0;
  private watched: string | null = null;
  private hazards: Hazard[] = [];
  private scenario: ScenarioState | null = null;
  private rollout: (RolloutState & { elapsed: number; version: string }) | null = null;
  private nextFaultAt = 5;
  private nextHazardAt = 9;
  private bytesPerSec = 0;
  private wave: WaveSample[] = [];
  /** Closest bumper-to-bumper distance between convoy cars during the tunnel run. */
  tunnelMinGap = Infinity;

  constructor(private readonly emit: (message: SimMessage) => void) {
    this.build();
  }

  // --- Setup ---------------------------------------------------------------

  private build() {
    const drivable = this.network.edges.filter((e) => !e.tunnel && !e.bridge && e.length > 260);
    const startPath = (allowTunnel: boolean): Path => {
      const edge = drivable[Math.floor(this.random() * drivable.length)]!;
      return { steps: [{ edge: edge.id, dir: this.random() < 0.5 ? 1 : -1 }], allowTunnel };
    };
    const convoyPaths = { spoof_convoy: startPath(false), tunnel_convoy: startPath(false) };

    this.cars = HERO_FLEET.map((spec, i) => {
      const ev = spec.powertrain === "EV";
      const role: Role =
        i === 0
          ? "driver"
          : i <= 5
            ? "spoof_convoy"
            : i <= 10
              ? "tunnel_convoy"
              : ev && i >= 58
                ? "charger"
                : "free";
      const convoy = role === "spoof_convoy" || role === "tunnel_convoy";
      const path = convoy ? convoyPaths[role] : startPath(role === "free");
      const convoyIndex = role === "spoof_convoy" ? i - 1 : i - 6;
      const length = this.network.edges[path.steps[0]!.edge]!.length;
      const parked = role === "charger";
      const car: Car = {
        spec,
        role,
        path,
        step: 0,
        s: convoy ? 200 - convoyIndex * 34 : length * (0.15 + this.random() * 0.6),
        speed: parked ? 0 : 9,
        accel: 0,
        heading: 0,
        x: 0,
        y: 0,
        gear: parked ? "P" : "D",
        parkRequested: parked,
        pulledOver: parked,
        stoppedFor: 0,
        emergencyUntil: 0,
        cautionUntil: 0,
        signalNode: null,
        exporting: parked && i % 4 === 0,
        chargeKw: 0,
        rpm: 900,
        steeringDeg: 0,
        coolantTempC: ev ? 42 : 90,
        batteryTempC: ev ? 30 + this.random() * 3 : 25,
        socPct: parked ? 35 + this.random() * 40 : 55 + this.random() * 40,
        odometerKm: role === "driver" ? 41_280 : 4000 + Math.floor(this.random() * 110_000),
        wear:
          role === "driver"
            ? { brakePads: 0.38, tyres: 0.42, battery: 0.14, coolingValve: HEALTHY_VALVE_WEAR }
            : {
                brakePads: 0.1 + this.random() * 0.5,
                tyres: 0.1 + this.random() * 0.5,
                battery: 0.05 + this.random() * 0.3,
                coolingValve: 0.1 + this.random() * 0.25,
              },
        dtcs: [],
        attackFor: null,
        driftFrom: null,
        quarantined: false,
        peerAlerts: 0,
        flashing: false,
        firmware: BASE_FIRMWARE,
        serviceBooked: false,
        sequence: 0,
        nextHeartbeat: this.random() * (HEARTBEAT_INTERVAL_MS / 1000),
        buffer: { records: 0, bytes: 0 },
        pendingHazard: null,
        hazardSeen: null,
        uds: [],
        prevWave: { rpm: 900, steeringDeg: 0, wheel: 0 },
      };
      this.place(car);
      return car;
    });
    this.byId = new Map(this.cars.map((c) => [c.spec.id, c]));
  }

  private reset() {
    this.random = createRandom(9001);
    this.timeS = 0;
    this.hazards = [];
    this.scenario = null;
    this.rollout = null;
    this.nextFaultAt = 5;
    this.nextHazardAt = 9;
    this.bytesPerSec = 0;
    this.wave = [];
    this.build();
    this.event("info", null, "Simulation reset");
  }

  // --- Commands ------------------------------------------------------------

  command(command: SimCommand) {
    switch (command.type) {
      case "watch":
        if (this.watched === command.vehicleId) break;
        this.watched = command.vehicleId;
        this.wave = [];
        break;
      case "scenario":
        this.startScenario(command.scenario);
        break;
      case "inject": {
        const car = this.byId.get(command.vehicleId);
        if (car) this.inject(car, command.dtc);
        break;
      }
      case "safe_stop": {
        const car = this.byId.get(command.vehicleId);
        if (!car || car.parkRequested) break;
        car.parkRequested = true;
        this.event("info", car, "Safe stop requested. Pulling over.");
        break;
      }
      case "resume": {
        const car = this.byId.get(command.vehicleId);
        if (!car || car.role === "charger") break;
        if (car.flashing) this.event("ota", car, "Update in progress. Vehicle must stay in Park.");
        else this.release(car);
        break;
      }
      case "ota_refused": {
        const car = this.byId.get(command.vehicleId);
        if (car) this.refuseFlash(car);
        break;
      }
      case "ota_start":
        this.startRollout(command);
        break;
      case "ota_promote": {
        const rollout = this.rollout;
        if (rollout?.id !== command.rolloutId || rollout.stage !== "verifying") break;
        rollout.stage = "promoted";
        rollout.elapsed = 0;
        rollout.targeted = rollout.zoneFleet;
        this.event("ota", null, "Canary healthy. Promoting to 100% of the zone.");
        this.completeStep("can_spoof", "canary");
        break;
      }
      case "ota_rollback": {
        const rollout = this.rollout;
        if (rollout?.id !== command.rolloutId) break;
        rollout.stage = "rolled_back";
        rollout.updated = 0;
        const car = this.byId.get(rollout.vehicleId);
        if (car) {
          car.firmware = BASE_FIRMWARE;
          car.flashing = false;
        }
        this.event("ota", car ?? null, `Rollout rolled back. ${command.reason}`);
        break;
      }
      case "service_booked": {
        const car = this.byId.get(command.vehicleId);
        if (!car) break;
        car.serviceBooked = true;
        this.event("service", car, `Service booked for ${command.dtc}`);
        if (command.dtc === "P0118" && car.role === "driver")
          this.completeStep("cooling_drift", "booked");
        break;
      }
      case "service_completed": {
        const car = this.byId.get(command.vehicleId);
        if (!car) break;
        car.serviceBooked = false;
        this.clearFault(car, command.dtc);
        this.event("service", car, `Repair completed, ${command.dtc} cleared`);
        if (command.dtc === "P0118" && car.role === "driver")
          this.completeStep("cooling_drift", "serviced");
        break;
      }
      case "restore":
        this.restore(command);
        break;
      case "speed":
        // Handled by the worker loop, which decides how many steps to run per tick.
        break;
      case "reset":
        this.reset();
        break;
    }
  }

  /** Re-applies what the database remembers about this demo session after a page reload. */
  private restore({ hazards, patched, faults }: Extract<SimCommand, { type: "restore" }>) {
    for (const hazard of hazards)
      if (!this.hazards.some((h) => h.id === hazard.id)) this.hazards.push(hazard);
    for (const { vehicleId, version } of patched) {
      const car = this.byId.get(vehicleId);
      if (car) car.firmware = version;
    }
    for (const { vehicleId, dtc, scheduled } of faults) {
      const car = this.byId.get(vehicleId);
      if (!car || car.dtcs.includes(dtc)) continue;
      car.dtcs.push(dtc);
      car.serviceBooked ||= scheduled;
      car.uds.push(...readDtcExchange(car.dtcs, this.timeS * 1000));
      if (dtc === "P0118") {
        car.wear.coolingValve = FAILED_VALVE_WEAR;
        car.driftFrom = this.timeS - 60;
      }
      if (dtc === "U0100") {
        car.attackFor = 60;
        car.quarantined = true;
      }
    }
  }

  private startScenario(id: ScenarioId) {
    if (id === "can_spoof") {
      const car = this.leader("spoof_convoy");
      this.heal(car);
      this.rollout = null;
      this.begin(id, car);
      car.attackFor = 0;
      this.event("security", car, "Unknown node is injecting 0x0C0 frames on the powertrain bus");
      this.completeStep(id, "flood");
    } else if (id === "cooling_drift") {
      const car = this.leader("driver");
      this.heal(car);
      car.wear.coolingValve = HEALTHY_VALVE_WEAR;
      this.begin(id, car);
      this.inject(car, "P0118");
      this.completeStep(id, "drift");
    } else {
      this.stageTunnelConvoy();
    }
  }

  private stageTunnelConvoy() {
    const convoy = this.cars.filter((c) => c.role === "tunnel_convoy");
    const path: Path = {
      steps: this.network.tunnelRoute.map((edge) => ({ edge, dir: 1 })),
      allowTunnel: false,
    };
    const onRoute = new Set(this.network.tunnelRoute);
    // Clear the route first so the convoy never lands on top of another car. Cars that share a
    // path move together, which keeps the other convoy intact.
    const inTheWay = new Set(
      this.cars
        .filter(
          (c) =>
            c.role !== "tunnel_convoy" &&
            !c.pulledOver &&
            this.dirOf(c) === 1 &&
            onRoute.has(this.edgeOf(c).id),
        )
        .map((c) => c.path),
    );
    for (const old of inTheWay) {
      const moved: Path = { steps: [this.longestQuietEdge()], allowTunnel: old.allowTunnel };
      this.cars
        .filter((c) => c.path === old)
        .forEach((car, i) => {
          car.path = moved;
          car.step = 0;
          car.s = 200 - i * 34;
          this.place(car);
        });
    }

    const approach = this.network.edges[path.steps[0]!.edge]!;
    convoy.forEach((car, i) => {
      this.heal(car);
      car.path = path;
      car.step = 0;
      car.s = approach.length - 230 - i * 34;
      car.speed = 17;
      car.buffer = { records: 0, bytes: 0 };
      car.pendingHazard = null;
      car.emergencyUntil = 0;
      car.cautionUntil = 0;
      this.place(car);
    });
    this.tunnelMinGap = Infinity;
    this.begin("tunnel", convoy[0]!);
    this.completeStep("tunnel", "approach");
    this.event("info", convoy[0]!, "Convoy of five staged at the river tunnel");
  }

  private leader = (role: Role) => this.cars.find((c) => c.role === role)!;

  private begin(id: ScenarioId, car: Car) {
    this.scenario = { id, vehicleId: car.spec.id, done: [] };
    this.emit({ type: "scenario_started", scenario: id, vehicleId: car.spec.id });
  }

  private completeStep(id: ScenarioId, step: string) {
    if (this.scenario?.id === id && !this.scenario.done.includes(step))
      this.scenario.done.push(step);
  }

  private longestQuietEdge(): PathStep {
    const used = new Set(this.cars.map((c) => this.edgeOf(c).id));
    const edge = this.network.edges
      .filter((e) => !e.tunnel && !used.has(e.id))
      .reduce((a, b) => (a.length > b.length ? a : b));
    return { edge: edge.id, dir: 1 };
  }

  /** Puts a car back into a known-good state before a scenario starts on it. */
  private heal(car: Car) {
    for (const dtc of [...car.dtcs]) this.clearFault(car, dtc);
    car.attackFor = null;
    car.driftFrom = null;
    car.quarantined = false;
    car.flashing = false;
    car.serviceBooked = false;
    car.firmware = BASE_FIRMWARE;
    car.uds = [];
    if (car.role !== "charger") this.release(car);
  }

  private release(car: Car) {
    if (!car.parkRequested) return;
    car.parkRequested = false;
    car.pulledOver = false;
    car.stoppedFor = 0;
    car.gear = "D";
    this.event("info", car, "Vehicle released and back in Drive");
  }

  private inject(car: Car, dtc: DtcCode) {
    if (car.dtcs.includes(dtc) || !DTC_CATALOG[dtc].powertrains.includes(car.spec.powertrain))
      return;
    if (dtc === "P0118") car.driftFrom ??= this.timeS;
    else if (dtc === "U0100") car.attackFor ??= 0;
    else this.storeFault(car, dtc);
  }

  private storeFault(car: Car, dtc: DtcCode) {
    car.dtcs.push(dtc);
    car.uds.push(...readDtcExchange(car.dtcs, this.timeS * 1000));
    this.emit({
      type: "incident",
      incident: {
        id: crypto.randomUUID(),
        vehicleId: car.spec.id,
        dtc,
        severity: DTC_CATALOG[dtc].severity,
        cell: pointToCell(car, H3_RES.street),
        district: pointToCell(car, H3_RES.district),
        timeS: this.timeS,
        speedKph: car.speed * 3.6,
        busLoadPct: this.bus(car).loadPct,
      },
    });
  }

  private clearFault(car: Car, dtc: DtcCode) {
    if (dtc === "P0118") {
      car.driftFrom = null;
      car.wear.coolingValve = 0.02;
    }
    if (!car.dtcs.includes(dtc)) return;
    car.dtcs = car.dtcs.filter((d) => d !== dtc);
    this.emit({ type: "incident_resolved", vehicleId: car.spec.id, dtc });
  }

  private refuseFlash(car: Car) {
    car.uds.push(...refusedFlashExchange(this.timeS * 1000));
    this.event("ota", car, "Update refused: NRC 0x22, vehicle is not in Park");
    if (this.scenario?.vehicleId === car.spec.id) this.completeStep("can_spoof", "refused");
  }

  private startRollout(c: Extract<SimCommand, { type: "ota_start" }>) {
    const car = this.byId.get(c.vehicleId);
    if (!car) return;
    // The ECU applies the interlock itself, in case the car moved after the API approved.
    if (!checkFlashSafeState({ gear: car.gear, speedKph: car.speed * 3.6 }).safe) {
      this.refuseFlash(car);
      return;
    }
    car.flashing = true;
    car.uds.push(...acceptedFlashExchange(this.timeS * 1000));
    this.rollout = {
      id: c.rolloutId,
      vehicleId: c.vehicleId,
      district: c.district,
      zoneFleet: c.zoneFleet,
      version: c.version,
      stage: "canary",
      targeted: canarySize(c.zoneFleet),
      updated: 0,
      elapsed: 0,
    };
    this.event("ota", car, `Canary rollout of ${c.version} started on 5% of the zone`);
  }

  // --- Stepping ------------------------------------------------------------

  step() {
    this.timeS += STEP_S;
    this.spawnBackgroundActivity();
    const lanes = this.indexLanes();
    for (const car of this.cars) this.plan(car, lanes);
    for (const car of this.cars) {
      this.move(car);
      this.updatePhysics(car);
      this.updateFaults(car);
      this.updateTelemetry(car);
    }
    this.updateTunnelScenario();
    this.updateRollout();
    this.sampleWave();
  }

  private edgeOf(car: Car): RoadEdge {
    return this.network.edges[car.path.steps[car.step]!.edge]!;
  }
  private dirOf(car: Car) {
    return car.path.steps[car.step]!.dir;
  }

  private place(car: Car) {
    const p = pointOnEdge(this.edgeOf(car), car.s, this.dirOf(car));
    car.x = p.x;
    car.y = p.y;
    car.heading = p.heading;
  }

  private indexLanes() {
    const lanes = new Map<string, Car[]>();
    for (const car of this.cars) {
      if (car.pulledOver) continue;
      const { edge, dir } = car.path.steps[car.step]!;
      const key = `${edge}:${dir}`;
      const lane = lanes.get(key);
      if (lane) lane.push(car);
      else lanes.set(key, [car]);
    }
    return lanes;
  }

  /** The road after the current one, chosen once and then shared by the whole path. */
  private nextStep(car: Car): PathStep {
    const known = car.path.steps[car.step + 1];
    if (known) return known;
    const current = car.path.steps[car.step]!;
    const edge = this.network.edges[current.edge]!;
    const nodeId = current.dir === 1 ? edge.b : edge.a;
    const heading = pointOnEdge(edge, edge.length, current.dir).heading;
    const options = this.network.nodes[nodeId]!.edges.filter(
      (id) => id !== edge.id && (car.path.allowTunnel || !this.network.edges[id]!.tunnel),
    ).map((id) => {
      const next = this.network.edges[id]!;
      const dir: 1 | -1 = next.a === nodeId ? 1 : -1;
      const turn = Math.abs(angleDiff(pointOnEdge(next, 0, dir).heading, heading));
      const importance = next.class === "arterial" ? 1.6 : next.class === "primary" ? 1.3 : 1;
      return { step: { edge: id, dir }, weight: importance * Math.exp(-turn * 0.9) };
    });
    // With nowhere else to go, turn around.
    let chosen: PathStep = { edge: edge.id, dir: current.dir === 1 ? -1 : 1 };
    let pick = this.random() * options.reduce((a, o) => a + o.weight, 0);
    for (const o of options) {
      chosen = o.step;
      pick -= o.weight;
      if (pick <= 0) break;
    }
    car.path.steps.push(chosen);
    return chosen;
  }

  private plan(car: Car, lanes: Map<string, Car[]>) {
    car.signalNode = null;
    if (car.pulledOver) {
      car.accel = 0;
      return;
    }
    const step = car.path.steps[car.step]!;
    const edge = this.network.edges[step.edge]!;
    const next = this.nextStep(car);
    const toEnd = edge.length - car.s;

    let gap = Infinity;
    let leadSpeed = 0;
    const consider = (other: Car, distance: number) => {
      if (other !== car && distance > 0 && distance - CAR_LENGTH_M < gap) {
        gap = distance - CAR_LENGTH_M;
        leadSpeed = other.speed;
      }
    };
    for (const other of lanes.get(`${step.edge}:${step.dir}`) ?? []) consider(other, other.s - car.s);
    if (gap === Infinity)
      for (const other of lanes.get(`${next.edge}:${next.dir}`) ?? [])
        consider(other, toEnd + other.s);

    const endHeading = pointOnEdge(edge, edge.length, step.dir).heading;
    const nextEdge = this.network.edges[next.edge]!;
    const turn = Math.abs(angleDiff(pointOnEdge(nextEdge, 0, next.dir).heading, endHeading));
    const cornerSpeed = turn < 0.35 ? nextEdge.limitMps : Math.max(5, 15 - turn * 7);
    let target = Math.min(edge.limitMps, Math.sqrt(cornerSpeed ** 2 + 2 * 1.8 * toEnd));
    if (this.timeS < car.cautionUntil) target = Math.min(target, 6);

    const hazard = this.hazardAhead(car);
    if (hazard) {
      target = Math.min(target, edge.limitMps * 0.6);
      if (car.hazardSeen !== hazard.id) {
        car.hazardSeen = hazard.id;
        if (car.spec.id === this.watched && hazard.reportedBy !== car.spec.id)
          this.event("v2n", car, `Slowing for ${HAZARD_LABEL[hazard.kind].toLowerCase()} ahead`);
      }
    }

    let accel = idm(car.speed, target, gap, leadSpeed);

    const nodeId = step.dir === 1 ? edge.b : edge.a;
    if (this.network.nodes[nodeId]!.signal && toEnd < 260) {
      const light = signalFor(this.network, nodeId, endHeading, this.timeS);
      const canStop = toEnd > car.speed ** 2 / (2 * 4.5);
      if (!light.green && canStop) {
        car.signalNode = nodeId;
        // Green-light speed advice: arrive as it changes rather than stopping.
        const advised = toEnd / Math.max(0.5, light.secondsToChange);
        accel = Math.min(
          accel,
          advised > 4.5 && advised < target
            ? idm(car.speed, advised, Infinity, 0)
            : idm(car.speed, target, toEnd + 2, 0),
        );
      }
    }

    if (car.parkRequested && !edge.tunnel && !edge.bridge) accel = Math.min(accel, -2.8);
    if (this.timeS < car.emergencyUntil) accel = -7.5;
    car.accel = clamp(accel, -8, 2.4);
  }

  private hazardAhead(car: Car) {
    return this.hazards.find((h) => {
      const p = fromLatLng(h.lat, h.lng);
      const dx = p.x - car.x;
      const dy = p.y - car.y;
      return (
        Math.hypot(dx, dy) < 180 && dx * Math.cos(car.heading) + dy * Math.sin(car.heading) > 0
      );
    });
  }

  private move(car: Car) {
    const before = car.speed;
    car.speed = Math.max(0, car.speed + car.accel * STEP_S);
    if (car.speed < 0.05 && car.accel <= 0) car.speed = 0;
    const distance = ((before + car.speed) / 2) * STEP_S;
    car.s += distance;
    car.odometerKm += distance / 1000;
    let edge = this.edgeOf(car);
    while (car.s >= edge.length) {
      car.s -= edge.length;
      this.nextStep(car);
      car.step++;
      edge = this.edgeOf(car);
    }
    const previousHeading = car.heading;
    this.place(car);
    if (car.speed > 1) {
      const yawRate = angleDiff(car.heading, previousHeading) / STEP_S;
      const steer = Math.atan((2.9 * yawRate) / car.speed) * 15 * (180 / Math.PI);
      car.steeringDeg += (clamp(steer, -420, 420) - car.steeringDeg) * 0.35;
    } else car.steeringDeg *= 0.8;

    if (car.parkRequested && car.speed === 0 && !edge.tunnel && !edge.bridge) car.pulledOver = true;
    if (car.pulledOver && car.gear !== "P") {
      car.stoppedFor += STEP_S;
      if (car.stoppedFor >= 0.8) {
        car.gear = "P";
        this.event("info", car, "Vehicle is in Park (P). Safe state confirmed.");
        if (this.scenario?.vehicleId === car.spec.id) this.completeStep("can_spoof", "parked");
      }
    }
  }

  private updatePhysics(car: Car) {
    const kph = car.speed * 3.6;
    const ev = car.spec.powertrain === "EV";
    const jitter = (this.random() - 0.5) * 2;
    if (ev) car.rpm = Math.max(0, kph * 76 + (kph > 0 ? jitter * 25 : 0));
    else {
      const overGear = kph - (this.ratio(car) - 1) * 17;
      const drive = kph < 1 ? 780 : Math.max(780, 1150 + overGear * 85 + car.accel * 140);
      car.rpm = Math.max(0, drive + jitter * (car.dtcs.includes("P0302") ? 320 : 18));
    }
    const heatFromValve = Math.max(0, car.wear.coolingValve - 0.35) * 60;
    const coolantTarget = (ev ? 42 : 90) + heatFromValve + kph * 0.04;
    car.coolantTempC += (coolantTarget - car.coolantTempC) * (STEP_S / 6);

    if (car.role === "charger") {
      if (car.socPct >= 88) car.exporting = true;
      if (car.socPct <= 40) car.exporting = false;
      const wanted = car.exporting ? -42 : thermalChargeLimitKw(car.batteryTempC);
      car.chargeKw += (wanted - car.chargeKw) * (STEP_S / 3);
      car.socPct += ((car.chargeKw * STEP_S) / 3600 / BATTERY_KWH) * 100;
      const heat = 22 + Math.abs(car.chargeKw) * 0.27;
      car.batteryTempC += (heat - car.batteryTempC) * (STEP_S / 25);
    } else if (ev) {
      const target = 30 + heatFromValve * 0.55 + Math.abs(car.accel) * 1.2;
      car.batteryTempC += (target - car.batteryTempC) * (STEP_S / 8);
      car.socPct = Math.max(12, car.socPct - car.speed * STEP_S * 2.4e-4);
    }
  }

  private updateFaults(car: Car) {
    if (car.driftFrom !== null) {
      const progress = Math.min(1, (this.timeS - car.driftFrom) / 8);
      car.wear.coolingValve = Math.max(
        car.wear.coolingValve,
        HEALTHY_VALVE_WEAR + progress * (FAILED_VALVE_WEAR - HEALTHY_VALVE_WEAR),
      );
      if (car.wear.coolingValve > 0.82 && !car.dtcs.includes("P0118")) {
        this.storeFault(car, "P0118");
        if (car.role === "driver") this.completeStep("cooling_drift", "fault");
      }
    }
    if (car.attackFor !== null) {
      car.attackFor += STEP_S;
      if (!car.dtcs.includes("U0100") && this.bus(car).loadPct > GATEWAY_FLOOD_LOAD_PCT) {
        this.storeFault(car, "U0100");
        car.quarantined = true;
        const peers = this.peersOf(car);
        for (const peer of peers) peer.peerAlerts++;
        this.event("security", car, "Gateway firewall is rejecting spoofed 0x0C0 frames");
        this.event(
          "v2v",
          car,
          `Quarantine broadcast: ${peers.length} nearby ${peers.length === 1 ? "car ignores" : "cars ignore"} its messages`,
        );
        if (this.scenario?.vehicleId === car.spec.id) this.completeStep("can_spoof", "quarantine");
      }
    }
  }

  private updateTelemetry(car: Car) {
    let bytes = 0;
    let records = 0;
    if (this.timeS >= car.nextHeartbeat) {
      car.nextHeartbeat = this.timeS + HEARTBEAT_INTERVAL_MS / 1000;
      bytes += this.heartbeat(car).byteLength;
      records++;
    }
    if (this.isStreaming(car)) {
      bytes += streamBatchBytes(Math.round(busStats().framesPerSec * STEP_S));
      records++;
    }
    if (this.edgeOf(car).tunnel) {
      car.buffer.records += records;
      car.buffer.bytes += bytes;
      return;
    }
    if (car.buffer.records > 0) {
      const { records: n, bytes: size } = car.buffer;
      bytes += size;
      car.buffer = { records: 0, bytes: 0 };
      if (car.role === "tunnel_convoy" || car.spec.id === this.watched)
        this.event(
          "v2n",
          car,
          `Back online. Synced ${n} buffered records (${(size / 1024).toFixed(1)} KB)`,
        );
    }
    if (car.pendingHazard) {
      this.publishHazard(car.pendingHazard);
      car.pendingHazard = null;
    }
    // Three-second moving average, decayed once per step in spawnBackgroundActivity.
    this.bytesPerSec += bytes / 3;
  }

  private heartbeat(car: Car) {
    const [lat, lng] = toLatLng(car);
    const ecuHealthyMask = ECU_IDS.reduce(
      (mask, ecu, i) =>
        car.dtcs.some((d) => DTC_CATALOG[d].ecu === ecu) ? mask : mask | (1 << i),
      0,
    );
    return encodeHeartbeat({
      vin: car.spec.vin,
      sequence: car.sequence++,
      epochMs: this.timeS * 1000,
      lat,
      lng,
      speedKph: car.speed * 3.6,
      headingDeg: (((90 - (car.heading * 180) / Math.PI) % 360) + 360) % 360,
      gear: car.gear,
      socPct: car.socPct,
      busLoadPct: this.bus(car).loadPct,
      coolantTempC: car.coolantTempC,
      batteryTempC: car.batteryTempC,
      odometerKm: car.odometerKm,
      firmware: car.firmware,
      ecuHealthyMask,
      dtcCount: car.dtcs.length,
      wear: car.wear,
      cell: pointToCell(car, H3_RES.street),
    });
  }

  private spawnBackgroundActivity() {
    this.bytesPerSec *= 1 - STEP_S / 3;
    const free = this.cars.filter((c) => c.role === "free");

    if (this.timeS >= this.nextFaultAt) {
      this.nextFaultAt = this.timeS + 38 + this.random() * 20;
      const healthy = free.filter((c) => c.dtcs.length === 0);
      const car = healthy[Math.floor(this.random() * healthy.length)];
      if (car && free.length - healthy.length < MAX_OPEN_FAULTS) {
        const codes = (["P0171", "P0302", "C0035"] as const).filter((d) =>
          DTC_CATALOG[d].powertrains.includes(car.spec.powertrain),
        );
        this.storeFault(car, codes[Math.floor(this.random() * codes.length)]!);
      }
    }

    if (this.timeS >= this.nextHazardAt) {
      this.nextHazardAt = this.timeS + 30 + this.random() * 25;
      const online = free.filter((c) => !this.edgeOf(c).tunnel);
      const reporter = online[Math.floor(this.random() * online.length)];
      if (!reporter || this.hazards.length >= 7) return;
      // The first one lands on the driver's route, so the companion app has one to warn about.
      const first = !this.hazards.some((h) => h.kind === "black_ice");
      const ahead = this.nextStep(this.byId.get(DRIVER_VEHICLE_ID)!);
      const at = first ? pointOnEdge(this.network.edges[ahead.edge]!, 160, ahead.dir) : reporter;
      this.publishHazard(this.makeHazard(first ? "black_ice" : "pothole", at, reporter));
    }
  }

  private makeHazard(kind: Hazard["kind"], at: { x: number; y: number }, car: Car): Hazard {
    const [lat, lng] = toLatLng(at);
    return {
      id: crypto.randomUUID(),
      kind,
      cell: pointToCell(at, H3_RES.street),
      lat,
      lng,
      reportedBy: car.spec.id,
    };
  }

  private publishHazard(hazard: Hazard) {
    if (this.hazards.some((h) => h.cell === hazard.cell && h.kind === hazard.kind)) return;
    this.hazards.push(hazard);
    this.emit({ type: "hazard", hazard });
    this.event(
      "v2n",
      this.byId.get(hazard.reportedBy) ?? null,
      `${HAZARD_LABEL[hazard.kind]} saved to cloud hazard memory`,
    );
  }

  private updateTunnelScenario() {
    if (this.scenario?.id !== "tunnel") return;
    const done = new Set(this.scenario.done);
    if (done.has("synced")) return;
    const convoy = this.cars.filter((c) => c.role === "tunnel_convoy");
    const lead = convoy[0]!;

    for (let i = 1; i < convoy.length; i++) {
      const front = convoy[i - 1]!;
      const back = convoy[i]!;
      const gap = Math.hypot(front.x - back.x, front.y - back.y) - CAR_LENGTH_M;
      this.tunnelMinGap = Math.min(this.tunnelMinGap, gap);
    }

    const tunnel = this.network.edges[this.network.tunnelEdge]!;
    const leadInside = this.edgeOf(lead).tunnel;
    if (leadInside && !done.has("offline")) {
      this.completeStep("tunnel", "offline");
      this.event("v2n", lead, "Cellular link lost in tunnel. Buffering logs on board.");
    }
    if (leadInside && !done.has("brake") && lead.s > tunnel.length * 0.5) {
      this.completeStep("tunnel", "brake");
      lead.emergencyUntil = this.timeS + 6;
      const trailing = this.peersOf(lead).filter((c) => c.role === "tunnel_convoy");
      for (const car of trailing) {
        car.cautionUntil = this.timeS + 7;
        car.peerAlerts++;
      }
      lead.pendingHazard = this.makeHazard("debris", lead, lead);
      this.event("v2v", lead, `Emergency brake sent directly to ${trailing.length} trailing cars`);
    }
    if (
      done.has("brake") &&
      !done.has("warned") &&
      lead.speed === 0 &&
      convoy.every((c) => c.speed < 6.5)
    ) {
      this.completeStep("tunnel", "warned");
      this.event(
        "v2v",
        lead,
        `No collision, with no cloud link. Closest gap ${this.tunnelMinGap.toFixed(0)} m`,
      );
    }
    if (done.has("warned") && convoy.every((c) => c.step >= 2 && c.buffer.records === 0))
      this.completeStep("tunnel", "synced");
  }

  private updateRollout() {
    const r = this.rollout;
    if (!r || (r.stage !== "canary" && r.stage !== "promoted")) return;
    r.elapsed += STEP_S;
    const car = this.byId.get(r.vehicleId)!;
    if (r.stage === "canary") {
      const k = Math.min(1, r.elapsed / CANARY_S);
      r.updated = Math.round(r.targeted * k);
      if (car.flashing && k >= 0.5) {
        car.flashing = false;
        car.firmware = r.version;
        car.attackFor = null;
        car.quarantined = false;
        car.uds.push(...completedFlashExchange(this.timeS * 1000));
        this.clearFault(car, "U0100");
        this.event("ota", car, `Running ${r.version}. Bus load normal, trust restored.`);
      }
      if (k < 1) return;
      r.stage = "verifying";
      this.emit({
        type: "canary_reported",
        rolloutId: r.id,
        health: {
          sampled: r.targeted,
          failed: Math.floor(r.targeted * 0.002),
          meanBusLoadPct: busStats().loadPct,
        },
      });
      return;
    }
    const k = Math.min(1, r.elapsed / PROMOTION_S);
    const canaries = canarySize(r.zoneFleet);
    r.updated = Math.round(canaries + (r.zoneFleet - canaries) * k);
    if (k < 1) return;
    r.stage = "complete";
    for (const hero of this.cars)
      if (hero.gear === "P" && pointToCell(hero, H3_RES.district) === r.district)
        hero.firmware = r.version;
    this.event("ota", null, `Zone rollout of ${r.version} complete`);
    this.completeStep("can_spoof", "promoted");
  }

  // --- Reading state -------------------------------------------------------

  private event(kind: SimEventKind, car: Car | null, text: string) {
    this.emit({
      type: "event",
      event: {
        id: ++this.eventId,
        timeS: this.timeS,
        kind,
        vehicleId: car?.spec.id ?? null,
        text,
      },
    });
  }

  private ratio = (car: Car) => clamp(Math.floor((car.speed * 3.6) / 17) + 1, 1, 8);

  private bus(car: Car) {
    const flood = car.attackFor === null ? 0 : FLOOD_FPS * Math.min(1, car.attackFor / 2);
    return { ...busStats(flood), flood };
  }

  private isStreaming = (car: Car) =>
    car.dtcs.length > 0 ||
    car.driftFrom !== null ||
    car.attackFor !== null ||
    car.spec.id === this.watched;

  private peersOf = (car: Car) =>
    this.cars.filter((o) => o !== car && Math.hypot(o.x - car.x, o.y - car.y) <= V2V_RANGE_M);

  private status(car: Car): VehicleStatus {
    if (car.quarantined || car.dtcs.some((d) => DTC_CATALOG[d].severity === "critical"))
      return "critical";
    return car.dtcs.length > 0 ? "warning" : "healthy";
  }

  private links(): V2xLink[] {
    const links: V2xLink[] = [];
    const at = (c: { x: number; y: number }) => ({ x: c.x, y: c.y });
    for (let i = 0; i < this.cars.length; i++) {
      const a = this.cars[i]!;
      if (a.signalNode !== null) {
        const node = this.network.nodes[a.signalNode]!;
        links.push({
          kind: "v2i",
          from: at(node),
          to: at(a),
          fromId: `signal-${node.id}`,
          toId: a.spec.id,
        });
      }
      for (let j = i + 1; j < this.cars.length; j++) {
        const b = this.cars[j]!;
        if (Math.hypot(a.x - b.x, a.y - b.y) > V2V_RANGE_M) continue;
        const braking = this.timeS < a.emergencyUntil || this.timeS < b.emergencyUntil;
        links.push({
          kind: a.quarantined || b.quarantined ? "v2v_quarantine" : braking ? "v2v_alert" : "v2v",
          from: at(a),
          to: at(b),
          fromId: a.spec.id,
          toId: b.spec.id,
        });
      }
    }
    return links;
  }

  private signals(car: Car): BusSignals {
    const kph = car.speed * 3.6;
    const absEnabled = !car.dtcs.includes("C0035");
    return {
      powertrain: car.spec.powertrain,
      rpm: car.rpm,
      loadPct: clamp(14 + Math.max(0, car.accel) * 26 + kph * 0.2, 0, 100),
      torqueNm: car.accel * 130 + kph * 0.6,
      steeringDeg: car.steeringDeg,
      wheelKph: [absEnabled ? kph * 0.998 : null, kph * 1.002, kph, kph],
      gear: car.gear,
      ratio: this.ratio(car),
      brakePct: clamp(-car.accel * 14, 0, 100),
      batteryTempC: car.batteryTempC,
      socPct: car.socPct,
      coolantTempC: car.coolantTempC,
      valvePositionPct: (1 - car.wear.coolingValve) * 100,
      absEnabled,
    };
  }

  private sampleWave() {
    const car = this.watched ? this.byId.get(this.watched) : undefined;
    if (!car) return;
    const wheel = car.speed * 3.6;
    const { loadPct, flood } = this.bus(car);
    const n = 8;
    for (let i = 1; i <= n; i++) {
      const k = i / n;
      const mix = (a: number, b: number) => a + (b - a) * k;
      const spoofed = flood > 0 && this.random() < (flood / FLOOD_FPS) * 0.45;
      this.wave.push({
        t: this.timeS - STEP_S + STEP_S * k,
        rpm: spoofed ? 7600 + this.random() * 1400 : mix(car.prevWave.rpm, car.rpm),
        steeringDeg: mix(car.prevWave.steeringDeg, car.steeringDeg),
        wheelFl: car.dtcs.includes("C0035") ? null : mix(car.prevWave.wheel, wheel),
        busLoadPct: Math.max(0, loadPct + (this.random() - 0.5) * 2.4),
      });
    }
    car.prevWave = { rpm: car.rpm, steeringDeg: car.steeringDeg, wheel };
    // Keep 12 seconds at 40 samples a second.
    if (this.wave.length > 480) this.wave.splice(0, this.wave.length - 480);
  }

  private detail(): VehicleDetail | null {
    const car = this.watched ? this.byId.get(this.watched) : undefined;
    if (!car) return null;
    const signals = this.signals(car);
    const now = this.timeS * 1000;
    const bus = this.bus(car);

    const frames: CanFrame[] = CAN_MESSAGES.map((m) =>
      encodeFrame(
        m.id,
        signals,
        Math.max(0, now - ((m.id * 7) % m.cycleMs)),
        Math.round(now / m.cycleMs) & 15,
      ),
    );
    for (let i = 0; i < Math.ceil((bus.flood / FLOOD_FPS) * 9); i++)
      frames.push(spoofEngineFrame(Math.max(0, now - i * 11), this.random()));
    frames.sort((a, b) => b.t - a.t);

    // Only frames the gateway authenticates reach the normalised signal tree.
    const decoded: DecodedFrame = {};
    for (const frame of frames)
      if (isFrameAuthentic(frame)) Object.assign(decoded, decodeFrame(frame));
    const vss: VssSignals = {
      ...normalizeToVss(decoded, car.spec.powertrain),
      "Vehicle.Chassis.Brake.PadWear": car.wear.brakePads * 100,
    };
    if (car.uds.length > 40) car.uds.splice(0, car.uds.length - 40);

    return {
      id: car.spec.id,
      vss,
      ecus: ECU_IDS.map((id) => {
        const severities = car.dtcs
          .filter((d) => DTC_CATALOG[d].ecu === id)
          .map((d) => DTC_CATALOG[d].severity);
        if (severities.includes("critical")) return { id, state: "fault" };
        const drifting = id === "ECM" && car.driftFrom !== null;
        return { id, state: severities.length > 0 || drifting ? "degraded" : "ok" };
      }),
      frames,
      wave: [...this.wave],
      uds: [...car.uds],
      wear: { ...car.wear },
      odometerKm: car.odometerKm,
      framesPerSec: bus.framesPerSec,
      blockedFramesPerSec: car.quarantined ? Math.round(bus.flood) : 0,
      v2vPeers: this.peersOf(car).length,
      peerAlerts: car.peerAlerts,
      service: car.serviceBooked ? "booked" : "none",
      district: pointToCell(car, H3_RES.district),
      cell: pointToCell(car, H3_RES.street),
    };
  }

  snapshot(): Snapshot {
    const vehicles = this.cars.map<VehicleState>((car) => {
      const { tunnel } = this.edgeOf(car);
      return {
        id: car.spec.id,
        x: car.x,
        y: car.y,
        heading: car.heading,
        speedKph: car.speed * 3.6,
        gear: car.gear,
        status: this.status(car),
        dtcs: [...car.dtcs],
        tier: this.isStreaming(car) ? "streaming" : "heartbeat",
        quarantined: car.quarantined,
        inTunnel: tunnel,
        cloudLink: !tunnel,
        bufferedRecords: car.buffer.records,
        parkRequested: car.parkRequested,
        charging:
          car.role === "charger"
            ? { kw: car.chargeKw, limitKw: thermalChargeLimitKw(car.batteryTempC) }
            : null,
        batteryTempC: car.batteryTempC,
        busLoadPct: this.bus(car).loadPct,
        firmware: car.firmware,
      };
    });
    const r = this.rollout;
    return {
      timeS: this.timeS,
      vehicles,
      links: this.links(),
      hazards: [...this.hazards],
      detail: this.detail(),
      scenario: this.scenario ? { ...this.scenario, done: [...this.scenario.done] } : null,
      rollout: r
        ? {
            id: r.id,
            vehicleId: r.vehicleId,
            district: r.district,
            zoneFleet: r.zoneFleet,
            stage: r.stage,
            targeted: r.targeted,
            updated: r.updated,
          }
        : null,
      uplink: {
        bytesPerSec: this.bytesPerSec,
        streaming: vehicles.filter((v) => v.tier === "streaming").length,
        heartbeatBytes: HEARTBEAT_BYTES,
      },
    };
  }
}
