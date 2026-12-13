import { z } from "zod";

import type { DecodedFrame, Powertrain } from "./can";
import { gearSchema } from "./can";

/**
 * Normalised signal tree, in COVESA Vehicle Signal Specification path style.
 * Every path is optional because powertrains differ and an invalid sensor reports nothing.
 */
export const vssSignalsSchema = z
  .object({
    "Vehicle.Speed": z.number(),
    "Vehicle.Powertrain.CombustionEngine.Speed": z.number(),
    "Vehicle.Powertrain.ElectricMotor.Speed": z.number(),
    "Vehicle.Powertrain.CombustionEngine.ECT": z.number(),
    "Vehicle.Powertrain.ElectricMotor.CoolantTemperature": z.number(),
    "Vehicle.Powertrain.Battery.Temperature": z.number(),
    "Vehicle.Powertrain.Battery.StateOfCharge": z.number(),
    "Vehicle.Powertrain.Transmission.SelectedGear": gearSchema,
    "Vehicle.Acceleration.Longitudinal": z.number(),
    "Vehicle.Acceleration.Lateral": z.number(),
    "Vehicle.Chassis.Accelerator.PedalPosition": z.number(),
    "Vehicle.Chassis.SteeringWheel.Angle": z.number(),
    "Vehicle.Chassis.Brake.PedalPosition": z.number(),
    "Vehicle.Chassis.Brake.PadWear": z.number(),
    "Vehicle.Chassis.Axle.Row1.Wheel.Left.Speed": z.number(),
    "Vehicle.Chassis.Axle.Row1.Wheel.Right.Speed": z.number(),
    "Vehicle.Chassis.Axle.Row2.Wheel.Left.Speed": z.number(),
    "Vehicle.Chassis.Axle.Row2.Wheel.Right.Speed": z.number(),
    "Vehicle.Chassis.Axle.Row1.Wheel.Left.Tire.Pressure": z.number(),
    "Vehicle.Powertrain.ElectricMotor.Temperature": z.number(),
    "Vehicle.Acceleration.Vertical": z.number(),
    "Vehicle.ADAS.ABS.IsEnabled": z.boolean(),
  })
  .partial();
export type VssSignals = z.infer<typeof vssSignalsSchema>;
export type VssPath = keyof VssSignals;

export const VSS_UNITS: Record<VssPath, string> = {
  "Vehicle.Speed": "km/h",
  "Vehicle.Powertrain.CombustionEngine.Speed": "rpm",
  "Vehicle.Powertrain.ElectricMotor.Speed": "rpm",
  "Vehicle.Powertrain.CombustionEngine.ECT": "°C",
  "Vehicle.Powertrain.ElectricMotor.CoolantTemperature": "°C",
  "Vehicle.Powertrain.Battery.Temperature": "°C",
  "Vehicle.Powertrain.Battery.StateOfCharge": "%",
  "Vehicle.Powertrain.Transmission.SelectedGear": "",
  "Vehicle.Acceleration.Longitudinal": "m/s²",
  "Vehicle.Acceleration.Lateral": "m/s²",
  "Vehicle.Chassis.Accelerator.PedalPosition": "%",
  "Vehicle.Chassis.SteeringWheel.Angle": "°",
  "Vehicle.Chassis.Brake.PedalPosition": "%",
  "Vehicle.Chassis.Brake.PadWear": "%",
  "Vehicle.Chassis.Axle.Row1.Wheel.Left.Speed": "km/h",
  "Vehicle.Chassis.Axle.Row1.Wheel.Right.Speed": "km/h",
  "Vehicle.Chassis.Axle.Row2.Wheel.Left.Speed": "km/h",
  "Vehicle.Chassis.Axle.Row2.Wheel.Right.Speed": "km/h",
  "Vehicle.Chassis.Axle.Row1.Wheel.Left.Tire.Pressure": "kPa",
  "Vehicle.Powertrain.ElectricMotor.Temperature": "°C",
  "Vehicle.Acceleration.Vertical": "m/s²",
  "Vehicle.ADAS.ABS.IsEnabled": "",
};

/** m/s² in one g. */
export const STANDARD_G = 9.80665;

const WHEEL_PATHS = [
  "Vehicle.Chassis.Axle.Row1.Wheel.Left.Speed",
  "Vehicle.Chassis.Axle.Row1.Wheel.Right.Speed",
  "Vehicle.Chassis.Axle.Row2.Wheel.Left.Speed",
  "Vehicle.Chassis.Axle.Row2.Wheel.Right.Speed",
] as const;

/** Maps decoded CAN values onto VSS paths. Values the bus did not carry stay absent. */
export function normalizeToVss(decoded: DecodedFrame, powertrain: Powertrain): VssSignals {
  const out: VssSignals = {};
  const ev = powertrain === "EV";
  if (decoded.rpm !== undefined) {
    out[
      ev
        ? "Vehicle.Powertrain.ElectricMotor.Speed"
        : "Vehicle.Powertrain.CombustionEngine.Speed"
    ] = decoded.rpm;
  }
  if (decoded.coolantTempC !== undefined) {
    out[
      ev
        ? "Vehicle.Powertrain.ElectricMotor.CoolantTemperature"
        : "Vehicle.Powertrain.CombustionEngine.ECT"
    ] = decoded.coolantTempC;
  }
  if (decoded.batteryTempC !== undefined && ev) {
    out["Vehicle.Powertrain.Battery.Temperature"] = decoded.batteryTempC;
    out["Vehicle.Powertrain.Battery.StateOfCharge"] = decoded.socPct;
  }
  if (decoded.gear) out["Vehicle.Powertrain.Transmission.SelectedGear"] = decoded.gear;
  if (decoded.acceleratorPct !== undefined)
    out["Vehicle.Chassis.Accelerator.PedalPosition"] = decoded.acceleratorPct;
  if (decoded.longitudinalG !== undefined && decoded.lateralG !== undefined) {
    out["Vehicle.Acceleration.Longitudinal"] = decoded.longitudinalG * STANDARD_G;
    out["Vehicle.Acceleration.Lateral"] = decoded.lateralG * STANDARD_G;
  }
  if (decoded.steeringDeg !== undefined)
    out["Vehicle.Chassis.SteeringWheel.Angle"] = decoded.steeringDeg;
  if (decoded.brakePct !== undefined) {
    out["Vehicle.Chassis.Brake.PedalPosition"] = decoded.brakePct;
    out["Vehicle.ADAS.ABS.IsEnabled"] = decoded.absEnabled;
  }
  if (decoded.wheelKph) {
    const valid = decoded.wheelKph.filter((w): w is number => w !== null);
    decoded.wheelKph.forEach((w, i) => {
      const path = WHEEL_PATHS[i];
      if (path && w !== null) out[path] = w;
    });
    if (valid.length) out["Vehicle.Speed"] = valid.reduce((a, b) => a + b, 0) / valid.length;
  }
  return out;
}
