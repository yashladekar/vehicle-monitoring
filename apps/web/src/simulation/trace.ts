import traces from "./data/drive-traces.json";

/** The sensor values that differ between a smooth simulation and a driven car. */
export type DriveSignals = {
  speedKph: number;
  rpm: number;
  acceleratorPct: number;
  brakeBar: number;
  steeringDeg: number;
  longitudinalG: number;
  lateralG: number;
};
export type DriveChannel = keyof DriveSignals;

const CHANNELS = [
  "speedKph",
  "rpm",
  "acceleratorPct",
  "brakeBar",
  "steeringDeg",
  "longitudinalG",
  "lateralG",
] as const satisfies readonly DriveChannel[];

/** Slower changes than this belong to the simulated car, so only faster ones are replayed. */
const SMOOTH_S = 0.7;
/** A clip plays at least this long before a better match may replace it, and at most this long. */
const MIN_CLIP_S = 1.5;
const MAX_CLIP_S = 8;
/** How many of the closest moments a new clip is chosen from. */
const MATCHES = 80;

type Frame = {
  speedKph: number;
  longitudinalG: number;
  /** What the trace adds to its own smooth curve: ratios for rpm and brakes, offsets for the rest. */
  texture: DriveSignals;
};
type Clip = Frame[];

const { hz } = traces;
const CLIPS: Clip[] = traces.profiles.map(({ values }) => {
  const width = traces.channels.length;
  const count = Math.floor(values.length / width);
  const column = (name: DriveChannel) => {
    const c = traces.channels.indexOf(name);
    return Array.from({ length: count }, (_, i) => values[i * width + c]! / traces.scale[c]!);
  };
  const reach = Math.round(SMOOTH_S * hz);
  const raw = Object.fromEntries(CHANNELS.map((c) => [c, column(c)])) as Record<
    DriveChannel,
    number[]
  >;
  const smooth = (list: number[], i: number) => {
    const part = list.slice(Math.max(0, i - reach), i + reach + 1);
    return part.reduce((a, b) => a + b, 0) / part.length;
  };
  return Array.from({ length: count }, (_, i) => {
    const excess = (c: DriveChannel) => raw[c][i]! - smooth(raw[c], i);
    const ratio = (c: DriveChannel, limit: number) => {
      const base = smooth(raw[c], i);
      return base < 1 ? 0 : Math.max(-limit, Math.min(limit, excess(c) / base));
    };
    return {
      speedKph: raw.speedKph[i]!,
      longitudinalG: smooth(raw.longitudinalG, i),
      texture: {
        // Filtering leaves real speed changes in here, so keep only sensor-sized ones.
        speedKph: Math.max(-0.4, Math.min(0.4, excess("speedKph"))),
        rpm: ratio("rpm", 0.08),
        acceleratorPct: excess("acceleratorPct"),
        brakeBar: ratio("brakeBar", 0.35),
        steeringDeg: excess("steeringDeg"),
        // Standing still has no slow part, and averaging would pull the last of the braking into it.
        longitudinalG: raw.speedKph[i] === 0 ? raw.longitudinalG[i]! : excess("longitudinalG"),
        lateralG: excess("lateralG"),
      },
    };
  });
});

/**
 * Plays the driven traces against one simulated car. Traffic decides the speed, so the player looks
 * for the moment in the traces with the most similar speed and acceleration and follows it from
 * there, moving on when the two drift apart.
 */
export class TracePlayer {
  private clip = 0;
  private frame = 0;
  private playedS = Infinity;

  constructor(private readonly random: () => number) {}

  advance(speedKph: number, longitudinalG: number, dt: number) {
    this.frame += dt * hz;
    this.playedS += dt;
    const here = CLIPS[this.clip]![Math.ceil(this.frame)];
    const drifted =
      !here ||
      Math.abs(here.speedKph - speedKph) > 9 ||
      Math.abs(here.longitudinalG - longitudinalG) > 0.12 ||
      (here.speedKph === 0) !== (speedKph === 0);
    if (!here || this.playedS > MAX_CLIP_S || (drifted && this.playedS > MIN_CLIP_S))
      this.seek(speedKph, longitudinalG);
  }

  private seek(speedKph: number, longitudinalG: number) {
    const matches: { clip: number; frame: number; cost: number }[] = [];
    CLIPS.forEach((clip, c) => {
      // Leaves room to play on, and for `at` to look back one simulation step.
      for (let i = hz; i < clip.length - MIN_CLIP_S * hz; i += 2) {
        if (c === this.clip && Math.abs(i - this.frame) < hz * 2) continue;
        const f = clip[i]!;
        const cost =
          ((f.speedKph - speedKph) / 6) ** 2 +
          ((f.longitudinalG - longitudinalG) / 0.06) ** 2 +
          ((f.speedKph === 0) !== (speedKph === 0) ? 9 : 0);
        matches.push({ clip: c, frame: i, cost });
      }
    });
    matches.sort((a, b) => a.cost - b.cost);
    // Any close match will do, and picking at random keeps a steady car from looping one clip.
    const pick = matches[Math.floor(this.random() * MATCHES)]!;
    this.clip = pick.clip;
    this.frame = pick.frame;
    this.playedS = 0;
  }

  /** The texture `agoS` seconds before now. */
  at(agoS = 0): DriveSignals {
    const clip = CLIPS[this.clip]!;
    const exact = Math.max(0, Math.min(clip.length - 1, this.frame - agoS * hz));
    const i = Math.floor(exact);
    const a = clip[i]!.texture;
    const b = (clip[i + 1] ?? clip[i]!).texture;
    const k = exact - i;
    const out = { ...a };
    for (const c of CHANNELS) out[c] += (b[c] - a[c]) * k;
    return out;
  }
}

/** Adds a trace's texture to a smooth signal set. */
export function withTexture(base: DriveSignals, texture: DriveSignals, ev: boolean): DriveSignals {
  return {
    speedKph: base.speedKph > 0 ? Math.max(0, base.speedKph + texture.speedKph) : 0,
    // A motor is geared straight to the wheels, so it shows far less slip than an engine.
    rpm: Math.max(0, base.rpm * (1 + texture.rpm * (ev ? 0.2 : 1))),
    acceleratorPct:
      base.acceleratorPct > 0
        ? Math.max(0, Math.min(100, base.acceleratorPct + texture.acceleratorPct))
        : 0,
    brakeBar: Math.max(0, base.brakeBar * (1 + texture.brakeBar)),
    steeringDeg: base.steeringDeg + texture.steeringDeg,
    longitudinalG: base.longitudinalG + texture.longitudinalG,
    lateralG: base.lateralG + texture.lateralG,
  };
}

/** Blends two signal sets, for the samples drawn between two simulation steps. */
export function mixSignals(a: DriveSignals, b: DriveSignals, k: number): DriveSignals {
  const out = { ...a };
  for (const c of CHANNELS) out[c] += (b[c] - a[c]) * k;
  return out;
}
