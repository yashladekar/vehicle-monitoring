"use client";

import { cn } from "@vehicle-monitoring/ui/lib/utils";
import { useMemo, useRef, useState } from "react";

import { formatCount } from "@/lib/format";

export const ATTACK_COLOR = {
  flood: "var(--flood)",
  fuzz: "var(--fuzz)",
  replay: "var(--replay)",
} as const;

export const SEVERITY_COLOR = {
  critical: "var(--critical)",
  high: "var(--warning)",
  medium: "var(--muted-foreground)",
} as const;

export const OUTCOME_COLOR = {
  unresolved: "var(--muted-foreground)",
  true_positive: "var(--critical)",
  exercise: "var(--signal)",
  false_positive: "var(--warning)",
} as const;

/** A round axis maximum that divides into whole-number steps. */
export function niceScale(max: number) {
  if (max <= 4) return { top: 4, step: 2 };
  const power = 10 ** Math.floor(Math.log10(max));
  const top = [1, 2, 4, 6, 8, 10].map((m) => m * power).find((t) => t >= max)!;
  return { top, step: top / 2 };
}

const percent = (value: number, top: number) => `${(value / top) * 100}%`;

export function Sparkline({
  values,
  className,
  color = "var(--foreground)",
  height = 28,
}: {
  values: number[];
  className?: string;
  color?: string;
  height?: number;
}) {
  const width = 100;
  const max = Math.max(...values, 1);
  const step = values.length > 1 ? width / (values.length - 1) : width;
  const points = values.map((v, i) => `${(i * step).toFixed(2)},${(height - (v / max) * height).toFixed(2)}`);
  const line = `M ${points.join(" L ")}`;
  const area = `${line} L ${width},${height} L 0,${height} Z`;
  return (
    <svg
      aria-hidden
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      className={cn("h-7 w-full overflow-visible", className)}
      style={{ height }}
    >
      <path d={area} fill={color} opacity={0.14} />
      <path
        d={line}
        fill="none"
        stroke={color}
        strokeWidth={1.5}
        vectorEffect="non-scaling-stroke"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export type ChartSeries = { label: string; color: string };
export type ChartPoint = { label: string; values: number[]; total: number };

/** Stacked area chart. One band per series, drawn in the order the series are given. */
export function StackedAreaChart({
  data,
  series,
  caption,
  height = 210,
  labelEvery,
  onRangeSelect,
}: {
  data: ChartPoint[];
  series: ChartSeries[];
  caption?: string;
  height?: number;
  labelEvery?: number;
  onRangeSelect?: (start: number, end: number) => void;
}) {
  const plotRef = useRef<HTMLDivElement>(null);
  const brushRef = useRef<{ start: number; end: number } | null>(null);
  const [active, setActive] = useState<number | null>(null);
  const [brush, setBrush] = useState<{ start: number; end: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const { top, step } = useMemo(() => niceScale(Math.max(...data.map((d) => d.total), 0)), [data]);
  const every = labelEvery ?? Math.max(1, Math.ceil(data.length / 8));
  const x = (i: number) => (data.length > 1 ? (i / (data.length - 1)) * 100 : 50);
  const y = (value: number) => 100 - (value / top) * 100;

  const indexAt = (clientX: number) => {
    const rect = plotRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return 0;
    const ratio = (clientX - rect.left) / rect.width;
    return Math.min(data.length - 1, Math.max(0, Math.floor(ratio * data.length)));
  };
  const startBrush = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!onRangeSelect || event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const index = indexAt(event.clientX);
    const next = { start: index, end: index };
    brushRef.current = next;
    setBrush(next);
    setDragging(true);
    setActive(null);
  };
  const moveBrush = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging || !brushRef.current) return;
    const next = { ...brushRef.current, end: indexAt(event.clientX) };
    brushRef.current = next;
    setBrush(next);
  };
  const endBrush = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
    setDragging(false);
    const selected = brushRef.current;
    brushRef.current = null;
    setBrush(null);
    if (!selected) return;
    const from = Math.min(selected.start, selected.end);
    const to = Math.max(selected.start, selected.end);
    if (to - from >= 1) onRangeSelect?.(from, to);
  };

  const bands = useMemo(() => {
    const baseline = data.map(() => 0);
    return series.map((s, seriesIndex) => {
      const upper = data.map((d, i) => baseline[i]! + (d.values[seriesIndex] ?? 0));
      const forward = upper.map((v, i) => `${x(i).toFixed(2)} ${y(v).toFixed(2)}`);
      const back = [...baseline]
        .map((v, i) => `${x(i).toFixed(2)} ${y(v).toFixed(2)}`)
        .reverse();
      for (let i = 0; i < baseline.length; i++) baseline[i] = upper[i]!;
      return { color: s.color, area: `M ${forward.join(" L ")} L ${back.join(" L ")} Z`, line: `M ${forward.join(" L ")}` };
    });
  }, [data, series, top]);

  const shown = active === null || brush ? null : data[active]!;

  if (data.length === 0) return null;
  return (
    <figure className="min-w-0">
      <figcaption className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-xs">
        {caption && <span className="text-muted-foreground">{caption}</span>}
        <span className="flex flex-wrap gap-x-3 gap-y-1">
          {series.map((s) => (
            <span key={s.label} className="inline-flex items-center gap-1.5">
              <span aria-hidden className="size-2 rounded-[1px]" style={{ backgroundColor: s.color }} />
              {s.label}
            </span>
          ))}
        </span>
      </figcaption>
      <div className="mt-3 grid grid-cols-[2.25rem_minmax(0,1fr)] gap-x-1.5">
        <div className="relative" style={{ height }} aria-hidden>
          {[0, step, top].map((v) => (
            <span
              key={v}
              className="absolute right-0 -translate-y-1/2 text-[10px] text-muted-foreground tabular-nums"
              style={{ bottom: percent(v, top) }}
            >
              {formatCount(v)}
            </span>
          ))}
        </div>
        <div
          ref={plotRef}
          className={cn("relative", onRangeSelect && "cursor-crosshair touch-none")}
          style={{ height }}
          onPointerDown={startBrush}
          onPointerMove={moveBrush}
          onPointerUp={endBrush}
          onPointerCancel={endBrush}
        >
          {[0, step, top].map((v) => (
            <div
              key={v}
              aria-hidden
              className="absolute inset-x-0 border-t border-border/70"
              style={{ bottom: percent(v, top) }}
            />
          ))}
          <svg
            aria-hidden
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
            className="absolute inset-0 size-full overflow-visible"
          >
            {bands.map((band, i) => (
              <g key={series[i]!.label}>
                <path d={band.area} fill={band.color} opacity={0.16} />
                <path
                  d={band.line}
                  fill="none"
                  stroke={band.color}
                  strokeWidth={1.5}
                  strokeLinejoin="round"
                  vectorEffect="non-scaling-stroke"
                />
              </g>
            ))}
          </svg>
          <div
            className="absolute inset-0 flex"
            onPointerLeave={() => {
              if (!dragging) setActive(null);
            }}
          >
            {data.map((d, i) => (
              <button
                key={i}
                type="button"
                aria-label={`${d.label}: ${series.map((s, n) => `${d.values[n] ?? 0} ${s.label}`).join(", ")}`}
                onPointerEnter={() => {
                  if (!dragging) setActive(i);
                }}
                onFocus={() => setActive(i)}
                onBlur={() => setActive(null)}
                className={cn(
                  "h-full flex-1 outline-none focus-visible:bg-foreground/5",
                  onRangeSelect ? "cursor-crosshair" : "cursor-default",
                  active === i && "bg-foreground/5",
                )}
              />
            ))}
          </div>
          {brush && (
            <div
              aria-hidden
              className="pointer-events-none absolute inset-y-0 z-20 bg-foreground/10 ring-1 ring-foreground/30"
              style={{
                left: `${(Math.min(brush.start, brush.end) / data.length) * 100}%`,
                width: `${((Math.abs(brush.end - brush.start) + 1) / data.length) * 100}%`,
              }}
            />
          )}
          {active !== null && !brush && (
            <span
              aria-hidden
              className="pointer-events-none absolute inset-y-0 w-px bg-foreground/30"
              style={{ left: `calc(${x(active)}% - 0.5px)` }}
            />
          )}
          {shown && (
            <div
              className="pointer-events-none absolute top-0 z-10 border bg-popover px-3 py-2 text-xs whitespace-nowrap shadow-md"
              style={
                active! < data.length / 2
                  ? { left: `${x(active!)}%` }
                  : { right: `${100 - x(active!)}%` }
              }
            >
              <p className="text-muted-foreground">{shown.label}</p>
              {series.map((s, i) => (
                <p key={s.label} className="mt-1 flex items-center gap-2">
                  <span aria-hidden className="h-0.5 w-3" style={{ backgroundColor: s.color }} />
                  <span className="font-semibold tabular-nums">{shown.values[i] ?? 0}</span>
                  <span className="text-muted-foreground">{s.label}</span>
                </p>
              ))}
            </div>
          )}
        </div>
        <div />
        <div aria-hidden className="mt-1 flex text-[10px] text-muted-foreground tabular-nums">
          {data.map((d, i) => (
            <span key={i} className="flex flex-1 justify-center overflow-visible whitespace-nowrap">
              <span className="w-0 text-center">
                <span className="inline-block -translate-x-1/2">{i % every === 0 && d.label}</span>
              </span>
            </span>
          ))}
        </div>
      </div>
      <details className="mt-3 text-xs">
        <summary className="cursor-pointer text-muted-foreground hover:text-foreground">
          Show as a table
        </summary>
        <table className="mt-2 w-full max-w-lg tabular-nums">
          <thead>
            <tr className="border-b text-left text-muted-foreground">
              <th className="py-1 font-normal">Time</th>
              {series.map((s) => (
                <th key={s.label} className="py-1 text-right font-normal">
                  {s.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data.map((d, i) => (
              <tr key={i} className="border-b last:border-b-0">
                <td className="py-1">{d.label}</td>
                {series.map((s, n) => (
                  <td key={s.label} className="py-1 text-right">
                    {d.values[n] ?? 0}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  );
}

export function BarList({
  items,
  empty = "Nothing to show yet.",
}: {
  items: { label: string; value: number; color?: string; hint?: string }[];
  empty?: string;
}) {
  const max = Math.max(...items.map((i) => i.value), 1);
  if (items.every((i) => i.value === 0)) {
    return <p className="px-4 pb-4 text-sm text-muted-foreground">{empty}</p>;
  }
  return (
    <ul className="divide-y divide-border/60">
      {items.map((item) => (
        <li key={item.label} className="px-4 py-2.5">
          <div className="flex items-baseline justify-between gap-3 text-sm">
            <span className="truncate">{item.label}</span>
            <span className="font-semibold tabular-nums">{formatCount(item.value)}</span>
          </div>
          <div className="mt-1.5 h-1.5 w-full overflow-hidden bg-muted">
            <div
              className="h-full"
              style={{
                width: `${(item.value / max) * 100}%`,
                backgroundColor: item.color ?? "var(--foreground)",
              }}
            />
          </div>
          {item.hint && <p className="mt-1 text-[11px] text-muted-foreground">{item.hint}</p>}
        </li>
      ))}
    </ul>
  );
}

export function Donut({
  segments,
  centerValue,
  centerLabel = "total",
  empty = "No data in this period.",
}: {
  segments: { label: string; value: number; color: string }[];
  centerValue?: string;
  centerLabel?: string;
  empty?: string;
}) {
  const total = segments.reduce((sum, s) => sum + s.value, 0);
  const radius = 42;
  const circumference = 2 * Math.PI * radius;
  let offset = 0;
  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-3 px-4 pb-4">
      <div className="relative size-28 shrink-0">
        <svg viewBox="0 0 120 120" className="size-full -rotate-90" aria-hidden>
          <circle cx="60" cy="60" r={radius} fill="none" stroke="var(--muted)" strokeWidth="12" />
          {total > 0 &&
            segments.map((segment) => {
              const length = (segment.value / total) * circumference;
              const dash = `${length} ${circumference - length}`;
              const element = (
                <circle
                  key={segment.label}
                  cx="60"
                  cy="60"
                  r={radius}
                  fill="none"
                  stroke={segment.color}
                  strokeWidth="12"
                  strokeDasharray={dash}
                  strokeDashoffset={-offset}
                  strokeLinecap="butt"
                />
              );
              offset += length;
              return element;
            })}
        </svg>
        <span className="absolute inset-0 flex flex-col items-center justify-center">
          <span className="text-xl leading-none font-semibold tabular-nums">
            {centerValue ?? formatCount(total)}
          </span>
          <span className="mt-1 text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
            {centerLabel}
          </span>
        </span>
      </div>
      {total === 0 ? (
        <p className="text-sm text-muted-foreground">{empty}</p>
      ) : (
        <ul className="min-w-0 flex-1 space-y-1.5 text-sm">
          {segments.map((segment) => (
            <li key={segment.label} className="flex items-center justify-between gap-3">
              <span className="flex min-w-0 items-center gap-2">
                <span
                  aria-hidden
                  className="size-2 shrink-0 rounded-[1px]"
                  style={{ backgroundColor: segment.color }}
                />
                <span className="truncate text-muted-foreground">{segment.label}</span>
              </span>
              <span className="tabular-nums">
                {formatCount(segment.value)}
                <span className="ml-2 text-xs text-muted-foreground">
                  {Math.round((segment.value / total) * 100)}%
                </span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** Hour-by-weekday density grid, one square per hour of the last seven days. */
export function Heatmap({ data }: { data: { dow: number; hour: number; total: number }[] }) {
  const cells = useMemo(() => new Map(data.map((d) => [`${d.dow}:${d.hour}`, d.total])), [data]);
  const max = Math.max(...data.map((d) => d.total), 1);
  return (
    <div className="px-4 pb-4">
      <div className="overflow-x-auto">
        <div className="min-w-[30rem]">
          <div className="ml-9 flex text-[10px] text-muted-foreground">
            {Array.from({ length: 24 }, (_, hour) => (
              <span key={hour} className="flex-1 text-center tabular-nums">
                {hour % 3 === 0 ? hour : ""}
              </span>
            ))}
          </div>
          {DAYS.map((day, dow) => (
            <div key={day} className="mt-1 flex items-center gap-1">
              <span className="w-8 text-right text-[10px] text-muted-foreground">{day}</span>
              <div className="grid flex-1 gap-[3px]" style={{ gridTemplateColumns: "repeat(24, minmax(0, 1fr))" }}>
                {Array.from({ length: 24 }, (_, hour) => {
                  const value = cells.get(`${dow}:${hour}`) ?? 0;
                  const opacity = value === 0 ? 0 : 0.12 + 0.88 * Math.sqrt(value / max);
                  return (
                    <div
                      key={hour}
                      title={`${day} ${String(hour).padStart(2, "0")}:00 — ${value} alert${value === 1 ? "" : "s"}`}
                      className="aspect-square bg-foreground"
                      style={{ opacity }}
                    />
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      </div>
      <p className="mt-3 flex items-center gap-1.5 text-[10px] text-muted-foreground">
        Fewer
        {[0.12, 0.35, 0.6, 0.85, 1].map((opacity) => (
          <span key={opacity} className="size-2.5 bg-foreground" style={{ opacity }} />
        ))}
        More
      </p>
    </div>
  );
}
