"use client";

import { cn } from "@vehicle-monitoring/ui/lib/utils";
import { ATTACKS } from "@vehicle-monitoring/voc-core/ids";
import { ATTACK_KINDS } from "@vehicle-monitoring/voc-core/soc";
import { useState } from "react";

import type { Outputs } from "@/lib/api";

const FILL = { flood: "bg-flood", fuzz: "bg-fuzz", replay: "bg-replay" } as const;

/** A round axis maximum that divides into whole-number steps. */
function scale(max: number) {
  if (max <= 4) return { top: 4, step: 2 };
  const power = 10 ** Math.floor(Math.log10(max));
  const top = [1, 2, 4, 6, 8, 10].map((m) => m * power).find((t) => t >= max)!;
  return { top, step: top / 2 };
}

export function AlertChart({
  from,
  bucketHours,
  bars,
  series,
}: {
  from: string;
  bucketHours: 1 | 24;
  bars: number;
  series: Outputs["overview"]["series"];
}) {
  const [active, setActive] = useState<number | null>(null);
  const data = Array.from({ length: bars }, (_, i) => {
    const at = new Date(from);
    // Calendar arithmetic, so a clock change does not shift the labels.
    if (bucketHours === 1) at.setHours(at.getHours() + i);
    else at.setDate(at.getDate() + i);
    const counts = ATTACK_KINDS.map(
      (kind) => series.find((s) => s.bucket === i && s.kind === kind)?.total ?? 0,
    );
    const label =
      bucketHours === 1
        ? `${String(at.getHours()).padStart(2, "0")}:00`
        : at.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
    return { label, counts, total: counts.reduce((a, b) => a + b, 0) };
  });
  const { top, step } = scale(Math.max(...data.map((d) => d.total)));
  const every = bucketHours === 1 ? 4 : 3;
  const shown = active === null ? null : data[active]!;

  return (
    <figure className="min-w-0">
      <figcaption className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-xs">
        <span className="text-muted-foreground">
          Alerts per {bucketHours === 1 ? "hour" : "day"}, by attack type
        </span>
        <span className="flex flex-wrap gap-x-4">
          {ATTACK_KINDS.map((kind) => (
            <span key={kind} className="inline-flex items-center gap-1.5">
              <span aria-hidden className={cn("size-2.5 rounded-[2px]", FILL[kind])} />
              {ATTACKS[kind].label}
            </span>
          ))}
        </span>
      </figcaption>
      <div className="relative mt-3 ml-7 h-44" onPointerLeave={() => setActive(null)}>
        {[0, step, top].map((v) => (
          <div
            key={v}
            aria-hidden
            className="absolute inset-x-0 border-t"
            style={{ bottom: `${(v / top) * 100}%` }}
          >
            <span className="absolute right-full -translate-y-1/2 pr-2 text-xs text-muted-foreground tabular-nums">
              {v}
            </span>
          </div>
        ))}
        <div className="absolute inset-0 flex">
          {data.map((d, i) => (
            <button
              key={i}
              type="button"
              aria-label={`${d.label}: ${ATTACK_KINDS.map((k, n) => `${d.counts[n]} ${ATTACKS[k].label}`).join(", ")}`}
              onPointerEnter={() => setActive(i)}
              onFocus={() => setActive(i)}
              onBlur={() => setActive(null)}
              className={cn(
                "flex h-full flex-1 cursor-default justify-center outline-none focus-visible:outline-2 focus-visible:outline-ring",
                active === i && "bg-foreground/5",
              )}
            >
              <span className="flex h-full w-3/5 max-w-6 flex-col-reverse gap-0.5">
                {d.counts.map(
                  (n, k) =>
                    n > 0 && (
                      <span
                        key={k}
                        className={cn("w-full shrink-0 last:rounded-t-[4px]", FILL[ATTACK_KINDS[k]!])}
                        style={{ height: `calc(${(n / top) * 100}% - 2px)` }}
                      />
                    ),
                )}
              </span>
            </button>
          ))}
        </div>
        {shown && (
          <div
            className="pointer-events-none absolute top-0 z-10 border bg-popover px-3 py-2 text-xs whitespace-nowrap shadow-md"
            style={
              active! < bars / 2
                ? { left: `${((active! + 1) / bars) * 100}%` }
                : { right: `${((bars - active!) / bars) * 100}%` }
            }
          >
            <p className="text-muted-foreground">{shown.label}</p>
            {ATTACK_KINDS.map((kind, k) => (
              <p key={kind} className="mt-1 flex items-center gap-2">
                <span aria-hidden className={cn("h-0.5 w-3", FILL[kind])} />
                <span className="font-semibold tabular-nums">{shown.counts[k]}</span>
                <span className="text-muted-foreground">{ATTACKS[kind].label}</span>
              </p>
            ))}
          </div>
        )}
      </div>
      <div aria-hidden className="mt-1.5 ml-7 flex text-xs text-muted-foreground tabular-nums">
        {data.map((d, i) => (
          <span key={i} className="flex flex-1 justify-center whitespace-nowrap">
            <span className="w-0 text-center [direction:ltr]">
              <span className="inline-block -translate-x-1/2">{i % every === 0 && d.label}</span>
            </span>
          </span>
        ))}
      </div>
      <details className="mt-3 text-xs">
        <summary className="cursor-pointer text-muted-foreground hover:text-foreground">
          Show as a table
        </summary>
        <table className="mt-2 w-full max-w-lg tabular-nums">
          <thead>
            <tr className="border-b text-left text-muted-foreground">
              <th className="py-1 font-normal">Time</th>
              {ATTACK_KINDS.map((k) => (
                <th key={k} className="py-1 text-right font-normal">
                  {ATTACKS[k].label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data.every((d) => d.total === 0) && (
              <tr>
                <td colSpan={4} className="py-1.5 text-muted-foreground">
                  No alerts in this period.
                </td>
              </tr>
            )}
            {data.map(
              (d, i) =>
                d.total > 0 && (
                  <tr key={i} className="border-b last:border-b-0">
                    <td className="py-1">{d.label}</td>
                    {d.counts.map((n, k) => (
                      <td key={k} className="py-1 text-right">
                        {n}
                      </td>
                    ))}
                  </tr>
                ),
            )}
          </tbody>
        </table>
      </details>
    </figure>
  );
}
