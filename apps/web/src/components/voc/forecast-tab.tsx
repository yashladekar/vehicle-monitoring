"use client";

import { cn } from "@vehicle-monitoring/ui/lib/utils";
import {
  batteryReport,
  forecastWear,
  type HeroVehicle,
  IMBALANCE_LIMIT_MV,
} from "@vehicle-monitoring/voc-core";
import { useState } from "react";

import { formatCount } from "@/lib/format";
import type { VehicleState } from "@/simulation/protocol";

export function ForecastTab({ spec, vehicle }: { spec: HeroVehicle; vehicle: VehicleState }) {
  const forecasts = forecastWear(vehicle.wear, vehicle.odometerKm);
  return (
    <div className="space-y-5 text-xs">
      <section className="space-y-3">
        <h3 className="text-sm font-semibold">Distance to replacement</h3>
        {forecasts.map((f) => (
          <div key={f.component}>
            <p className="flex justify-between gap-3">
              <span>
                {f.label}{" "}
                <span className="text-muted-foreground">{Math.round(f.wear * 100)}% worn</span>
              </span>
              <span className={cn("font-semibold tabular-nums", f.km === 0 && "text-warning")}>
                {f.km === 0 ? "Replace now" : `${formatCount(f.km)} km`}
              </span>
            </p>
            {f.km > 0 && (
              <p className="text-[11px] text-muted-foreground tabular-nums">
                Likely {formatCount(f.lowKm)} to {formatCount(f.highKm)} km, about{" "}
                {formatCount(f.days)} days
              </p>
            )}
          </div>
        ))}
      </section>
      {spec.powertrain === "EV" && <Battery spec={spec} vehicle={vehicle} />}
    </div>
  );
}

const W = 384;
const H = 84;

function Battery({ spec, vehicle }: { spec: HeroVehicle; vehicle: VehicleState }) {
  const [hover, setHover] = useState<number | null>(null);
  const report = batteryReport(spec, { socPct: vehicle.socPct, wear: vehicle.wear.battery });
  const average = report.packVolts / report.groupVolts.length;
  const offsets = report.groupVolts.map((v) => (v - average) * 1000);
  // Fixed unless the pack is worse, so cars can be compared at a glance.
  const reach = Math.max(60, ...offsets.map(Math.abs));
  const step = W / offsets.length;
  const zero = H * 0.2;
  // One millivolt scale above and below the average, so bar lengths compare directly.
  const height = (mv: number) => (Math.abs(mv) / reach) * (H - zero);
  const shown = hover ?? report.weakestGroup - 1;
  const unbalanced = report.spreadMv > IMBALANCE_LIMIT_MV;

  const facts: [string, string][] = [
    ["Health", `${report.healthPct.toFixed(1)}%`],
    ["Charge", `${Math.round(vehicle.socPct)}%`],
    ["Range", `${Math.round(report.rangeKm)} km`],
    ["Pack", `${Math.round(report.packVolts)} V`],
  ];
  return (
    <section className="space-y-3">
      <h3 className="text-sm font-semibold">Battery pack</h3>
      <dl className="grid grid-cols-4 gap-2">
        {facts.map(([label, value]) => (
          <div key={label}>
            <dt className="text-[11px] text-muted-foreground">{label}</dt>
            <dd className="text-sm font-semibold tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      <div>
        <p className="flex justify-between gap-3">
          <span>Cell groups against pack average</span>
          <span className="font-semibold tabular-nums">
            {hover === null ? "Weakest: group" : "Group"} {shown + 1}, {Math.round(offsets[shown]!)}{" "}
            mV
          </span>
        </p>
        <svg
          viewBox={`0 0 ${W} ${H}`}
          preserveAspectRatio="none"
          className="mt-1.5 block h-21 w-full bg-background"
          role="img"
          aria-label={`${offsets.length} cell groups. Group ${report.weakestGroup} is weakest. The spread is ${report.spreadMv} millivolts.`}
          onPointerMove={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            const i = Math.floor(((e.clientX - r.left) / r.width) * offsets.length);
            setHover(Math.max(0, Math.min(offsets.length - 1, i)));
          }}
          onPointerLeave={() => setHover(null)}
        >
          {offsets.map((mv, i) => (
            <rect
              key={i}
              x={i * step + 0.5}
              width={step - 1}
              y={mv < 0 ? zero : zero - height(mv)}
              height={Math.max(0.5, height(mv))}
              fill={i === report.weakestGroup - 1 && unbalanced ? "var(--warning)" : "#5fa8d3"}
              opacity={hover === null || hover === i ? 1 : 0.5}
            />
          ))}
          <line
            x1={0}
            x2={W}
            y1={zero}
            y2={zero}
            stroke="var(--muted-foreground)"
            vectorEffect="non-scaling-stroke"
          />
        </svg>
        <p className={cn("mt-1.5", unbalanced ? "text-warning" : "text-muted-foreground")}>
          {unbalanced
            ? `Spread is ${report.spreadMv} mV, above the ${IMBALANCE_LIMIT_MV} mV limit. Inspect group ${report.weakestGroup}.`
            : `Spread is ${report.spreadMv} mV, within the ${IMBALANCE_LIMIT_MV} mV limit.`}
        </p>
      </div>
    </section>
  );
}
