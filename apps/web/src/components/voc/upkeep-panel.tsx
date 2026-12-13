"use client";

import { cn } from "@vehicle-monitoring/ui/lib/utils";
import { forecastWear, WEAR_COMPONENTS } from "@vehicle-monitoring/voc-core";

import { formatCount } from "@/lib/format";
import { useSim } from "@/simulation/store";

import { Section } from "./operations-panel";
import { useVoc } from "./voc-provider";

const HORIZON_DAYS = 90;

export function UpkeepPanel() {
  const vehicles = useSim((s) => s.snapshot?.vehicles);
  const { select, selectedId } = useVoc();
  if (!vehicles) return null;

  const due = vehicles
    .flatMap((v) =>
      forecastWear(v.wear, v.odometerKm).map((forecast) => ({ vehicleId: v.id, forecast })),
    )
    .filter((d) => d.forecast.days <= HORIZON_DAYS)
    .sort((a, b) => a.forecast.km - b.forecast.km);
  const demand = Object.values(WEAR_COMPONENTS)
    .map(({ label }) => ({ label, count: due.filter((d) => d.forecast.label === label).length }))
    .sort((a, b) => b.count - a.count);

  return (
    <>
      <Section title="Parts needed" aside={`next ${HORIZON_DAYS} days`}>
        <dl className="space-y-1 text-xs">
          {demand.map((d) => (
            <div key={d.label} className="flex justify-between gap-3">
              <dt className="text-muted-foreground">{d.label}</dt>
              <dd className="font-semibold tabular-nums">{d.count}</dd>
            </div>
          ))}
        </dl>
        <p className="text-xs text-muted-foreground">
          Forecast from each car&apos;s own wear and mileage, blended with typical part life.
        </p>
      </Section>
      <Section title="Due soonest" aside={`${due.length} parts`}>
        {due.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nothing is due in this period.</p>
        ) : (
          <ul className="-mx-4 text-xs">
            {due.slice(0, 30).map(({ vehicleId, forecast }) => (
              <li key={`${vehicleId}-${forecast.component}`}>
                <button
                  type="button"
                  onClick={() => select(vehicleId)}
                  className={cn(
                    "flex w-full justify-between gap-3 px-4 py-1.5 text-left hover:bg-secondary/60",
                    vehicleId === selectedId && "bg-secondary",
                  )}
                >
                  <span>
                    <span className="block text-sm leading-tight font-semibold">{vehicleId}</span>
                    <span className="text-muted-foreground">{forecast.label}</span>
                  </span>
                  <span className="text-right tabular-nums">
                    <span className={cn("block font-medium", forecast.km === 0 && "text-warning")}>
                      {forecast.km === 0 ? "Replace now" : `${forecast.days} days`}
                    </span>
                    {forecast.km > 0 && (
                      <span className="text-muted-foreground">{formatCount(forecast.km)} km</span>
                    )}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </>
  );
}
