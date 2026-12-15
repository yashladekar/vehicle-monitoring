import {
  acceptedFlashExchange,
  type AttackKind,
  ATTACKS,
  BASE_FIRMWARE,
  type BusSignals,
  busStats,
  CAN_MESSAGES,
  type CanFrame,
  canarySize,
  checkFlashPreconditions,
  cityGeofences,
  classifyIntrusion,
  completedFlashExchange,
  decodeFrame,
  type DecodedFrame,
  detectIntrusions,
  type DiagState,
  DRIVER_VEHICLE_ID,
  DTC_CATALOG,
  type DtcCode,
  ECU_IDS,
  encodeFrame,
  encodeHeartbeat,
  fromLatLng,
  fuzzFrame,
  GATEWAY_FLOOD_LOAD_PCT,
  type Gear,
  type Geofence,
  geofenceCells,
  geofenceViolation,
  H3_RES,
  type Hazard,
  LIVE_STALE_MS,
  type LiveSample,
  HAZARD_LABEL,
  LIMP_DTCS,
  LIMP_KPH,
  type RoadIncident,
  HEARTBEAT_BYTES,
  HEARTBEAT_INTERVAL_MS,
  HERO_FLEET,
  type HeroVehicle,
  isFrameAuthentic,
  newDiagState,
  normalizeToVss,
  OTA_TARGET_VERSION,
  pointToCell,
  readDtcExchange,
  refusedFlashExchange,
  replayFrame,
  respondUds,
  spoofEngineFrame,
  streamBatchBytes,
  thermalChargeLimitKw,
  toLatLng,
  type UdsMessage,
  V2V_RANGE_M,
  type VssSignals,
  type Wear,
} from "@vehicle-monitoring/voc-core";
import { createRandom, hashString } from "@vehicle-monitoring/voc-core/random";

import {
  bendsOf,
  facesSignal,
  getNetwork,
  pointOnEdge,
  type RoadEdge,
  type RoadNetwork,
  type RoadPoint,
  stopLineM,
} from "./network";
import type {
  BlackBoxSample,
  CorridorState,
  EcallState,
  GeofenceViolation,
  RedLightViolation,
  RolloutState,
  ScenarioId,
  ScenarioState,
  SecurityAlert,
  SimCommand,
  SimEventKind,
  SimMessage,
  Snapshot,
  TelemetryMode,
  V2xLink,
  VehicleDetail,
  VehicleState,
  VehicleStatus,
  WaveSample,
} from "./protocol";
import { SCENARIO_STEPS } from "./protocol";
import { signalFor, type SignalPriority, signalPriority } from "./signals";
import {
  flyoverStage,
  junctionStage,
  laneKey,
  type PathStep,
  roadStage,
  type Stage,
} from "./staging";
import { type DriveSignals, mixSignals, TracePlayer, withTexture } from "./trace";

export const STEP_S = 0.2;
const CAR_LENGTH_M = 4.6;
/** How far past the current road cars look. Real junctions are strings of very short roads. */
const LOOKAHEAD_M = 120;
const FLOOD_FPS = ATTACKS.flood.framesPerSec;
const IDS_WINDOW_MS = 200;
/** Every car is scanned this often. The one being watched is scanned every second. */
const IDS_SWEEP_S = 2;
const BLACK_BOX_BEFORE_S = 30;
const BLACK_BOX_AFTER_S = 10;
/** Time to brake gently from arterial speed to the lowest limits, so only non-compliance counts. */
const ZONE_GRACE_S = 9;
const MAX_VIOLATIONS = 30;
const MAX_ALERTS = 30;
const CORRIDOR_AVERAGE_S = 120;
const DIAG_LOCKOUT_S = 10;
const BATTERY_KWH = 75;
const CANARY_S = 7;
const PROMOTION_S = 7;
const MAX_OPEN_FAULTS = 4;
const HEALTHY_VALVE_WEAR = 0.24;
const FAILED_VALVE_WEAR = 0.93;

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
  z: number;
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
  attackKind: AttackKind;
  /** The attack was already running when this page opened, so its start time is unknown. */
  attackRestored: boolean;
  nextIdsScan: number;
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
  diag: DiagState;
  diagLockedUntil: number;
  /** Whether the car obeys zone speed limits sent over V2N. */
  speedAssist: boolean;
  zoneLimitMps: number | null;
  zoneVisits: Map<string, { since: number; reported: boolean }>;
  history: BlackBoxSample[];
  capture: { reason: string; triggerS: number } | null;
  wearPredicted: boolean;
  /** What a staged car is about to do. */
  script: "crash" | "run_red" | { strikeAt: number; edge: number } | null;
  crash: Crash | null;
  /** A fault on its way that has not been stored yet. */
  failing: DtcCode | null;
  tyreKpa: number;
  motorTempC: number;
  /** When a wheel last hit something, for the suspension shock and slip that follow. */
  joltS: number;
  trace: TracePlayer;
  /** Gear and time left in the current shift, used while replaying traces. */
  ratio: number;
  shiftLeft: number;
  /** Smooth values now and one step ago; a trace's texture goes on top of them. */
  drive: DriveSignals;
  previousDrive: DriveSignals;
  /** Newest readings from a real car, and the wall-clock time they expire. */
  live: { sample: LiveSample; until: number } | null;
};

type Crash = {
  timeS: number;
  speedKph: number;
  lane: PathStep;
  phase: EcallState["phase"];
  /** Cars behind at the moment of impact. */
  trailing: string[];
  /** Others can get past slowly, where turning around is not allowed. */
  passable: boolean;
};

const STILL: DriveSignals = {
  speedKph: 0,
  rpm: 0,
  acceleratorPct: 0,
  brakeBar: 0,
  steeringDeg: 0,
  longitudinalG: 0,
  lateralG: 0,
};
const GRAVITY = 9.81;
const WHEELBASE_M = 2.9;
const STEERING_RATIO = 15;
/** Brake pressure, and the share of pedal travel, for each m/s² of braking. */
const BAR_PER_MPS2 = 11;
const PEDAL_PER_MPS2 = 14;
const MAX_BRAKE_BAR = 120;
/** What a driver holds the brake at while waiting. */
const HOLD_BAR = 13;
const SHIFT_S = 0.4;

/** Deceleration of an impact: well beyond the 0.8 g that marks one, and beyond any brakes. */
const CRASH_MPS2 = 28;
const CRASH_G = CRASH_MPS2 / GRAVITY;
const CRASH_MIN_MPS = 6;
/** Seconds after the impact at which each part of the emergency call happens. */
const ECALL_AT = { sent: 1.5, answered: 5, dispatched: 9, cleared: 45 } as const;
const TURN_BACK_AFTER_S = 6;
const PASS_AFTER_S = 14;
const TYRE_KPA = 230;
const LOW_TYRE_KPA = 150;
const FLAT_TYRE_KPA = 95;
const COOL_MOTOR_C = 60;
const HOT_MOTOR_C = 125;
const JOLT_G = 1.7;
const JOLT_S = 1.4;
/** Slower than this, crossing on red is creeping over the line rather than running it. */
const RED_LIGHT_MIN_MPS = 15 / 3.6;
const MAX_RED_LIGHTS = 30;

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const pedalTravel = (bar: number) => clamp((bar / BAR_PER_MPS2) * PEDAL_PER_MPS2, 0, 100);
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
  private backgroundActivity = true;
  private nextFaultAt = 5;
  private nextHazardAt = 9;
  private bytesPerSec = 0;
  private wave: WaveSample[] = [];
  private stepCount = 0;
  private geofences: Geofence[] = [];
  private zonesByCell = new Map<string, Geofence[]>();
  private violations: GeofenceViolation[] = [];
  private alerts: SecurityAlert[] = [];
  private redLights: RedLightViolation[] = [];
  /** Lanes blocked by an accident. */
  private closed = new Set<string>();
  private priorityChangedS = -Infinity;
  private breakdowns = 0;
  private corridors: CorridorState[] = [];
  private priority: SignalPriority = new Map();
  /** Closest bumper-to-bumper distance between convoy cars during the tunnel run. */
  tunnelMinGap = Infinity;

  private telemetryMode: TelemetryMode = "trace";

  constructor(
    private readonly emit: (message: SimMessage) => void,
    /** Wall clock, because a real car does not speed up with the simulation. */
    private readonly now = Date.now,
  ) {
    this.build();
    this.setGeofences([]);
    this.resetCorridors();
  }

  // --- Setup ---------------------------------------------------------------

  private build() {
    const open = this.network.edges.filter((e) => !e.tunnel && !e.bridge && !e.overlay);
    let drivable = open.filter((e) => e.length > 260);
    if (drivable.length < 12) drivable = open.sort((a, b) => b.length - a.length).slice(0, 40);
    const startPath = (allowTunnel: boolean): Path => {
      const edge = drivable[Math.floor(this.random() * drivable.length)]!;
      const dir = this.random() < 0.5 || edge.oneway ? 1 : -1;
      return { steps: [{ edge: edge.id, dir }], allowTunnel };
    };
    const { focus } = this.network;
    /** The vertex of a road closest to the user. */
    const nearFocus = (edge: RoadEdge) => {
      let best = { away: Infinity, s: 0 };
      edge.points.forEach((p, i) => {
        const away = Math.hypot(p.x - focus!.x, p.y - focus!.y);
        if (away < best.away) best = { away, s: edge.cumulative[i]! };
      });
      return best;
    };
    const home =
      focus && drivable.reduce((a, b) => (nearFocus(a).away <= nearFocus(b).away ? a : b));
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
      const atHome = role === "driver" ? home : undefined;
      const path: Path = convoy
        ? convoyPaths[role]
        : atHome
          ? { steps: [{ edge: atHome.id, dir: 1 }], allowTunnel: false }
          : startPath(role === "free");
      const convoyIndex = role === "spoof_convoy" ? i - 1 : i - 6;
      const length = this.network.edges[path.steps[0]!.edge]!.length;
      const parked = role === "charger";
      const car: Car = {
        spec,
        role,
        path,
        step: 0,
        s: convoy
          ? 200 - convoyIndex * 34
          : atHome
            ? Math.min(nearFocus(atHome).s, length * 0.8)
            : length * (0.15 + this.random() * 0.6),
        speed: parked ? 0 : 9,
        accel: 0,
        heading: 0,
        x: 0,
        y: 0,
        z: 0,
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
                // Up to just short of replacement, so the fleet always has some work coming due.
                brakePads: 0.1 + this.random() * 0.68,
                tyres: 0.1 + this.random() * 0.68,
                battery: 0.05 + this.random() * 0.3,
                coolingValve: 0.1 + this.random() * 0.25,
              },
        dtcs: [],
        attackFor: null,
        attackKind: "flood",
        attackRestored: false,
        // Staggered, so the fleet's scans are spread evenly over the steps.
        nextIdsScan: (i * STEP_S) % IDS_SWEEP_S,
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
        diag: newDiagState(),
        diagLockedUntil: 0,
        // One in five ordinary cars is too old for speed assistance, so zones have something to catch.
        speedAssist: role !== "free" || i % 5 !== 2,
        zoneLimitMps: null,
        zoneVisits: new Map(),
        history: [],
        capture: null,
        wearPredicted: false,
        script: null,
        crash: null,
        failing: null,
        tyreKpa: TYRE_KPA,
        motorTempC: COOL_MOTOR_C,
        joltS: -Infinity,
        trace: new TracePlayer(createRandom(hashString(spec.id))),
        ratio: 1,
        shiftLeft: 0,
        drive: STILL,
        previousDrive: STILL,
        live: null,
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
    this.violations = [];
    this.alerts = [];
    this.redLights = [];
    this.closed.clear();
    this.priorityChangedS = -Infinity;
    this.breakdowns = 0;
    this.build();
    this.setGeofences([]);
    this.resetCorridors();
    this.event("info", null, "Simulation reset");
  }

  private setGeofences(zones: Geofence[]) {
    this.geofences = [...cityGeofences(this.network.centre, this.network.school), ...zones];
    this.zonesByCell.clear();
    for (const zone of this.geofences)
      for (const cell of geofenceCells(zone)) {
        const list = this.zonesByCell.get(cell);
        if (list) list.push(zone);
        else this.zonesByCell.set(cell, [zone]);
      }
    const known = new Set(this.geofences.map((z) => z.id));
    this.violations = this.violations.filter((v) => known.has(v.geofenceId));
  }

  private resetCorridors() {
    this.corridors = this.network.corridors.map((c) => ({
      id: c.id,
      priority: false,
      vehicles: 0,
      waiting: 0,
      hazards: 0,
      meanKph: null,
      baselineKph: null,
    }));
    this.priority = new Map();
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
        if (!car || car.parkRequested || car.crash) break;
        if (car.live) {
          this.event("info", car, "This is a real car, so it cannot be stopped from here");
          break;
        }
        car.parkRequested = true;
        this.event("info", car, "Safe stop requested. Pulling over.");
        break;
      }
      case "resume": {
        const car = this.byId.get(command.vehicleId);
        if (!car || car.role === "charger") break;
        if (car.flashing) this.event("ota", car, "Update in progress. Vehicle must stay in Park.");
        else if (car.crash)
          this.event("info", car, "The airbags have gone off, so this car cannot drive until it is repaired");
        else this.release(car);
        break;
      }
      case "ota_refused": {
        const car = this.byId.get(command.vehicleId);
        if (car) this.refuseFlash(car, command.reason);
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
        if (LIMP_DTCS.includes(command.dtc) && this.scenario?.vehicleId === car.spec.id)
          this.completeStep("breakdown", "ticket");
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
        if (LIMP_DTCS.includes(command.dtc) && this.scenario?.vehicleId === car.spec.id)
          this.completeStep("breakdown", "serviced");
        break;
      }
      case "fault_cleared": {
        const car = this.byId.get(command.vehicleId);
        if (!car) break;
        if (command.version) car.firmware = command.version;
        if (command.dtc === "U0100" && car.attackKind === "flood") {
          car.attackFor = null;
          car.quarantined = false;
        }
        if (!car.dtcs.includes(command.dtc)) break;
        car.serviceBooked = false;
        this.clearFault(car, command.dtc);
        this.event("info", car, `${command.dtc} was cleared by someone else in this workspace`);
        break;
      }
      case "restore":
        this.restore(command);
        break;
      case "geofences":
        this.setGeofences(command.zones);
        break;
      case "corridor_priority": {
        const corridor = this.corridors.find((c) => c.id === command.corridorId);
        if (!corridor || corridor.priority === command.enabled) break;
        corridor.priority = command.enabled;
        this.priorityChangedS = this.timeS;
        corridor.baselineKph = command.enabled ? corridor.meanKph : null;
        this.priority = signalPriority(
          this.network,
          (id) => this.corridors.find((c) => c.id === id)!.priority,
        );
        const { name } = this.network.corridors.find((c) => c.id === corridor.id)!;
        this.event("v2i", null, `${name}: signal priority ${command.enabled ? "on" : "off"}`);
        break;
      }
      case "uds": {
        const car = this.byId.get(command.vehicleId);
        if (car) this.diagnose(car, command.bytes);
        break;
      }
      case "attack": {
        const car = this.byId.get(command.vehicleId);
        if (car) this.attack(car, command.kind);
        break;
      }
      case "isolate": {
        const car = this.byId.get(command.vehicleId);
        if (car && car.attackFor !== null && !car.quarantined) this.quarantine(car);
        break;
      }
      case "evict_node": {
        const car = this.byId.get(command.vehicleId);
        // A flood exploits the old firmware, so only the patch ends it.
        if (!car?.quarantined || car.attackKind === "flood") break;
        car.attackFor = null;
        car.quarantined = false;
        this.event("security", car, "Rogue node evicted and bus keys rotated. Trust restored.");
        break;
      }
      case "telemetry_mode":
        this.telemetryMode = command.mode;
        break;
      case "live":
        this.receiveLive(command);
        break;
      case "background_activity":
        this.backgroundActivity = command.enabled;
        break;
      case "init":
      case "speed":
        // Handled by the worker, which builds the engine and decides how many steps to run per tick.
        break;
      case "reset":
        this.reset();
        break;
    }
  }

  /** Lets a real car drive this vehicle: its speed moves the car along the simulated roads. */
  private receiveLive({ vehicleId, sample, ageMs }: Extract<SimCommand, { type: "live" }>) {
    const car = this.byId.get(vehicleId);
    const left = LIVE_STALE_MS - ageMs;
    // Parked chargers have their own physics and do not drive.
    if (!car || car.role === "charger" || left <= 0) return;
    if (!car.live) {
      this.event("info", car, "Live data from a real car connected");
      if (!car.flashing && !car.crash) this.release(car);
    }
    car.live = { sample, until: this.now() + left };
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
      if (dtc === "C0750") car.tyreKpa = FLAT_TYRE_KPA;
      if (LIMP_DTCS.includes(dtc)) car.parkRequested = true;
      if (dtc === "B0001") {
        car.crash = {
          timeS: this.timeS,
          speedKph: 0,
          lane: car.path.steps[car.step]!,
          phase: "cleared",
          trailing: [],
          passable: true,
        };
        car.speed = 0;
        car.parkRequested = true;
        car.pulledOver = true;
      }
      if (dtc === "U0100") {
        car.attackFor = 60;
        car.attackKind = "flood";
        car.attackRestored = true;
        car.quarantined = true;
      }
    }
  }

  private startScenario(id: ScenarioId) {
    // One story at a time: an accident still on the road is cleared first.
    for (const car of this.cars) {
      this.clearScene(car);
      car.script = null;
    }
    if (id === "can_spoof") {
      const car = this.leader("spoof_convoy");
      this.heal(car);
      this.rollout = null;
      this.begin(id, car);
      this.beginAttack(car, "flood");
      this.event("security", car, "Unknown node is injecting 0x0C0 frames on the powertrain bus");
      this.completeStep(id, "flood");
    } else if (id === "cooling_drift") {
      const car = this.leader("driver");
      this.heal(car);
      car.wear.coolingValve = HEALTHY_VALVE_WEAR;
      this.begin(id, car);
      this.inject(car, "P0118");
      this.completeStep(id, "drift");
    } else if (id === "tunnel") this.stageTunnelConvoy();
    else if (id === "collision") this.stageCollision();
    else if (id === "road_hazard") this.stageRoadHazard();
    else if (id === "breakdown") this.stageBreakdown();
    else this.stageRedLight();
  }

  private stageTunnelConvoy() {
    const convoy = this.cars.filter((c) => c.role === "tunnel_convoy");
    const path: Path = {
      steps: this.network.tunnelRoute.map((edge) => ({ edge, dir: 1 })),
      allowTunnel: false,
    };
    this.clearRoute(path.steps, convoy);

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
      // The recorder must not show the jump to the staging point as driving.
      car.history = [];
      car.capture = null;
      this.place(car);
    });
    this.tunnelMinGap = Infinity;
    this.begin("tunnel", convoy[0]!);
    this.completeStep("tunnel", "approach");
    this.event("info", convoy[0]!, `Convoy of five staged at the ${this.network.deadZoneName}`);
  }

  /**
   * Moves other traffic away, so staged cars never land on top of it. Cars that share a path move
   * together, which keeps the other convoys intact.
   */
  private clearRoute(steps: PathStep[], staged: Car[]) {
    const route = new Set(steps.map(laneKey));
    const inTheWay = new Set(
      this.cars
        .filter((c) => !staged.includes(c) && !c.pulledOver && route.has(this.laneOf(c)))
        .map((c) => c.path),
    );
    for (const old of inTheWay) {
      const moved: Path = { steps: [this.longestQuietEdge()], allowTunnel: old.allowTunnel };
      this.cars
        .filter((c) => c.path === old && !staged.includes(c))
        .forEach((car, i) => {
          car.path = moved;
          car.step = 0;
          car.s = 200 - i * 34;
          car.history = [];
          this.place(car);
        });
    }
  }

  /** Puts cars on the stage's route, each `at` metres from its start, already moving. */
  private putOnStage({ steps }: Stage, staged: { car: Car; at: number }[]) {
    this.clearRoute(
      steps,
      staged.map((x) => x.car),
    );
    for (const { car, at } of staged) {
      let step = 0;
      let s = Math.max(6, at);
      while (step < steps.length - 1 && s >= this.network.edges[steps[step]!.edge]!.length)
        s -= this.network.edges[steps[step++]!.edge]!.length;
      car.path = { steps: [...steps], allowTunnel: false };
      car.step = step;
      car.s = s;
      car.speed = Math.min(this.edgeOf(car).limitMps, 13);
      car.steeringDeg = 0;
      car.emergencyUntil = 0;
      car.cautionUntil = 0;
      car.pendingHazard = null;
      // The recorder must not show the jump to the staging point as driving.
      car.history = [];
      car.capture = null;
      this.place(car);
    }
  }

  /** The driver's car, so the companion app has its part in the story. */
  private driverForStage() {
    const driver = this.leader("driver");
    if (!driver.live) return driver;
    this.event("info", driver, "A real car is driving this vehicle, so the scenario cannot use it");
    return null;
  }

  /** An ordinary healthy car, for parts the driver's car does not play. */
  private extra = () =>
    this.cars.find(
      (c) =>
        c.role === "free" &&
        !c.live &&
        !c.parkRequested &&
        !c.flashing &&
        c.dtcs.length === 0 &&
        c.attackFor === null,
    );

  private noStage(what: string) {
    this.event("info", null, `There is no ${what} around here to run this scenario on`);
  }

  /** Scenarios happen close to the user, or to the driver's car in the demo city. */
  private stageNear = () => this.network.focus ?? this.leader("driver");

  private stageCollision() {
    const car = this.driverForStage();
    if (!car) return;
    const metres = 125;
    const stage = junctionStage(this.network, this.stageNear(), {
      color: "green",
      metres,
      timeS: this.timeS,
      priority: this.priority,
    });
    if (!stage) return this.noStage("junction with lights");
    this.heal(car);
    const behind = this.cars.filter((c) => c.role === "tunnel_convoy" && !c.live && !c.parkRequested);
    const lead = stage.at - metres;
    // As many as fit between the start of the run-up and the car in front.
    const staged = [car, ...behind.slice(0, Math.max(0, Math.min(4, Math.floor((lead - 6) / 30))))];
    this.putOnStage(
      stage,
      staged.map((c, i) => ({ car: c, at: lead - i * 30 })),
    );
    car.script = "crash";
    this.begin("collision", car);
    this.completeStep("collision", "approach");
    this.event("info", car, `Approaching the junction with ${staged.length - 1} cars behind`);
  }

  private stageRoadHazard() {
    const driver = this.driverForStage();
    const car = this.extra();
    if (!driver || !car) return;
    const stage = roadStage(this.network, this.stageNear(), 480);
    if (!stage) return this.noStage("open road");
    this.heal(driver);
    this.putOnStage(stage, [
      { car, at: stage.at - 90 },
      { car: driver, at: Math.min(stage.at - 125, Math.max(6, stage.at - 360)) },
    ]);
    const { edge } = stage.steps.at(-1)!;
    car.script = { edge, strikeAt: this.network.edges[edge]!.length - 20 };
    this.begin("road_hazard", car);
    this.completeStep("road_hazard", "approach");
    this.event("info", car, `Heading for a waterlogged stretch, with ${driver.spec.id} behind`);
  }

  private stageBreakdown() {
    const car = this.driverForStage();
    if (!car) return;
    const stage = flyoverStage(this.network, 220) ?? roadStage(this.network, this.stageNear(), 300);
    if (!stage) return this.noStage("flyover or open road");
    this.heal(car);
    this.putOnStage(stage, [{ car, at: stage.at }]);
    // Alternates, so running it twice shows both faults.
    const dtc = this.breakdowns++ % 2 === 0 ? "C0750" : "P0A7C";
    this.begin("breakdown", car);
    this.inject(car, dtc);
    this.completeStep("breakdown", "failing");
    const where = this.edgeOf(car).bridge ? "on the flyover" : "on the road, with no flyover nearby";
    this.event(
      "info",
      car,
      `${dtc === "C0750" ? "Front-left tyre is losing pressure" : "Drive inverter is overheating"} ${where}`,
    );
  }

  private stageRedLight() {
    const car = this.extra();
    if (!car) return;
    const metres = 110;
    const stage = junctionStage(this.network, this.stageNear(), {
      color: "red",
      metres,
      timeS: this.timeS,
      priority: this.priority,
    });
    if (!stage) return this.noStage("junction with lights");
    this.putOnStage(stage, [{ car, at: stage.at - metres }]);
    car.script = "run_red";
    this.begin("red_light", car);
    this.completeStep("red_light", "approach");
    this.event("v2i", car, "Not slowing down for the red light ahead");
  }

  // --- Accidents and road hazards --------------------------------------------

  /** An impact: the car stops dead, calls for help and warns everyone around it. */
  private collide(car: Car) {
    if (car.crash) return;
    if (car.live || car.speed < CRASH_MIN_MPS) {
      this.event(
        "info",
        car,
        car.live ? "This is a real car, so no collision is simulated" : "Too slow to simulate a collision",
      );
      return;
    }
    const lane = car.path.steps[car.step]!;
    const behind = this.peersOf(car).filter((o) => {
      const along = (o.x - car.x) * Math.cos(car.heading) + (o.y - car.y) * Math.sin(car.heading);
      return (
        !o.pulledOver &&
        !o.live &&
        along < 0 &&
        along > -300 &&
        Math.abs(angleDiff(o.heading, car.heading)) < 0.8
      );
    });
    const kph = car.speed * 3.6;
    car.script = null;
    car.crash = {
      timeS: this.timeS,
      speedKph: kph,
      lane,
      phase: "detected",
      trailing: behind.map((o) => o.spec.id),
      passable: false,
    };
    car.emergencyUntil = this.timeS + 8;
    this.closed.add(laneKey(lane));
    this.storeFault(car, "B0001");
    this.event("info", car, `Collision at ${Math.round(kph)} km/h, ${CRASH_G.toFixed(1)} g. Airbags deployed.`);
    for (const o of behind) {
      o.cautionUntil = this.timeS + 7;
      o.peerAlerts++;
    }
    this.event(
      "v2v",
      car,
      `Emergency brake warning (EEBL) sent directly to ${behind.length} trailing ${behind.length === 1 ? "car" : "cars"}`,
    );
    this.completeStep("collision", "impact");
    this.rerouteAround(car);
  }

  /** Cars that were going to take the blocked lane plan another way from where they are. */
  private rerouteAround(crashed: Car) {
    const blocked = laneKey(crashed.crash!.lane);
    let count = 0;
    for (const car of this.cars) {
      if (car === crashed || car.pulledOver) continue;
      const at = car.path.steps.findIndex((s, i) => i > car.step && laneKey(s) === blocked);
      if (at < 0) continue;
      // Its own copy, because cars in a convoy share theirs and may already be past this point.
      car.path = { ...car.path, steps: car.path.steps.slice(0, at) };
      count++;
    }
    if (count === 0) return;
    this.completeStep("collision", "rerouted");
    this.event("v2n", null, `${count} ${count === 1 ? "car" : "cars"} sent around the accident`);
  }

  /** The last car waiting behind the accident turns around once the other side is free. */
  private turnBack(crash: Crash, crashed: Car) {
    const edge = this.network.edges[crash.lane.edge]!;
    if (edge.oneway) return;
    const { dir } = crash.lane;
    const here = this.cars.filter((c) => !c.pulledOver && this.edgeOf(c) === edge);
    const waiting = here
      .filter((c) => this.dirOf(c) === dir && c.s < crashed.s && c.speed < 0.5 && !c.live)
      .sort((a, b) => a.s - b.s);
    const car = waiting[0];
    if (!car) return;
    const s = edge.length - car.s;
    if (here.some((c) => this.dirOf(c) !== dir && c.s > s - 35 && c.s < s + 12)) return;
    car.path = {
      steps: [{ edge: edge.id, dir: dir === 1 ? -1 : 1 }],
      allowTunnel: car.path.allowTunnel,
    };
    car.step = 0;
    car.s = s;
    this.place(car);
    this.completeStep("collision", "rerouted");
    this.event("v2n", car, "Turned around to avoid the accident");
  }

  private updateCrashes() {
    for (const car of this.cars) {
      const { crash } = car;
      if (!crash || crash.phase === "cleared") continue;
      const age = this.timeS - crash.timeS;
      if (crash.phase === "detected" && age >= ECALL_AT.sent) {
        crash.phase = "sent";
        this.event("ecall", car, "eCall sent by the car with its position, heading, VIN and impact data");
        this.completeStep("collision", "ecall");
      } else if (crash.phase === "sent" && age >= ECALL_AT.answered) {
        crash.phase = "answered";
        this.event("ecall", car, "Emergency centre has a voice line to the car (simulated)");
      } else if (crash.phase === "answered" && age >= ECALL_AT.dispatched) {
        crash.phase = "dispatched";
        this.event("ecall", car, "Ambulance and recovery truck on their way (simulated)");
      }
      this.checkTrailing(car, crash, age);
      if (!crash.passable && age >= PASS_AFTER_S && this.network.edges[crash.lane.edge]!.oneway) {
        crash.passable = true;
        // In Park it is drawn at the side of the road, out of the way of the cars going past.
        car.gear = "P";
        this.event("v2n", car, "Moved to the side. Other cars pass slowly.");
      }
      if (age >= ECALL_AT.cleared) this.clearScene(car);
      else if (age >= TURN_BACK_AFTER_S && this.stepCount % 5 === 0) this.turnBack(crash, car);
    }
  }

  private checkTrailing(car: Car, crash: Crash, age: number) {
    if (this.scenario?.id !== "collision" || this.scenario.done.includes("warned") || age < 2) return;
    const trailing = crash.trailing.map((id) => this.byId.get(id)!);
    if (trailing.some((c) => c.speed > 6.5)) return;
    this.completeStep("collision", "warned");
    const gaps = trailing
      .filter((c) => this.laneOf(c) === laneKey(crash.lane) && c.s < car.s)
      .map((c) => car.s - c.s - CAR_LENGTH_M);
    this.event(
      "v2v",
      car,
      gaps.length > 0
        ? `Trailing cars slowed in time. Closest gap ${Math.min(...gaps).toFixed(0)} m`
        : "Trailing cars slowed in time",
    );
  }

  /** The car is taken off the road, where it waits for its repair. */
  private clearScene(car: Car) {
    const { crash } = car;
    if (!crash || crash.phase === "cleared") return;
    crash.phase = "cleared";
    this.reopen(crash);
    car.speed = 0;
    car.parkRequested = true;
    car.pulledOver = true;
    this.event("ecall", car, "Scene cleared. The road is open again.");
    for (const { id } of SCENARIO_STEPS.collision) this.completeStep("collision", id);
  }

  private reopen(crash: Crash) {
    const lane = laneKey(crash.lane);
    const blocked = this.cars.some(
      (c) => c.crash && c.crash !== crash && c.crash.phase !== "cleared" && laneKey(c.crash.lane) === lane,
    );
    if (!blocked) this.closed.delete(lane);
  }

  /** The wheel drops into a hole under the water: a shock in the suspension, then slip. */
  private strike(car: Car) {
    car.script = null;
    car.joltS = this.timeS;
    const hazard = this.makeHazard("waterlogging", car, car);
    this.hazards = this.hazards.filter((h) => h.kind !== hazard.kind || h.cell !== hazard.cell);
    car.pendingHazard = hazard;
    this.capture(car, `Suspension shock of ${JOLT_G} g on a waterlogged road`);
    this.event("info", car, `Hit a hole under water: ${JOLT_G} g through the suspension, then the wheel slipped`);
    this.completeStep("road_hazard", "strike");
  }

  private updateRoadHazardScenario() {
    const { scenario } = this;
    if (scenario?.id !== "road_hazard" || !scenario.done.includes("strike")) return;
    if (scenario.done.includes("warned")) return;
    const hazard = this.hazards.findLast(
      (h) => h.kind === "waterlogging" && h.reportedBy === scenario.vehicleId,
    );
    if (!hazard) return;
    this.completeStep("road_hazard", "denm");
    const driver = this.leader("driver");
    const at = fromLatLng(hazard.lat, hazard.lng);
    const limit = this.edgeOf(driver).limitMps;
    if (Math.hypot(at.x - driver.x, at.y - driver.y) > 180 || driver.speed > limit * 0.68) return;
    this.completeStep("road_hazard", "warned");
    this.event("v2n", driver, "Warned about the waterlogged road and slowed down before reaching it");
  }

  /** Checked as a car passes the stop line, whichever car it is. */
  private checkRedLight(car: Car, edge: RoadEdge, dir: 1 | -1) {
    // Priority moves the phases at once, so a car already at the line may get no yellow.
    if (car.live || car.speed < RED_LIGHT_MIN_MPS || this.timeS - this.priorityChangedS < 5) return;
    const nodeId = dir === 1 ? edge.b : edge.a;
    const { heading } = pointOnEdge(edge, edge.length, dir);
    if (signalFor(this.network, nodeId, heading, this.timeS, this.priority).color !== "red") return;
    if (car.script === "run_red") car.script = null;
    const speedKph = car.speed * 3.6;
    this.redLights = [
      {
        id: crypto.randomUUID(),
        vehicleId: car.spec.id,
        speedKph,
        road: edge.name ?? null,
        timeS: this.timeS,
      },
      ...this.redLights,
    ].slice(0, MAX_RED_LIGHTS);
    this.capture(car, `Crossed a red light at ${Math.round(speedKph)} km/h`);
    this.event("v2i", car, `Crossed a red light at ${Math.round(speedKph)} km/h`);

    const node = this.network.nodes[nodeId]!;
    const near = this.peersOf(car).filter((o) => {
      const dx = node.x - o.x;
      const dy = node.y - o.y;
      const towards = dx * Math.cos(o.heading) + dy * Math.sin(o.heading) > 0;
      return !o.pulledOver && towards && Math.hypot(dx, dy) < 150;
    });
    for (const o of near) {
      o.cautionUntil = Math.max(o.cautionUntil, this.timeS + 3);
      o.peerAlerts++;
    }
    this.event(
      "v2v",
      car,
      near.length === 0
        ? "Junction warning sent. No other car was approaching."
        : `Junction warning sent to ${near.length} approaching ${near.length === 1 ? "car" : "cars"}`,
    );
    if (this.scenario?.vehicleId !== car.spec.id) return;
    this.completeStep("red_light", "crossed");
    this.completeStep("red_light", "warned");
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
      .filter((e) => !e.tunnel && !e.overlay && !used.has(e.id))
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
    car.diag = newDiagState();
    car.failing = null;
    car.tyreKpa = TYRE_KPA;
    car.motorTempC = COOL_MOTOR_C;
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
    else if (dtc === "B0001") this.collide(car);
    else if (LIMP_DTCS.includes(dtc)) car.failing = dtc;
    else if (dtc === "U0100") {
      if (car.attackFor === null) this.beginAttack(car, "flood");
    } else this.storeFault(car, dtc);
  }

  private beginAttack(car: Car, kind: AttackKind) {
    car.attackFor = 0;
    car.attackKind = kind;
    car.attackRestored = false;
  }

  private attack(car: Car, kind: AttackKind) {
    if (car.attackFor !== null) return;
    if (kind === "flood" && car.firmware === OTA_TARGET_VERSION) {
      this.event("security", car, "Flood attempt dropped by the patched gateway");
      return;
    }
    this.beginAttack(car, kind);
    this.event("security", car, `Exercise started: ${ATTACKS[kind].label.toLowerCase()}`);
  }

  /** Cuts the car's messages off from its domains and tells nearby cars to ignore it. */
  private quarantine(car: Car) {
    car.quarantined = true;
    const peers = this.peersOf(car);
    for (const peer of peers) peer.peerAlerts++;
    this.event(
      "security",
      car,
      car.attackKind === "flood"
        ? "Gateway firewall is rejecting spoofed 0x0C0 frames"
        : `Isolated. Gateway is blocking the ${ATTACKS[car.attackKind].label.toLowerCase()} source.`,
    );
    this.event(
      "v2v",
      car,
      `Quarantine broadcast: ${peers.length} nearby ${peers.length === 1 ? "car ignores" : "cars ignore"} its messages`,
    );
  }

  private diagnose(car: Car, bytes: number[]) {
    if (this.edgeOf(car).tunnel) {
      this.event("info", car, "Remote diagnostics unavailable: no cloud link");
      return;
    }
    if (car.diagLockedUntil > 0 && this.timeS >= car.diagLockedUntil) {
      car.diagLockedUntil = 0;
      car.diag = { ...car.diag, failures: 0 };
    }
    const ev = car.spec.powertrain === "EV";
    const { response, state } = respondUds(
      bytes,
      {
        vin: car.spec.vin,
        firmware: car.firmware,
        gear: car.gear,
        speedKph: car.speed * 3.6,
        dtcs: car.dtcs,
        socPct: ev ? car.socPct : null,
        batteryTempC: car.batteryTempC,
        coolantTempC: car.coolantTempC,
        odometerKm: car.odometerKm,
      },
      car.diag,
      crypto.getRandomValues(new Uint32Array(1))[0]!,
    );
    car.diag = state;
    const t = this.timeS * 1000;
    car.uds.push({ t, dir: "req", bytes }, { t: t + 8, dir: "res", bytes: response });
    if (response[0] === 0x7f && response[2] === 0x35) {
      this.event("security", car, "Diagnostic unlock failed: wrong key");
      if (state.failures >= 3) {
        car.diagLockedUntil = this.timeS + DIAG_LOCKOUT_S;
        this.event("security", car, `Diagnostic access locked for ${DIAG_LOCKOUT_S} seconds`);
      }
    } else if (response[0] === 0x67 && response[1] === 0x02)
      this.event("security", car, "Diagnostic access unlocked");
    else if (response[0] === 0x51) this.event("info", car, "Gateway restarted by the tester");
  }

  private storeFault(car: Car, dtc: DtcCode) {
    car.dtcs.push(dtc);
    car.uds.push(...readDtcExchange(car.dtcs, this.timeS * 1000));
    this.capture(car, `${dtc}: ${DTC_CATALOG[dtc].title}`);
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
      car.wearPredicted = false;
    }
    if (!car.dtcs.includes(dtc)) return;
    car.dtcs = car.dtcs.filter((d) => d !== dtc);
    this.emit({ type: "incident_resolved", vehicleId: car.spec.id, dtc });
    if (dtc === "C0750") car.tyreKpa = TYRE_KPA;
    if (dtc === "B0001" && car.crash) {
      const { crash } = car;
      car.crash = null;
      this.reopen(crash);
      if (!car.parkRequested) car.gear = "D";
    }
    // These faults are why the car stopped, so it drives again once the last of them is gone.
    const stoppedIt = dtc === "B0001" || LIMP_DTCS.includes(dtc);
    if (stoppedIt && !car.crash && !this.isLimping(car) && !car.flashing) this.release(car);
  }

  private refuseFlash(car: Car, reason: string) {
    car.uds.push(...refusedFlashExchange(this.timeS * 1000));
    this.event("ota", car, `Update refused: NRC 0x22, ${reason}`);
    if (this.scenario?.vehicleId === car.spec.id) this.completeStep("can_spoof", "refused");
  }

  private startRollout(c: Extract<SimCommand, { type: "ota_start" }>) {
    const car = this.byId.get(c.vehicleId);
    if (!car) return;
    // The ECU applies the interlock itself, in case the car moved after the API approved.
    const check = checkFlashPreconditions({
      gear: car.gear,
      speedKph: car.speed * 3.6,
      powertrain: car.spec.powertrain,
      socPct: car.socPct,
    });
    if (!check.safe) {
      this.refuseFlash(car, check.reason);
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
    this.stepCount++;
    this.spawnBackgroundActivity();
    for (const car of this.cars)
      if (car.live && this.now() > car.live.until) {
        car.live = null;
        this.event("info", car, "Live data stopped. Back to simulated driving.");
      }
    const lanes = this.indexLanes();
    for (const car of this.cars) this.plan(car, lanes);
    this.cars.forEach((car, i) => {
      this.move(car);
      this.updatePhysics(car);
      this.updateFaults(car);
      this.scanBus(car);
      this.updateTelemetry(car);
      this.record(car);
      // Once a second per car, spread over the steps.
      if (this.stepCount % 5 === i % 5) this.checkGeofences(car);
    });
    this.updateAlerts();
    this.updateCorridors();
    this.updateTunnelScenario();
    this.updateCrashes();
    this.updateRoadHazardScenario();
    this.updateRollout();
    this.sampleWave();
  }

  private isLimping = (car: Car) => car.dtcs.some((d) => LIMP_DTCS.includes(d));
  private laneOf = (car: Car) => laneKey(car.path.steps[car.step]!);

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
    car.z = p.z;
    car.heading = p.heading;
  }

  private indexLanes() {
    const lanes = new Map<string, Car[]>();
    for (const car of this.cars) {
      if (car.pulledOver || car.crash?.passable) continue;
      const { edge, dir } = car.path.steps[car.step]!;
      const key = `${edge}:${dir}`;
      const lane = lanes.get(key);
      if (lane) lane.push(car);
      else lanes.set(key, [car]);
    }
    return lanes;
  }

  /** Highest speed that still allows slowing gently for every bend ahead on this road, if any. */
  private bendSpeed(edge: RoadEdge, dir: 1 | -1, s: number, lead: number) {
    let speed = Infinity;
    for (const bend of bendsOf(edge)) {
      const from = dir === 1 ? bend.from : edge.length - bend.to;
      const to = dir === 1 ? bend.to : edge.length - bend.from;
      if (to < s) continue;
      const away = lead + Math.max(0, from - s);
      speed = Math.min(speed, Math.sqrt(bend.speed ** 2 + 2 * 1.8 * away));
    }
    return speed;
  }

  /** The road after the current one, chosen once and then shared by the whole path. */
  private nextStep(car: Car, after = car.step): PathStep {
    const known = car.path.steps[after + 1];
    if (known) return known;
    const current = car.path.steps[after]!;
    const edge = this.network.edges[current.edge]!;
    const nodeId = current.dir === 1 ? edge.b : edge.a;
    const heading = pointOnEdge(edge, edge.length, current.dir).heading;
    const recent = new Set(car.path.steps.slice(Math.max(0, after - 4), after).map((x) => x.edge));
    const open = this.network.nodes[nodeId]!.edges.filter((id) => {
      const next = this.network.edges[id]!;
      return (
        id !== edge.id &&
        (car.path.allowTunnel || !next.tunnel) &&
        (!next.oneway || next.a === nodeId)
      );
    });
    const clear = open.filter((id) => {
      const dir = this.network.edges[id]!.a === nodeId ? 1 : -1;
      return !this.closed.has(laneKey({ edge: id, dir }));
    });
    // Turning around beats joining the queue behind an accident, except on a one-way road.
    const options = (clear.length > 0 || !edge.oneway ? clear : open).map((id) => {
      const next = this.network.edges[id]!;
      const dir: 1 | -1 = next.a === nodeId ? 1 : -1;
      const turn = Math.abs(angleDiff(pointOnEdge(next, 0, dir).heading, heading));
      const importance = next.class === "arterial" ? 1.6 : next.class === "primary" ? 1.3 : 1;
      // Circling a small one-way loop would end with a convoy blocked by its own last car.
      const again = recent.has(id) ? 0.01 : 1;
      // A car looking for a place to stop gets off the flyover first.
      const shun = car.parkRequested && (next.bridge || next.tunnel) ? 0.01 : 1;
      return { step: { edge: id, dir }, weight: importance * Math.exp(-turn * 0.9) * again * shun };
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
    const stoppingFor = car.signalNode;
    car.signalNode = null;
    if (car.pulledOver) {
      car.accel = 0;
      return;
    }
    if (car.crash) {
      car.accel = car.speed > 0 ? -CRASH_MPS2 : 0;
      return;
    }
    const step = car.path.steps[car.step]!;
    const edge = this.network.edges[step.edge]!;

    let gap = Infinity;
    let leadSpeed = 0;
    const consider = (other: Car, distance: number) => {
      if (other !== car && distance > 0 && distance - CAR_LENGTH_M < gap) {
        gap = distance - CAR_LENGTH_M;
        leadSpeed = other.speed;
      }
    };
    for (const other of lanes.get(`${step.edge}:${step.dir}`) ?? []) consider(other, other.s - car.s);

    let target = Math.min(edge.limitMps, this.bendSpeed(edge, step.dir, car.s, 0));
    let light: { nodeId: number; heading: number; distance: number } | null = null;
    let from = step;
    let fromEdge = edge;
    let toEnd = edge.length - car.s;
    for (let i = car.step; ; i++) {
      const next = this.nextStep(car, i);
      const nextEdge = this.network.edges[next.edge]!;
      if (gap === Infinity)
        for (const other of lanes.get(`${next.edge}:${next.dir}`) ?? [])
          consider(other, toEnd + other.s);
      const { heading } = pointOnEdge(fromEdge, fromEdge.length, from.dir);
      const turn = Math.abs(angleDiff(pointOnEdge(nextEdge, 0, next.dir).heading, heading));
      const cornerSpeed = turn < 0.35 ? nextEdge.limitMps : Math.max(5, 15 - turn * 7);
      target = Math.min(
        target,
        Math.sqrt(cornerSpeed ** 2 + 2 * 1.8 * toEnd),
        this.bendSpeed(nextEdge, next.dir, 0, toEnd),
      );
      if (!light && toEnd < 260 && facesSignal(this.network, fromEdge, from.dir))
        light = { nodeId: from.dir === 1 ? fromEdge.b : fromEdge.a, heading, distance: toEnd };
      toEnd += nextEdge.length;
      if (toEnd >= LOOKAHEAD_M) break;
      from = next;
      fromEdge = nextEdge;
    }
    if (this.timeS < car.cautionUntil) target = Math.min(target, 6);

    /** A speed to ease down to, where the limits above have to be met in time. */
    let advised = this.isLimping(car) ? LIMP_KPH / 3.6 : Infinity;
    for (const { crash, x, y } of this.cars)
      if (crash?.passable && crash.phase !== "cleared" && Math.hypot(x - car.x, y - car.y) < 60)
        advised = Math.min(advised, 5);

    const hazard = this.hazardAhead(car);
    if (hazard) {
      advised = Math.min(advised, edge.limitMps * 0.6);
      if (car.hazardSeen !== hazard.id) {
        car.hazardSeen = hazard.id;
        if (car.spec.id === this.watched && hazard.reportedBy !== car.spec.id)
          this.event("v2n", car, `Slowing for ${HAZARD_LABEL[hazard.kind].toLowerCase()} ahead`);
      }
    }

    let accel = idm(car.speed, target, gap, leadSpeed);
    // Zone limits slow the car gently; following distance and signals still brake harder if needed.
    if (car.speedAssist && car.zoneLimitMps !== null) advised = Math.min(advised, car.zoneLimitMps);
    if (advised < target)
      accel = Math.min(accel, Math.max(-2.5, idm(car.speed, advised, Infinity, 0)));

    // Close enough for the car to end up in the middle of the junction.
    if (
      light &&
      car.script === "crash" &&
      car.speed > CRASH_MIN_MPS &&
      light.distance < 5 + car.speed * STEP_S
    ) {
      this.collide(car);
      car.accel = -CRASH_MPS2;
      return;
    }
    if (light && car.script !== "run_red") {
      const { nodeId, heading } = light;
      const distance = light.distance - stopLineM(this.network.nodes[nodeId]!);
      const signal = signalFor(this.network, nodeId, heading, this.timeS, this.priority);
      // Once it has started to stop it sees that through, even if braking was a little late.
      const canStop = stoppingFor === nodeId || distance > car.speed ** 2 / (2 * 4.5);
      if (!signal.green && canStop) {
        car.signalNode = nodeId;
        // Green-light speed advice: arrive as it changes rather than stopping.
        const glide = distance / (signal.secondsToChange + 1.5);
        accel = Math.min(
          accel,
          glide > 4.5 && glide < target
            ? idm(car.speed, glide, Infinity, 0)
            : idm(car.speed, target, distance + 2, 0),
        );
      }
    }

    if (car.parkRequested && !edge.tunnel && !edge.bridge) accel = Math.min(accel, -2.8);
    if (this.timeS < car.emergencyUntil) accel = -7.5;
    car.accel = clamp(accel, -8, 2.4);
    const real = car.live?.sample.speedKph;
    if (real !== undefined && !car.pulledOver)
      car.accel = clamp((real / 3.6 - car.speed) / (STEP_S * 2), -12, 8);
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
    const dir = this.dirOf(car);
    if (facesSignal(this.network, edge, dir)) {
      const line = edge.length - stopLineM(this.network.nodes[dir === 1 ? edge.b : edge.a]!);
      if (car.s >= line && car.s - distance < line) this.checkRedLight(car, edge, dir);
    }
    while (car.s >= edge.length) {
      car.s -= edge.length;
      this.nextStep(car);
      car.step++;
      edge = this.edgeOf(car);
    }
    const previousHeading = car.heading;
    this.place(car);
    const { script } = car;
    if (typeof script === "object" && script?.edge === edge.id && car.s >= script.strikeAt)
      this.strike(car);
    if (car.speed > 1) {
      const yawRate = angleDiff(car.heading, previousHeading) / STEP_S;
      const steer = Math.atan((WHEELBASE_M * yawRate) / car.speed) * STEERING_RATIO * (180 / Math.PI);
      car.steeringDeg += (clamp(steer, -420, 420) - car.steeringDeg) * 0.35;
    } else car.steeringDeg *= 0.8;

    if (car.parkRequested && car.speed === 0 && !edge.tunnel && !edge.bridge) car.pulledOver = true;
    if (car.pulledOver && car.gear !== "P") {
      car.stoppedFor += STEP_S;
      if (car.stoppedFor >= 0.8) {
        car.gear = "P";
        this.event("info", car, "Vehicle is in Park (P). Safe state confirmed.");
        if (this.scenario?.vehicleId === car.spec.id) {
          this.completeStep("can_spoof", "parked");
          if (this.isLimping(car)) this.completeStep("breakdown", "parked");
        }
      }
    }
  }

  private updatePhysics(car: Car) {
    const kph = car.speed * 3.6;
    const ev = car.spec.powertrain === "EV";
    const jitter = (this.random() - 0.5) * 2;
    if (ev) car.rpm = Math.max(0, kph * 76 + (kph > 0 ? jitter * 25 : 0));
    else {
      const overGear = kph - (this.shift(car) - 1) * 17;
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
    if (ev) {
      // Cutting power lets a failing inverter cool a little; parking cools it fully.
      const hot = car.failing === "P0A7C" ? 190 : car.dtcs.includes("P0A7C") && kph > 0 ? 112 : 0;
      const target = Math.max(hot, 50 + kph * 0.12 + Math.abs(car.accel) * 3);
      car.motorTempC += (target - car.motorTempC) * (STEP_S / (hot > 0 ? 6 : 20));
    }
    if (car.failing === "C0750") car.tyreKpa -= 20 * STEP_S;
    else if (car.dtcs.includes("C0750"))
      car.tyreKpa += (FLAT_TYRE_KPA - car.tyreKpa) * (STEP_S / 6);
    this.updateDrive(car);
  }

  private shift(car: Car) {
    const kph = car.speed * 3.6;
    const wanted = clamp(Math.floor(kph / 17) + 1, 1, 8);
    if (this.telemetryMode === "synthetic") return (car.ratio = wanted);
    car.shiftLeft = Math.max(0, car.shiftLeft - STEP_S);
    // Holds the gear near a shift point, so a steady speed does not hunt between two of them.
    if (car.shiftLeft === 0 && (wanted > car.ratio || kph < (car.ratio - 1) * 17 - 5)) {
      car.ratio = wanted;
      car.shiftLeft = SHIFT_S;
    }
    return car.ratio;
  }

  /** The smooth driving values for this step. Trace detail is added when they are read. */
  private updateDrive(car: Car) {
    const kph = car.speed * 3.6;
    const { accel, drive: last } = car;
    const roadWheel = (car.steeringDeg / STEERING_RATIO) * (Math.PI / 180);
    const next: DriveSignals = {
      speedKph: kph,
      rpm: car.rpm,
      acceleratorPct:
        car.gear === "D" && accel > -0.3 && (kph > 0 || accel > 0)
          ? clamp(5 + kph * 0.13 + accel * 17, 0, 100)
          : 0,
      // An impact stops the car, not its brakes.
      brakeBar: Math.min(MAX_BRAKE_BAR, Math.max(0, -accel) * BAR_PER_MPS2),
      steeringDeg: car.steeringDeg,
      longitudinalG: accel / GRAVITY,
      lateralG: clamp((car.speed ** 2 * Math.tan(roadWheel)) / WHEELBASE_M / GRAVITY, -0.8, 0.8),
    };
    if (this.telemetryMode === "trace") {
      // Pedals, pressure and the body all take a moment to follow.
      const follow = (c: keyof DriveSignals, to: number, rate: number) => {
        next[c] = last[c] + (to - last[c]) * rate;
      };
      follow("rpm", car.rpm, 0.7);
      follow("acceleratorPct", car.shiftLeft > 0 ? next.acceleratorPct * 0.4 : next.acceleratorPct, 0.6);
      // Engine braking covers light slowing, and the pedal is held while waiting.
      const bar = kph === 0 ? (car.gear === "D" ? HOLD_BAR : 0) : accel < -0.35 ? next.brakeBar : 0;
      follow("brakeBar", bar, 0.6);
      if (next.brakeBar < 0.3) next.brakeBar = 0;
      follow("longitudinalG", kph === 0 ? 0 : next.longitudinalG, 0.6);
      follow("lateralG", next.lateralG, 0.6);
    }
    const real = car.live?.sample;
    if (real) {
      if (real.brakePct !== undefined)
        next.brakeBar = (real.brakePct / PEDAL_PER_MPS2) * BAR_PER_MPS2;
      for (const c of ["speedKph", "rpm", "acceleratorPct", "steeringDeg", "longitudinalG", "lateralG"] as const)
        next[c] = real[c] ?? next[c];
      car.coolantTempC = real.coolantTempC ?? car.coolantTempC;
      car.socPct = real.socPct ?? car.socPct;
    }
    car.previousDrive = last === STILL ? next : last;
    car.drive = next;
    car.trace.advance(kph, next.longitudinalG, STEP_S);
  }

  /** What the sensors read `agoS` seconds ago, within the last step. */
  private sensors(car: Car, agoS = 0): DriveSignals {
    const smooth =
      agoS === 0 ? car.drive : mixSignals(car.drive, car.previousDrive, agoS / STEP_S);
    // A real car brings its own noise, so none is added to it.
    if (car.live || this.telemetryMode === "synthetic" || car.gear === "P") return smooth;
    return withTexture(smooth, car.trace.at(agoS), car.spec.powertrain === "EV");
  }

  /** The suspension settling after a wheel hits something. Zero the rest of the time. */
  private verticalG(car: Car, agoS = 0) {
    const t = this.timeS - agoS - car.joltS;
    return t < 0 || t > JOLT_S ? 0 : JOLT_G * Math.exp(-t * 3) * Math.cos(t * Math.PI * 6);
  }

  /** How much faster than the road the front-left wheel turns while it slips. */
  private slip(car: Car, agoS = 0) {
    const t = this.timeS - agoS - car.joltS;
    return t < 0 || t > JOLT_S ? 1 : 1 + 0.35 * Math.sin((t / JOLT_S) * Math.PI);
  }

  private updateFailing(car: Car) {
    const dtc = car.failing;
    if (!dtc) return;
    if (dtc === "C0750" ? car.tyreKpa > LOW_TYRE_KPA : car.motorTempC < HOT_MOTOR_C) return;
    car.failing = null;
    this.storeFault(car, dtc);
    this.event("info", car, `Limp mode: held to ${LIMP_KPH} km/h until it can stop safely`);
    if (!car.live) {
      car.parkRequested = true;
      // Forgets the way it had planned, so it can take the next road off.
      car.path = { ...car.path, steps: car.path.steps.slice(0, car.step + 1) };
    }
    if (this.scenario?.vehicleId === car.spec.id) this.completeStep("breakdown", "limp");
    this.emit({ type: "service_ticket", vehicleId: car.spec.id, dtc });
  }

  private updateFaults(car: Car) {
    this.updateFailing(car);
    if (car.driftFrom !== null) {
      const progress = Math.min(1, (this.timeS - car.driftFrom) / 8);
      car.wear.coolingValve = Math.max(
        car.wear.coolingValve,
        HEALTHY_VALVE_WEAR + progress * (FAILED_VALVE_WEAR - HEALTHY_VALVE_WEAR),
      );
      if (car.wear.coolingValve > 0.5 && !car.wearPredicted && !car.dtcs.includes("P0118")) {
        car.wearPredicted = true;
        this.event("service", car, "Cooling valve is wearing far faster than normal. Failure predicted.");
      }
      if (car.wear.coolingValve > 0.82 && !car.dtcs.includes("P0118")) {
        this.storeFault(car, "P0118");
        if (car.role === "driver") this.completeStep("cooling_drift", "fault");
      }
    }
    if (car.attackFor !== null) {
      car.attackFor += STEP_S;
      if (!car.dtcs.includes("U0100") && this.bus(car).loadPct > GATEWAY_FLOOD_LOAD_PCT) {
        this.storeFault(car, "U0100");
        this.quarantine(car);
        if (this.scenario?.vehicleId === car.spec.id) this.completeStep("can_spoof", "quarantine");
      }
    }
  }

  // --- Security, zones, corridors and the recorder ---------------------------

  /** Every frame on the bus in the last window, at real cycle times, plus anything injected. */
  private captureWindow(car: Car, windowMs: number): CanFrame[] {
    const now = Math.round(this.timeS * 1000);
    const signals = this.signals(car);
    const frames = CAN_MESSAGES.flatMap((m) => {
      const last = Math.floor(now / m.cycleMs);
      const first = Math.floor((now - windowMs) / m.cycleMs) + 1;
      return Array.from({ length: last - first + 1 }, (_, i) => {
        const tick = first + i;
        return encodeFrame(m.id, signals, Math.max(0, tick * m.cycleMs), tick & 15);
      });
    });
    const injected = Math.round((this.bus(car).injected * windowMs) / 1000);
    for (let i = 0; i < injected; i++)
      frames.push(this.injectedFrame(car, Math.max(0, now - (i * windowMs) / injected)));
    return frames;
  }

  /** Attack frames use Math.random, so running one never changes how traffic unfolds. */
  private injectedFrame(car: Car, t: number) {
    if (car.attackKind === "fuzz") return fuzzFrame(t, Math.random);
    return car.attackKind === "replay" ? replayFrame(t) : spoofEngineFrame(t, Math.random());
  }

  /** Runs on every car in turn. It is never told which ones are under attack. */
  private scanBus(car: Car) {
    if (this.timeS < car.nextIdsScan) return;
    car.nextIdsScan = this.timeS + (car.spec.id === this.watched ? 1 : IDS_SWEEP_S);
    const findings = detectIntrusions(this.captureWindow(car, IDS_WINDOW_MS), IDS_WINDOW_MS);
    const kind = classifyIntrusion(findings);
    if (!kind) return;
    const active = this.alerts.find((a) => a.vehicleId === car.spec.id && a.status !== "closed");
    if (active) {
      active.findings = findings;
      active.kind = kind;
      return;
    }
    this.alerts.unshift({
      id: crypto.randomUUID(),
      vehicleId: car.spec.id,
      kind,
      status: "open",
      findings,
      firstS: this.timeS,
      closedS: null,
      detectedInS: car.attackRestored ? null : car.attackFor,
      containedInS: null,
      blockedFrames: 0,
    });
    this.alerts.length = Math.min(this.alerts.length, MAX_ALERTS);
    this.capture(car, `Intrusion: ${ATTACKS[kind].label.toLowerCase()}`);
    this.event("security", car, `Intrusion detected: ${ATTACKS[kind].label.toLowerCase()}`);
  }

  private updateAlerts() {
    for (const alert of this.alerts) {
      if (alert.status === "closed") continue;
      const car = this.byId.get(alert.vehicleId)!;
      if (car.attackFor === null) {
        alert.status = "closed";
        alert.closedS = this.timeS;
      } else if (car.quarantined) {
        if (alert.status === "open" && !car.attackRestored)
          alert.containedInS = this.timeS - alert.firstS;
        alert.status = "contained";
        alert.blockedFrames += this.bus(car).injected * STEP_S;
      }
    }
  }

  private checkGeofences(car: Car) {
    const zones = this.zonesByCell.get(pointToCell(car, H3_RES.street)) ?? [];
    for (const id of car.zoneVisits.keys())
      if (!zones.some((z) => z.id === id)) car.zoneVisits.delete(id);
    car.zoneLimitMps = null;
    for (const zone of zones) {
      if (zone.limitKph !== null)
        car.zoneLimitMps = Math.min(car.zoneLimitMps ?? Infinity, zone.limitKph / 3.6);
      let visit = car.zoneVisits.get(zone.id);
      if (!visit) {
        visit = { since: this.timeS, reported: false };
        car.zoneVisits.set(zone.id, visit);
      }
      if (visit.reported || this.timeS - visit.since < ZONE_GRACE_S) continue;
      const detail = geofenceViolation(zone, {
        powertrain: car.spec.powertrain,
        speedKph: car.speed * 3.6,
      });
      if (!detail) continue;
      visit.reported = true;
      const known = this.violations.find(
        (v) => v.geofenceId === zone.id && v.vehicleId === car.spec.id,
      );
      this.violations = [
        {
          id: `${zone.id}:${car.spec.id}`,
          geofenceId: zone.id,
          vehicleId: car.spec.id,
          detail,
          timeS: this.timeS,
          count: (known?.count ?? 0) + 1,
        },
        ...this.violations.filter((v) => v !== known),
      ].slice(0, MAX_VIOLATIONS);
      if (car.spec.id === this.watched) this.event("v2n", car, `${zone.name}: ${detail}`);
    }
  }

  private updateCorridors() {
    for (const state of this.corridors) {
      const { edges } = this.network.corridors.find((c) => c.id === state.id)!;
      const cars = this.cars.filter((c) => !c.pulledOver && edges.includes(this.edgeOf(c).id));
      state.vehicles = cars.length;
      state.waiting = cars.filter((c) => c.signalNode !== null && c.speed < 1).length;
      if (cars.length > 0) {
        const mean = (cars.reduce((sum, c) => sum + c.speed, 0) / cars.length) * 3.6;
        state.meanKph =
          state.meanKph === null
            ? mean
            : state.meanKph + (mean - state.meanKph) * (STEP_S / CORRIDOR_AVERAGE_S);
      }
      if (this.stepCount % 5 !== 0) continue;
      state.hazards = this.hazards.filter((h) => {
        const at = fromLatLng(h.lat, h.lng);
        return edges.some((id) =>
          this.network.edges[id]!.points.some((p) => Math.hypot(p.x - at.x, p.y - at.y) < 120),
        );
      }).length;
    }
  }

  private record(car: Car) {
    const drive = this.sensors(car);
    car.history.push({
      t: this.timeS,
      x: car.x,
      y: car.y,
      speedKph: car.speed * 3.6,
      accel: car.accel,
      steeringDeg: drive.steeringDeg,
      brakePct: pedalTravel(drive.brakeBar),
      busLoadPct: this.bus(car).loadPct,
    });
    const limit = (BLACK_BOX_BEFORE_S + BLACK_BOX_AFTER_S) / STEP_S;
    if (car.history.length > limit) car.history.shift();
    if (!car.capture || this.timeS < car.capture.triggerS + BLACK_BOX_AFTER_S) return;
    this.emit({
      type: "recording",
      recording: {
        id: crypto.randomUUID(),
        vehicleId: car.spec.id,
        ...car.capture,
        samples: [...car.history],
      },
    });
    if (this.scenario?.vehicleId === car.spec.id && this.scenario.done.includes("crossed"))
      this.completeStep("red_light", "recorded");
    car.capture = null;
  }

  /** Keeps the first trigger: later ones inside the same window are part of the same event. */
  private capture(car: Car, reason: string) {
    car.capture ??= { reason, triggerS: this.timeS };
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
    if (!this.backgroundActivity) return;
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
      this.event("v2n", lead, "Cellular link lost. Buffering logs on board.");
    }
    if (leadInside && !done.has("brake") && lead.s > tunnel.length * 0.5) {
      this.completeStep("tunnel", "brake");
      lead.emergencyUntil = this.timeS + 6;
      this.capture(lead, `Emergency brake in the ${this.network.deadZoneName}`);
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
        if (car.attackKind === "flood") {
          car.attackFor = null;
          car.quarantined = false;
        }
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

  private bus(car: Car) {
    const injected =
      car.attackFor === null
        ? 0
        : ATTACKS[car.attackKind].framesPerSec * Math.min(1, car.attackFor / 2);
    return { ...busStats(injected), injected };
  }

  private isStreaming = (car: Car) =>
    car.dtcs.length > 0 ||
    car.driftFrom !== null ||
    car.attackFor !== null ||
    car.failing !== null ||
    car.live !== null ||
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
    const at = (c: RoadPoint) => ({ x: c.x, y: c.y, z: c.z });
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

  /** Accidents and breakdowns that others have to get around. */
  private roadIncidents(): RoadIncident[] {
    return this.cars.flatMap((car): RoadIncident[] => {
      const crashed = car.crash !== null && car.crash.phase !== "cleared";
      if (!crashed && !(this.isLimping(car) && car.gear === "P")) return [];
      const [lat, lng] = toLatLng(car);
      return [
        {
          id: `${crashed ? "crash" : "stranded"}-${car.spec.id}`,
          kind: crashed ? "accident" : "breakdown",
          description: crashed
            ? `${car.spec.id} has crashed, lane closed`
            : `${car.spec.id} is waiting for roadside help`,
          road: this.edgeOf(car).name ?? null,
          delayMin: null,
          source: "simulated",
          lat,
          lng,
        },
      ];
    });
  }

  private ecalls(): EcallState[] {
    return this.cars.flatMap((car) => {
      if (!car.crash) return [];
      const { phase, timeS, speedKph } = car.crash;
      const [lat, lng] = toLatLng(car);
      return [{ vehicleId: car.spec.id, phase, timeS, speedKph, peakG: CRASH_G, lat, lng }];
    });
  }

  private signals(car: Car): BusSignals {
    const drive = this.sensors(car);
    const kph = drive.speedKph;
    const absEnabled = !car.dtcs.includes("C0035");
    return {
      powertrain: car.spec.powertrain,
      rpm: drive.rpm,
      loadPct: clamp(14 + Math.max(0, car.accel) * 26 + kph * 0.2, 0, 100),
      torqueNm: car.accel * 130 + kph * 0.6,
      steeringDeg: drive.steeringDeg,
      wheelKph: [absEnabled ? kph * 0.998 * this.slip(car) : null, kph * 1.002, kph, kph],
      gear: car.gear,
      ratio: car.ratio,
      brakePct: pedalTravel(drive.brakeBar),
      brakeBar: drive.brakeBar,
      acceleratorPct: drive.acceleratorPct,
      longitudinalG: drive.longitudinalG,
      lateralG: drive.lateralG,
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
    const { loadPct, injected } = this.bus(car);
    const flood = car.attackKind === "flood" ? injected : 0;
    const n = 8;
    for (let i = 1; i <= n; i++) {
      const k = i / n;
      const drive = this.sensors(car, STEP_S * (1 - k));
      const spoofed = flood > 0 && this.random() < (flood / FLOOD_FPS) * 0.45;
      this.wave.push({
        t: this.timeS - STEP_S + STEP_S * k,
        rpm: spoofed ? 7600 + this.random() * 1400 : drive.rpm,
        acceleratorPct: drive.acceleratorPct,
        brakeBar: drive.brakeBar,
        steeringDeg: drive.steeringDeg,
        longitudinalG: drive.longitudinalG,
        lateralG: drive.lateralG,
        verticalG: this.verticalG(car, STEP_S * (1 - k)),
        wheelFl: car.dtcs.includes("C0035")
          ? null
          : drive.speedKph * this.slip(car, STEP_S * (1 - k)),
        busLoadPct: Math.max(0, loadPct + (this.random() - 0.5) * 2.4),
      });
    }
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
    const shown = car.attackKind === "flood" ? 9 : 3;
    const strength = bus.injected / ATTACKS[car.attackKind].framesPerSec;
    for (let i = 0; i < Math.ceil(strength * shown); i++)
      frames.push(this.injectedFrame(car, Math.max(0, now - i * 11)));
    frames.sort((a, b) => b.t - a.t);

    // Only frames the gateway authenticates reach the normalised signal tree.
    const decoded: DecodedFrame = {};
    for (const frame of frames)
      if (isFrameAuthentic(frame)) Object.assign(decoded, decodeFrame(frame));
    const vss: VssSignals = {
      ...normalizeToVss(decoded, car.spec.powertrain),
      "Vehicle.Chassis.Brake.PadWear": car.wear.brakePads * 100,
      "Vehicle.Chassis.Axle.Row1.Wheel.Left.Tire.Pressure": car.tyreKpa,
      "Vehicle.Acceleration.Vertical": this.verticalG(car) * GRAVITY,
      ...(car.spec.powertrain === "EV" && {
        "Vehicle.Powertrain.ElectricMotor.Temperature": car.motorTempC,
      }),
    };
    if (car.uds.length > 40) car.uds.splice(0, car.uds.length - 40);

    return {
      id: car.spec.id,
      telemetryMode: this.telemetryMode,
      drive: this.sensors(car),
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
      blockedFramesPerSec: car.quarantined ? Math.round(bus.injected) : 0,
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
        z: car.z,
        heading: car.heading,
        speedKph: car.speed * 3.6,
        gear: car.gear,
        status: this.status(car),
        dtcs: [...car.dtcs],
        tier: this.isStreaming(car) ? "streaming" : "heartbeat",
        quarantined: car.quarantined,
        inTunnel: tunnel,
        cloudLink: !tunnel,
        live: car.live !== null,
        bufferedRecords: car.buffer.records,
        parkRequested: car.parkRequested,
        crashed: car.crash !== null,
        charging:
          car.role === "charger"
            ? { kw: car.chargeKw, limitKw: thermalChargeLimitKw(car.batteryTempC) }
            : null,
        batteryTempC: car.batteryTempC,
        busLoadPct: this.bus(car).loadPct,
        firmware: car.firmware,
        wear: { ...car.wear },
        odometerKm: car.odometerKm,
        socPct: car.socPct,
      };
    });
    const r = this.rollout;
    return {
      timeS: this.timeS,
      vehicles,
      links: this.links(),
      hazards: [...this.hazards],
      roadIncidents: this.roadIncidents(),
      ecalls: this.ecalls(),
      redLights: [...this.redLights],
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
      geofences: this.geofences.map((zone) => ({
        ...zone,
        inside: this.cars.filter((c) => c.zoneVisits.has(zone.id)).length,
      })),
      violations: [...this.violations],
      corridors: this.corridors.map((c) => ({ ...c })),
      alerts: this.alerts.map((a) => ({ ...a })),
    };
  }
}
