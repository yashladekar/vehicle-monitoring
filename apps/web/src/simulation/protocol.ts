import type {
  CanFrame,
  DtcCode,
  EcuId,
  Gear,
  Hazard,
  Severity,
  TelemetryTier,
  UdsMessage,
  VssSignals,
  Wear,
} from "@vehicle-monitoring/voc-core";

export type ScenarioId = "can_spoof" | "cooling_drift" | "tunnel";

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
    { id: "booked", label: "Part reserved and service booked" },
    { id: "serviced", label: "Valve replaced, score recovers" },
  ],
  tunnel: [
    { id: "approach", label: "Convoy approaches the river tunnel" },
    { id: "offline", label: "Cloud link lost, logs buffer on board" },
    { id: "brake", label: "Lead car brakes hard for debris" },
    { id: "warned", label: "V2V stops the trailing cars safely" },
    { id: "synced", label: "Buffered logs sync at the exit" },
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
  heading: number;
  speedKph: number;
  gear: Gear;
  status: VehicleStatus;
  dtcs: DtcCode[];
  tier: TelemetryTier;
  quarantined: boolean;
  inTunnel: boolean;
  cloudLink: boolean;
  bufferedRecords: number;
  parkRequested: boolean;
  charging: { kw: number; limitKw: number } | null;
  batteryTempC: number;
  busLoadPct: number;
  firmware: string;
};

export type V2xLink = {
  kind: "v2v" | "v2v_alert" | "v2v_quarantine" | "v2i";
  from: { x: number; y: number };
  to: { x: number; y: number };
  fromId: string;
  toId: string | null;
};

export type WaveSample = {
  t: number;
  rpm: number;
  steeringDeg: number;
  wheelFl: number | null;
  busLoadPct: number;
};

/** High-resolution detail, produced only for the vehicle being watched. */
export type VehicleDetail = {
  id: string;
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
  detail: VehicleDetail | null;
  scenario: ScenarioState | null;
  rollout: RolloutState | null;
  uplink: { bytesPerSec: number; streaming: number; heartbeatBytes: number };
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
  | "security";

export type SimEvent = {
  id: number;
  timeS: number;
  kind: SimEventKind;
  vehicleId: string | null;
  text: string;
};

export type SimCommand =
  | { type: "watch"; vehicleId: string | null }
  | { type: "scenario"; scenario: ScenarioId }
  | { type: "inject"; vehicleId: string; dtc: DtcCode }
  | { type: "safe_stop"; vehicleId: string }
  | { type: "resume"; vehicleId: string }
  | { type: "ota_refused"; vehicleId: string }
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
  | {
      type: "restore";
      hazards: Hazard[];
      patched: { vehicleId: string; version: string }[];
      faults: { vehicleId: string; dtc: DtcCode; scheduled: boolean }[];
    }
  | { type: "speed"; factor: number }
  | { type: "reset" };

export type SimMessage =
  | { type: "snapshot"; snapshot: Snapshot }
  | { type: "event"; event: SimEvent }
  | { type: "incident"; incident: SimIncident }
  | { type: "incident_resolved"; vehicleId: string; dtc: DtcCode }
  | { type: "hazard"; hazard: Hazard }
  | { type: "scenario_started"; scenario: ScenarioId; vehicleId: string }
  | {
      type: "canary_reported";
      rolloutId: string;
      health: { sampled: number; failed: number; meanBusLoadPct: number };
    };
