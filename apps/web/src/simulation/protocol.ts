import type {
  AttackKind,
  CanFrame,
  DtcCode,
  EcuId,
  Gear,
  Geofence,
  Hazard,
  IdsFinding,
  LatLng,
  LiveSample,
  RoadIncident,
  Severity,
  TelemetryTier,
  UdsMessage,
  VssSignals,
  Wear,
} from "@vehicle-monitoring/voc-core";

import type { RoadNetwork, RoadPoint } from "./network";
import type { DriveSignals } from "./trace";

/** Where sensor detail comes from: replayed driving traces, or smooth formulas. */
export type TelemetryMode = "trace" | "synthetic";

export type ScenarioId =
  | "can_spoof"
  | "cooling_drift"
  | "tunnel"
  | "collision"
  | "road_hazard"
  | "breakdown"
  | "red_light";

/** Ordered checkpoints the Demo Director shows while a scenario runs. */
export const SCENARIO_STEPS = {
  can_spoof: [
    { id: "flood", label: "Spoofed 0x0C0 frames flood the bus" },
    { id: "quarantine", label: "Gateway blocks, nearby cars quarantine it" },
    { id: "refused", label: "OTA refused while moving (NRC 0x22)" },
    { id: "parked", label: "Vehicle reaches Park (P)" },
    { id: "canary", label: "5% canary group verified" },
    { id: "promoted", label: "Patch promoted to 100% of the zone" },
  ],
  cooling_drift: [
    { id: "drift", label: "Cooling valve starts drifting" },
    { id: "fault", label: "P0118 stored, health score drops" },
    { id: "booked", label: "Driver approves, part found, visit booked" },
    { id: "serviced", label: "Valve replaced, score recovers" },
  ],
  tunnel: [
    { id: "approach", label: "Convoy approaches the dead zone" },
    { id: "offline", label: "Cloud link lost, logs buffer on board" },
    { id: "brake", label: "Lead car brakes hard for debris" },
    { id: "warned", label: "V2V stops the trailing cars safely" },
    { id: "synced", label: "Buffered logs sync at the exit" },
  ],
  collision: [
    { id: "approach", label: "Car approaches the junction" },
    { id: "impact", label: "Impact above 0.8 g, airbag fault B0001" },
    { id: "ecall", label: "eCall sends position and crash data" },
    { id: "warned", label: "V2V stops the trailing cars safely" },
    { id: "rerouted", label: "Nearby traffic takes another road" },
    { id: "cleared", label: "Scene cleared, road open again" },
  ],
  road_hazard: [
    { id: "approach", label: "Car heads for a waterlogged stretch" },
    { id: "strike", label: "Suspension shock and wheel slip detected" },
    { id: "denm", label: "Hazard area shared over V2X (DENM)" },
    { id: "warned", label: "Car behind is warned and slows down" },
  ],
  breakdown: [
    { id: "failing", label: "Readings go wrong on the flyover" },
    { id: "limp", label: "Fault stored, car limits its speed" },
    { id: "ticket", label: "Service ticket opened automatically" },
    { id: "parked", label: "Car leaves the flyover and stops" },
    { id: "serviced", label: "Repair done, car drives again" },
  ],
  red_light: [
    { id: "approach", label: "Car approaches a red light too fast" },
    { id: "crossed", label: "Stop line crossed on red" },
    { id: "warned", label: "Cars at the junction warned over V2V" },
    { id: "recorded", label: "Black box recording saved" },
  ],
} as const satisfies Record<ScenarioId, readonly { id: string; label: string }[]>;

export type ScenarioState = {
  id: ScenarioId;
  vehicleId: string;
  /** Completed step ids. */
  done: string[];
};

export type VehicleStatus = "healthy" | "warning" | "critical";

export type VehicleState = {
  id: string;
  x: number;
  y: number;
  /** Metres above the ground, on flyovers and bridges. */
  z: number;
  heading: number;
  speedKph: number;
  gear: Gear;
  status: VehicleStatus;
  dtcs: DtcCode[];
  tier: TelemetryTier;
  quarantined: boolean;
  inTunnel: boolean;
  cloudLink: boolean;
  /** A real car is sending this vehicle's readings. */
  live: boolean;
  bufferedRecords: number;
  parkRequested: boolean;
  /** The airbags have gone off, so the car cannot drive until it is repaired. */
  crashed: boolean;
  charging: { kw: number; limitKw: number } | null;
  batteryTempC: number;
  busLoadPct: number;
  firmware: string;
  wear: Wear;
  odometerKm: number;
  socPct: number;
};

export type GeofenceState = Geofence & { inside: number };

export type GeofenceViolation = {
  id: string;
  geofenceId: string;
  vehicleId: string;
  detail: string;
  timeS: number;
  /** Visits by this car that broke the rule. */
  count: number;
};

export type CorridorState = {
  id: string;
  priority: boolean;
  vehicles: number;
  /** Cars held at a red signal on the corridor. */
  waiting: number;
  hazards: number;
  /** Two-minute moving average, null until a car has used the corridor. */
  meanKph: number | null;
  /** The average when priority was switched on, for a before-and-after comparison. */
  baselineKph: number | null;
};

export type SecurityAlert = {
  id: string;
  vehicleId: string;
  kind: AttackKind;
  status: "open" | "contained" | "closed";
  findings: IdsFinding[];
  firstS: number;
  closedS: number | null;
  /** Time from the first injected frame to detection; null if the attack predates this visit. */
  detectedInS: number | null;
  /** Time from detection to isolation; null until then, or if it happened before this visit. */
  containedInS: number | null;
  blockedFrames: number;
};

/** Automatic emergency call after a collision. Simulated: nobody is contacted. */
export type EcallState = {
  vehicleId: string;
  phase: "detected" | "sent" | "answered" | "dispatched" | "cleared";
  timeS: number;
  speedKph: number;
  peakG: number;
  lat: number;
  lng: number;
};

export type RedLightViolation = {
  id: string;
  vehicleId: string;
  speedKph: number;
  road: string | null;
  timeS: number;
};

export type BlackBoxSample = {
  t: number;
  x: number;
  y: number;
  speedKph: number;
  accel: number;
  steeringDeg: number;
  brakePct: number;
  busLoadPct: number;
};

/** What the on-board recorder keeps around a trigger: 30 seconds before and 10 after. */
export type BlackBoxRecording = {
  id: string;
  vehicleId: string;
  reason: string;
  triggerS: number;
  samples: BlackBoxSample[];
};

export type V2xLink = {
  kind: "v2v" | "v2v_alert" | "v2v_quarantine" | "v2i";
  from: RoadPoint;
  to: RoadPoint;
  fromId: string;
  toId: string | null;
};

export type WaveSample = {
  t: number;
  rpm: number;
  acceleratorPct: number;
  brakeBar: number;
  steeringDeg: number;
  longitudinalG: number;
  lateralG: number;
  /** Suspension movement on top of gravity. */
  verticalG: number;
  wheelFl: number | null;
  busLoadPct: number;
};

/** High-resolution detail, produced only for the vehicle being watched. */
export type VehicleDetail = {
  id: string;
  telemetryMode: TelemetryMode;
  drive: DriveSignals;
  vss: VssSignals;
  ecus: { id: EcuId; state: "ok" | "degraded" | "fault" }[];
  frames: CanFrame[];
  wave: WaveSample[];
  uds: UdsMessage[];
  wear: Wear;
  odometerKm: number;
  framesPerSec: number;
  blockedFramesPerSec: number;
  v2vPeers: number;
  peerAlerts: number;
  service: "none" | "booked";
  district: string;
  cell: string;
};

export type RolloutState = {
  id: string;
  vehicleId: string;
  district: string;
  zoneFleet: number;
  stage: "canary" | "verifying" | "promoted" | "complete" | "rolled_back";
  targeted: number;
  updated: number;
};

export type Snapshot = {
  timeS: number;
  vehicles: VehicleState[];
  links: V2xLink[];
  hazards: Hazard[];
  /** Accidents and breakdowns in the simulation right now. */
  roadIncidents: RoadIncident[];
  ecalls: EcallState[];
  redLights: RedLightViolation[];
  detail: VehicleDetail | null;
  scenario: ScenarioState | null;
  rollout: RolloutState | null;
  uplink: { bytesPerSec: number; streaming: number; heartbeatBytes: number };
  geofences: GeofenceState[];
  violations: GeofenceViolation[];
  corridors: CorridorState[];
  alerts: SecurityAlert[];
};

export type SimIncident = {
  id: string;
  vehicleId: string;
  dtc: DtcCode;
  severity: Severity;
  cell: string;
  district: string;
  timeS: number;
  speedKph: number;
  busLoadPct: number;
};

export type SimEventKind =
  | "info"
  | "v2v"
  | "v2n"
  | "v2i"
  | "v2g"
  | "ota"
  | "service"
  | "security"
  | "ecall";

export type SimEvent = {
  id: number;
  timeS: number;
  kind: SimEventKind;
  vehicleId: string | null;
  text: string;
};

/** A real location the simulation runs on. */
export type Place = LatLng & { id: string; network: RoadNetwork };

export type SimCommand =
  /** Always first: decides which roads the engine is built on. Null is the demo city. */
  | { type: "init"; place: Place | null }
  | { type: "watch"; vehicleId: string | null }
  | { type: "scenario"; scenario: ScenarioId }
  | { type: "inject"; vehicleId: string; dtc: DtcCode }
  | { type: "safe_stop"; vehicleId: string }
  | { type: "resume"; vehicleId: string }
  | { type: "ota_refused"; vehicleId: string; reason: string }
  | {
      type: "ota_start";
      rolloutId: string;
      vehicleId: string;
      district: string;
      zoneFleet: number;
      version: string;
    }
  | { type: "ota_promote"; rolloutId: string }
  | { type: "ota_rollback"; rolloutId: string; reason: string }
  | { type: "service_booked"; vehicleId: string; dtc: DtcCode }
  | { type: "service_completed"; vehicleId: string; dtc: DtcCode }
  /** Someone else in the workspace dealt with this fault. A version means they patched the car. */
  | { type: "fault_cleared"; vehicleId: string; dtc: DtcCode; version?: string }
  | {
      type: "restore";
      hazards: Hazard[];
      patched: { vehicleId: string; version: string }[];
      faults: { vehicleId: string; dtc: DtcCode; scheduled: boolean }[];
    }
  /** Replaces the zones drawn by the user; the city's own zones always apply. */
  | { type: "geofences"; zones: Geofence[] }
  | { type: "corridor_priority"; corridorId: string; enabled: boolean }
  | { type: "uds"; vehicleId: string; bytes: number[] }
  | { type: "attack"; vehicleId: string; kind: AttackKind }
  | { type: "isolate"; vehicleId: string }
  | { type: "evict_node"; vehicleId: string }
  | { type: "telemetry_mode"; mode: TelemetryMode }
  /** Readings from a real car, `ageMs` after the server received them. */
  | { type: "live"; vehicleId: string; sample: LiveSample; ageMs: number }
  /** Off for viewers of a workspace: faults made up on their page would be in nobody else's. */
  | { type: "background_activity"; enabled: boolean }
  | { type: "speed"; factor: number }
  | { type: "reset" };

export type SimMessage =
  | { type: "snapshot"; snapshot: Snapshot }
  | { type: "event"; event: SimEvent }
  | { type: "incident"; incident: SimIncident }
  | { type: "incident_resolved"; vehicleId: string; dtc: DtcCode }
  | { type: "hazard"; hazard: Hazard }
  /** A fault that needs a garage now. The page books the visit. */
  | { type: "service_ticket"; vehicleId: string; dtc: DtcCode }
  | { type: "recording"; recording: BlackBoxRecording }
  | { type: "scenario_started"; scenario: ScenarioId; vehicleId: string }
  | {
      type: "canary_reported";
      rolloutId: string;
      health: { sampled: number; failed: number; meanBusLoadPct: number };
    };
