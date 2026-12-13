/**
 * Writes src/simulation/data/drive-traces.json: three short drives that behave like logged OBD-II
 * data. They are modelled, NOT recorded. A driver model follows a speed plan through a six-speed
 * drivetrain, and the sensors add idle hunting, pedal corrections, brake modulation, road noise
 * and the rounding a real log has. The output is fixed by the seed.
 *
 * To use a real recording, resample it to 10 Hz with the same channels and add it to the file as
 * another profile. Nothing else needs to change.
 */
import { writeFileSync } from "node:fs";

const HZ = 10;
const DT = 1 / HZ;
const CHANNELS = ["speedKph", "rpm", "acceleratorPct", "brakeBar", "steeringDeg", "longitudinalG", "lateralG"];
/** Stored as whole numbers: value times scale. */
const SCALE = [100, 1, 10, 10, 10, 1000, 1000];

let state = 20260714;
const random = () => {
  state = (state + 0x6d2b79f5) >>> 0;
  let t = state;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const normal = () => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

/** Upshift speeds in km/h, and engine rpm per km/h in each gear. */
const UPSHIFT = [17, 32, 48, 66, 88];
const RPM_PER_KPH = [118, 68, 47, 35, 27, 22];

/** `plan` is [seconds, target km/h] points; `roughness` scales road vibration. */
function drive(id, label, plan, { roughness, sharpness = 1 }) {
  const values = [];
  let kph = plan[0][1];
  let accel = 0;
  let pedal = 0;
  let pedalAim = 0;
  let brake = 0;
  let brakeAim = 0;
  let nextCorrection = 0;
  let gear = Math.max(0, UPSHIFT.filter((s) => kph > s).length);
  let shiftLeft = 0;
  let rpm = 800;
  let idle = 0;
  let steer = 0;
  let steerAim = 0;
  let nextSteer = 0;
  let vibration = 0;
  let sway = 0;
  const end = plan.at(-1)[0];
  for (let i = 0; i < end * HZ; i++) {
    const t = i * DT;
    const k = plan.findIndex(([at]) => at > t);
    const [t0, v0] = plan[k - 1];
    const [t1, v1] = plan[k];
    const aim = v0 + ((v1 - v0) * (t + 0.6 - t0)) / (t1 - t0);
    // People move a pedal, hold it, then correct it. They do not steer a smooth curve.
    if (t >= nextCorrection) {
      nextCorrection = t + 0.35 + random() * 0.9;
      const wanted = clamp((aim - kph) / 3.6 / 1.1, -8, 2.6) * sharpness;
      const holding = 5 + kph * 0.13;
      pedalAim = wanted > -0.25 ? clamp(holding + wanted * 17 + normal() * 2.2, 0, 95) : 0;
      brakeAim = wanted < -0.35 ? clamp(-wanted * 11 + normal() * 1.6, 1.5, 95) : 0;
      if (aim < 1.5 && kph < 4) [pedalAim, brakeAim] = [0, 13 + normal()];
    }
    pedal += (pedalAim - pedal) * 0.45;
    brake += (brakeAim - brake) * (brakeAim > brake ? 0.5 : 0.35);
    if (brake < 0.25) brake = 0;

    if (shiftLeft > 0) shiftLeft -= DT;
    else if (gear < 5 && kph > UPSHIFT[gear] + pedal * 0.08) [gear, shiftLeft] = [gear + 1, 0.4];
    else if (gear > 0 && kph < UPSHIFT[gear - 1] - 6) [gear, shiftLeft] = [gear - 1, 0.3];
    const drivePull = shiftLeft > 0 ? 0.35 : 1;
    const force =
      ((pedal - 5 - kph * 0.13) / 17) * drivePull - brake / 11 - (pedal < 1 && kph > 8 ? 0.35 : 0);
    accel += (force - accel) * 0.5;
    kph = Math.max(0, kph + accel * 3.6 * DT);
    if (kph < 0.4 && brake > 0) [kph, accel] = [0, 0];

    idle = idle * 0.86 + normal() * 9;
    const locked = kph * RPM_PER_KPH[gear];
    const slip = pedal * (gear < 2 ? 11 : 4);
    const rpmAim = Math.max(790 + idle, locked + slip + (shiftLeft > 0 ? 130 : 0));
    rpm += (rpmAim - rpm) * 0.6 + (kph > 1 ? normal() * 11 : 0);

    if (t >= nextSteer) {
      nextSteer = t + 0.3 + random() * 1.3;
      steerAim = kph < 1 ? steer * 0.9 : normal() * (kph < 45 ? 5.5 : 1.8);
    }
    steer += (steerAim - steer) * 0.3 + (kph > 1 ? normal() * 0.12 : 0);

    const road = roughness * Math.min(1, kph / 30);
    vibration = vibration * 0.35 + normal() * (0.0025 + 0.014 * road);
    sway = sway * 0.5 + normal() * (0.002 + 0.011 * road);
    const v = kph / 3.6;
    const yaw = (v * Math.tan(((steer / 15) * Math.PI) / 180)) / 2.9;
    const sample = [
      kph > 0 ? kph + normal() * 0.09 : 0,
      Math.round(rpm * 4) / 4,
      pedal,
      brake > 0 ? Math.max(0, brake + normal() * 0.18) : 0,
      steer,
      accel / 9.81 + vibration,
      (v * yaw) / 9.81 + sway,
    ];
    values.push(...sample.map((x, c) => Math.round(x * SCALE[c]) || 0));
  }
  return { id, label, source: "modelled", values };
}

const profiles = [
  drive("city", "City stop-and-go", [
    [0, 0], [6, 0], [13, 34], [20, 41], [27, 38], [34, 0], [44, 0], [52, 46], [66, 52], [74, 30],
    [80, 33], [88, 0], [96, 0], [106, 50], [124, 48], [132, 22], [140, 45], [150, 0], [156, 0],
  ], { roughness: 1 }),
  drive("highway", "Highway cruise", [
    [0, 58], [12, 62], [26, 84], [50, 92], [66, 88], [80, 97], [100, 94], [112, 70], [120, 66],
  ], { roughness: 0.7 }),
  drive("hard_braking", "Hard braking", [
    [0, 54], [6, 56], [8.4, 0], [13, 0], [21, 44], [27, 47], [29, 8], [33, 10], [40, 40], [44, 40],
  ], { roughness: 1, sharpness: 1.5 }),
];

writeFileSync(
  new URL("../src/simulation/data/drive-traces.json", import.meta.url),
  `${JSON.stringify({
    note: "Modelled on how logged OBD-II drives behave. Not a recording. Built by scripts/build-traces.mjs.",
    hz: HZ,
    channels: CHANNELS,
    scale: SCALE,
    profiles,
  })}\n`,
);
