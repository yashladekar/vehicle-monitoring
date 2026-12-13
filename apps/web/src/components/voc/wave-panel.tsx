"use client";

import { GATEWAY_FLOOD_LOAD_PCT } from "@vehicle-monitoring/voc-core";
import { useState } from "react";

import type { WaveSample } from "@/simulation/protocol";

const WINDOW_S = 12;
const W = 400;
const H = 46;

type Strip = {
  key: string;
  title: string;
  id: string;
  unit: string;
  read: (s: WaveSample) => number | null;
  /** Fixed floor for the scale, so a steady signal does not look like noise. */
  range?: [number, number];
  /** For signals whose detail a fixed scale would flatten: fits the data, at least this wide. */
  span?: number;
  digits?: number;
  limit?: number;
};

const STRIPS: Strip[] = [
  {
    key: "rpm",
    title: "Engine or motor speed",
    id: "0x0C0",
    unit: "rpm",
    read: (s) => s.rpm,
    span: 900,
  },
  {
    key: "accelerator",
    title: "Accelerator pedal",
    id: "0x0C0",
    unit: "%",
    read: (s) => s.acceleratorPct,
    range: [0, 40],
  },
  {
    key: "brake",
    title: "Brake pressure",
    id: "0x1C0",
    unit: "bar",
    read: (s) => s.brakeBar,
    range: [0, 30],
    digits: 1,
  },
  {
    key: "longitudinal",
    title: "Forward acceleration",
    id: "0x1B0",
    unit: "g",
    read: (s) => s.longitudinalG,
    range: [-0.25, 0.25],
    digits: 2,
  },
  {
    key: "lateral",
    title: "Sideways acceleration",
    id: "0x1B0",
    unit: "g",
    read: (s) => s.lateralG,
    range: [-0.15, 0.15],
    digits: 2,
  },
  {
    key: "vertical",
    title: "Suspension shock",
    id: "wheel sensor",
    unit: "g",
    read: (s) => s.verticalG,
    range: [-0.5, 0.5],
    digits: 2,
  },
  {
    key: "steering",
    title: "Steering angle",
    id: "0x0D0",
    unit: "°",
    read: (s) => s.steeringDeg,
    range: [-20, 20],
  },
  {
    key: "wheel",
    title: "Front-left wheel",
    id: "0x1A0",
    unit: "km/h",
    read: (s) => s.wheelFl,
    range: [0, 130],
  },
  {
    key: "load",
    title: "CAN bus load",
    id: "500 kbit/s",
    unit: "%",
    read: (s) => s.busLoadPct,
    range: [0, 100],
    limit: GATEWAY_FLOOD_LOAD_PCT,
  },
];

const format = (v: number | null, unit: string, digits = 0) => {
  if (v === null) return "0xFFFF";
  // Adding zero turns a rounded -0 into 0.
  const rounded = Number(v.toFixed(digits)) + 0;
  const text = rounded.toLocaleString("en-US", { minimumFractionDigits: digits });
  return unit === "°" ? `${text}°` : `${text} ${unit}`;
};

/** Stacked strips on one shared time axis, with a crosshair that reads all of them. */
export function WavePanel({ wave }: { wave: WaveSample[] }) {
  // Seconds before the newest sample, so the crosshair holds still while data scrolls.
  const [cursor, setCursor] = useState<number | null>(null);
  const end = wave.at(-1)?.t ?? 0;
  const picked =
    cursor === null
      ? wave.at(-1)
      : wave.reduce<WaveSample | undefined>(
          (best, s) =>
            !best || Math.abs(s.t - (end - cursor)) < Math.abs(best.t - (end - cursor)) ? s : best,
          undefined,
        );

  return (
    <div
      className="space-y-2.5"
      onPointerMove={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        setCursor((1 - Math.min(1, Math.max(0, (e.clientX - r.left) / r.width))) * WINDOW_S);
      }}
      onPointerLeave={() => setCursor(null)}
    >
      {STRIPS.map((strip) => (
        <WaveStrip key={strip.key} strip={strip} wave={wave} end={end} cursor={cursor} picked={picked} />
      ))}
      <p className="flex justify-between text-[11px] text-muted-foreground tabular-nums">
        <span>{WINDOW_S} s ago</span>
        <span>{cursor === null ? "now" : `${cursor.toFixed(1)} s ago`}</span>
      </p>
    </div>
  );
}

function WaveStrip({
  strip,
  wave,
  end,
  cursor,
  picked,
}: {
  strip: Strip;
  wave: WaveSample[];
  end: number;
  cursor: number | null;
  picked: WaveSample | undefined;
}) {
  let [lo, hi] = strip.range ?? [Infinity, -Infinity];
  for (const s of wave) {
    const v = strip.read(s);
    if (v === null) continue;
    lo = Math.min(lo, v);
    hi = Math.max(hi, v);
  }
  if (strip.span !== undefined && lo <= hi) {
    const pad = Math.max(0, strip.span - (hi - lo)) / 2;
    [lo, hi] = [Math.max(0, lo - pad), hi + pad];
  }
  const x = (t: number) => W - ((end - t) / WINDOW_S) * W;
  const y = (v: number) => H - 2 - ((v - lo) / (hi - lo || 1)) * (H - 4);

  let d = "";
  let pen = false;
  for (const s of wave) {
    const v = strip.read(s);
    if (v === null) {
      pen = false;
      continue;
    }
    d += `${pen ? "L" : "M"}${x(s.t).toFixed(1)} ${y(v).toFixed(1)}`;
    pen = true;
  }
  const value = picked ? strip.read(picked) : null;
  const over = strip.limit !== undefined && value !== null && value > strip.limit;
  const invalid = picked !== undefined && value === null;

  return (
    <div>
      <div className="flex items-baseline justify-between text-xs">
        <span>
          {strip.title} <span className="font-mono text-[11px] text-muted-foreground">{strip.id}</span>
          {strip.span !== undefined && lo <= hi && (
            <span className="ml-2 text-[11px] text-muted-foreground tabular-nums">
              scale {Math.round(lo).toLocaleString("en-US")} to {Math.round(hi).toLocaleString("en-US")}
            </span>
          )}
        </span>
        <span className={`font-semibold tabular-nums ${over || invalid ? "text-critical" : ""}`}>
          {picked ? format(value, strip.unit, strip.digits) : "–"}
        </span>
      </div>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        className="mt-1 block h-11.5 w-full bg-background"
        role="img"
        aria-label={`${strip.title}, last ${WINDOW_S} seconds`}
      >
        {lo < 0 && (
          <line x1={0} x2={W} y1={y(0)} y2={y(0)} stroke="var(--border)" vectorEffect="non-scaling-stroke" />
        )}
        {strip.limit !== undefined && (
          <line
            x1={0}
            x2={W}
            y1={y(strip.limit)}
            y2={y(strip.limit)}
            stroke="var(--critical)"
            strokeOpacity={0.6}
            strokeDasharray="4 4"
            vectorEffect="non-scaling-stroke"
          />
        )}
        <path
          d={d}
          fill="none"
          stroke={over ? "var(--critical)" : "#5fa8d3"}
          strokeWidth={1.75}
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
        />
        {cursor !== null && (
          <line
            x1={W - (cursor / WINDOW_S) * W}
            x2={W - (cursor / WINDOW_S) * W}
            y1={0}
            y2={H}
            stroke="var(--muted-foreground)"
            vectorEffect="non-scaling-stroke"
          />
        )}
      </svg>
    </div>
  );
}
