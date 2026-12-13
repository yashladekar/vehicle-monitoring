"use client";

import { Button } from "@vehicle-monitoring/ui/components/button";
import { Pause, Play } from "lucide-react";
import { useEffect, useState } from "react";

import { downloadJson, formatAgo } from "@/lib/format";
import type { BlackBoxRecording, BlackBoxSample } from "@/simulation/protocol";
import { useSim } from "@/simulation/store";

export function BlackBoxTab({ vehicleId }: { vehicleId: string }) {
  const all = useSim((s) => s.recordings);
  const now = useSim((s) => Math.floor(s.snapshot?.timeS ?? 0));
  const recordings = all.filter((r) => r.vehicleId === vehicleId);
  const [pickedId, setPickedId] = useState<string | null>(null);
  const recording = recordings.find((r) => r.id === pickedId) ?? recordings[0];
  if (!recording)
    return (
      <p className="text-sm text-muted-foreground">
        No recordings yet. A fault, intrusion or emergency stop saves the 30 seconds before it and
        the 10 seconds after.
      </p>
    );
  return (
    <div className="space-y-3 text-xs">
      <label className="block">
        <span className="sr-only">Recording</span>
        <select
          value={recording.id}
          onChange={(e) => setPickedId(e.target.value)}
          className="h-8 w-full border bg-background px-2 text-xs outline-none focus-visible:border-ring"
        >
          {recordings.map((r) => (
            <option key={r.id} value={r.id}>
              {formatAgo(now - r.triggerS)}, {r.reason}
            </option>
          ))}
        </select>
      </label>
      <Replay key={recording.id} recording={recording} />
    </div>
  );
}

const CHANNELS: {
  title: string;
  unit: string;
  read: (s: BlackBoxSample) => number;
  range: [number, number];
}[] = [
  { title: "Speed", unit: " km/h", read: (s) => s.speedKph, range: [0, 80] },
  { title: "Brake", unit: "%", read: (s) => s.brakePct, range: [0, 100] },
  { title: "Steering", unit: "°", read: (s) => s.steeringDeg, range: [-60, 60] },
  { title: "Bus load", unit: "%", read: (s) => s.busLoadPct, range: [0, 100] },
];

function Replay({ recording }: { recording: BlackBoxRecording }) {
  const { samples, triggerS } = recording;
  const trigger = samples.reduce(
    (best, s, i) => (Math.abs(s.t - triggerS) < Math.abs(samples[best]!.t - triggerS) ? i : best),
    0,
  );
  const last = samples.length - 1;
  const [index, setIndex] = useState(trigger);
  const [playing, setPlaying] = useState(false);
  const running = playing && index < last;

  useEffect(() => {
    if (!running) return;
    // Samples are 200 ms apart, so this plays in real time.
    const timer = setInterval(() => setIndex((i) => Math.min(last, i + 1)), 200);
    return () => clearInterval(timer);
  }, [last, running]);

  const offset = samples[index]!.t - triggerS;
  const seek = (i: number) => {
    setPlaying(false);
    setIndex(i);
  };

  return (
    <>
      <Track samples={samples} index={index} trigger={trigger} />
      <div className="flex items-center gap-2.5">
        <Button
          variant="outline"
          size="icon-sm"
          aria-label={running ? "Pause replay" : "Play replay"}
          onClick={() => {
            if (index === last) setIndex(0);
            setPlaying(!running);
          }}
        >
          {running ? <Pause /> : <Play />}
        </Button>
        <input
          type="range"
          aria-label="Replay position"
          aria-valuetext={`${Math.abs(offset).toFixed(1)} seconds ${offset < 0 ? "before" : "after"} the trigger`}
          min={0}
          max={last}
          value={index}
          onChange={(e) => seek(Number(e.target.value))}
          className="min-w-0 flex-1 accent-foreground"
        />
        <span className="w-13 text-right font-semibold tabular-nums">
          {offset < -0.05 ? "−" : "+"}
          {Math.abs(offset).toFixed(1)} s
        </span>
      </div>
      <div className="space-y-2">
        {CHANNELS.map((c) => (
          <Channel
            key={c.title}
            channel={c}
            samples={samples}
            index={index}
            trigger={trigger}
            onSeek={seek}
          />
        ))}
      </div>
      <div className="flex items-center justify-between gap-3">
        <p className="text-[11px] text-muted-foreground">
          Red marks the trigger. Recordings are kept until you reload.
        </p>
        <Button
          variant="outline"
          size="sm"
          onClick={() =>
            downloadJson(`${recording.vehicleId}-${Math.round(triggerS)}s.json`, {
              note: "Simulated data",
              ...recording,
            })
          }
        >
          Export
        </Button>
      </div>
    </>
  );
}

const W = 400;
const H = 34;

function Channel({
  channel: { title, unit, read, range },
  samples,
  index,
  trigger,
  onSeek,
}: {
  channel: (typeof CHANNELS)[number];
  samples: BlackBoxSample[];
  index: number;
  trigger: number;
  onSeek: (index: number) => void;
}) {
  const values = samples.map(read);
  const lo = Math.min(range[0], ...values);
  const hi = Math.max(range[1], ...values);
  const last = Math.max(1, samples.length - 1);
  const x = (i: number) => (i / last) * W;
  const y = (v: number) => H - 2 - ((v - lo) / (hi - lo)) * (H - 4);
  const line = values
    .map((v, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)} ${y(v).toFixed(1)}`)
    .join("");
  const seekTo = (e: React.PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    onSeek(
      Math.max(0, Math.min(samples.length - 1, Math.round(((e.clientX - r.left) / r.width) * last))),
    );
  };
  return (
    <div>
      <p className="flex justify-between">
        <span>{title}</span>
        <span className="font-semibold tabular-nums">
          {Math.round(values[index]!) || 0}
          {unit}
        </span>
      </p>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        className="mt-0.5 block h-8.5 w-full cursor-crosshair bg-background"
        role="img"
        aria-label={`${title} during the recording`}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          seekTo(e);
        }}
        onPointerMove={(e) => {
          if (e.buttons !== 0) seekTo(e);
        }}
      >
        <line
          x1={x(trigger)}
          x2={x(trigger)}
          y1={0}
          y2={H}
          stroke="var(--critical)"
          strokeDasharray="3 3"
          vectorEffect="non-scaling-stroke"
        />
        <path
          d={line}
          fill="none"
          stroke="#5fa8d3"
          strokeWidth={1.75}
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
        />
        <line
          x1={x(index)}
          x2={x(index)}
          y1={0}
          y2={H}
          stroke="var(--foreground)"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
    </div>
  );
}

const TRACK_W = 400;
const TRACK_H = 130;

/** The driven path, north up, scaled to fit. */
function Track({
  samples,
  index,
  trigger,
}: {
  samples: BlackBoxSample[];
  index: number;
  trigger: number;
}) {
  const xs = samples.map((s) => s.x);
  const ys = samples.map((s) => s.y);
  const minX = Math.min(...xs);
  const maxY = Math.max(...ys);
  const width = Math.max(...xs) - minX;
  const height = maxY - Math.min(...ys);
  // The floor keeps a parked car from being magnified.
  const k = Math.min((TRACK_W - 40) / Math.max(width, 60), (TRACK_H - 30) / Math.max(height, 60));
  const project = (s: BlackBoxSample) => ({
    x: TRACK_W / 2 + (s.x - minX - width / 2) * k,
    y: TRACK_H / 2 + (maxY - s.y - height / 2) * k,
  });
  const points = (list: BlackBoxSample[]) =>
    list
      .map(project)
      .map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`)
      .join(" ");
  const car = project(samples[index]!);
  const mark = project(samples[trigger]!);
  return (
    <svg
      viewBox={`0 0 ${TRACK_W} ${TRACK_H}`}
      className="block w-full bg-background"
      role="img"
      aria-label={`Path driven, ${Math.round(Math.hypot(width, height))} metres across`}
    >
      <polyline
        points={points(samples)}
        fill="none"
        stroke="var(--input)"
        strokeWidth={5}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <polyline
        points={points(samples.slice(0, index + 1))}
        fill="none"
        stroke="#5fa8d3"
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx={mark.x} cy={mark.y} r={6} fill="none" stroke="var(--critical)" strokeWidth={1.75} />
      <circle
        cx={car.x}
        cy={car.y}
        r={4}
        fill="var(--foreground)"
        stroke="var(--background)"
        strokeWidth={2}
      />
    </svg>
  );
}
