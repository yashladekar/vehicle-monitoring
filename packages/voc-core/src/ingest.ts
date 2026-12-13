import { z } from "zod";

import { vehicleIdSchema } from "./fleet";
import { STANDARD_G, vssSignalsSchema } from "./vss";

/** A car whose newest sample is older than this goes back to being simulated. */
export const LIVE_STALE_MS = 5000;

const within = (min: number, max: number) => z.number().min(min).max(max).optional();

/** Readings from a real car, in the units the simulator uses. Absent means the car did not say. */
export const liveSampleSchema = z.object({
  speedKph: within(0, 400),
  rpm: within(0, 25_000),
  acceleratorPct: within(0, 100),
  brakePct: within(0, 100),
  steeringDeg: within(-1080, 1080),
  longitudinalG: within(-4, 4),
  lateralG: within(-4, 4),
  coolantTempC: within(-40, 215),
  socPct: within(0, 100),
});
export type LiveSample = z.infer<typeof liveSampleSchema>;

/** OBD-II mode 01 PIDs, already converted to the units in the standard. Others are ignored. */
export const obdReadingsSchema = z.object({
  /** Coolant temperature, °C. */
  "05": z.number(),
  /** Engine speed, rpm. */
  "0C": z.number(),
  /** Vehicle speed, km/h. */
  "0D": z.number(),
  /** Throttle position, %. */
  "11": z.number(),
  /** Relative accelerator pedal position, %. Preferred over the throttle plate. */
  "5A": z.number(),
  /** Hybrid or EV battery charge, %. */
  "5B": z.number(),
}).partial();

/** What an ESP32 or ELM327 bridge posts: OBD-II readings, VSS signals or both. VSS wins. */
export const telemetryIngestSchema = z
  .object({
    demoSessionId: z.uuid(),
    vehicleId: vehicleIdSchema,
    obd: obdReadingsSchema.optional(),
    vss: vssSignalsSchema.optional(),
  })
  .transform(({ demoSessionId, vehicleId, obd = {}, vss = {} }, ctx) => {
    const inG = (v: number | undefined) => (v === undefined ? undefined : v / STANDARD_G);
    const result = liveSampleSchema.safeParse({
      speedKph: vss["Vehicle.Speed"] ?? obd["0D"],
      rpm:
        vss["Vehicle.Powertrain.CombustionEngine.Speed"] ??
        vss["Vehicle.Powertrain.ElectricMotor.Speed"] ??
        obd["0C"],
      acceleratorPct: vss["Vehicle.Chassis.Accelerator.PedalPosition"] ?? obd["5A"] ?? obd["11"],
      brakePct: vss["Vehicle.Chassis.Brake.PedalPosition"],
      steeringDeg: vss["Vehicle.Chassis.SteeringWheel.Angle"],
      longitudinalG: inG(vss["Vehicle.Acceleration.Longitudinal"]),
      lateralG: inG(vss["Vehicle.Acceleration.Lateral"]),
      coolantTempC:
        vss["Vehicle.Powertrain.CombustionEngine.ECT"] ??
        vss["Vehicle.Powertrain.ElectricMotor.CoolantTemperature"] ??
        obd["05"],
      socPct: vss["Vehicle.Powertrain.Battery.StateOfCharge"] ?? obd["5B"],
    });
    if (!result.success) {
      for (const { path, message } of result.error.issues)
        ctx.addIssue({ code: "custom", path, message });
      return z.NEVER;
    }
    const sample = Object.fromEntries(
      Object.entries(result.data).filter(([, v]) => v !== undefined),
    ) as LiveSample;
    if (Object.keys(sample).length === 0) {
      ctx.addIssue({ code: "custom", message: "Send at least one supported OBD-II or VSS reading" });
      return z.NEVER;
    }
    return { demoSessionId, vehicleId, sample };
  });
