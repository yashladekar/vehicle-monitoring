import { DTC_CATALOG, type DtcCode, type Powertrain, type TwinPart, type Wear } from "@vehicle-monitoring/voc-core";

export type PartStatus = "ok" | "warning" | "critical";

export type TwinProps = {
  powertrain: Powertrain;
  status: Partial<Record<TwinPart, PartStatus>>;
  selectedPart: TwinPart | null;
  onSelectPart?: (part: TwinPart | null) => void;
  /** Draws life-remaining rings on the wheels when provided. */
  wear?: Wear;
  compact?: boolean;
  /** Latest sensor values: the body leans and the front wheels turn with them. */
  motion?: () => { steeringDeg: number; longitudinalG: number; lateralG: number } | null;
};

export const PART_LABELS: Record<TwinPart, string> = {
  gateway_ecu: "Gateway ECU",
  engine_ecm: "Engine / inverter ECM",
  hv_battery: "High-voltage battery",
  cooling_valve: "Cooling valve",
  esc_brakes: "ESC and brakes",
  front_left_tyre: "Front left tyre",
  airbag_module: "Airbag module",
  front_radar: "Front radar",
};

/** Which parts glow, derived from stored faults and the battery running hot. */
export function partStatus(dtcs: readonly DtcCode[], batteryTempC = 0) {
  const status: Partial<Record<TwinPart, PartStatus>> = {};
  if (batteryTempC > 42) status.hv_battery = "warning";
  for (const code of dtcs) {
    const { part, severity } = DTC_CATALOG[code];
    if (status[part] !== "critical") status[part] = severity;
  }
  return status;
}
