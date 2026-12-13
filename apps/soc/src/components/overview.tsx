"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { cn } from "@vehicle-monitoring/ui/lib/utils";
import Link from "next/link";
import { useState } from "react";

import { useTRPC } from "@/lib/api";
import { formatCount, formatSeconds } from "@/lib/format";
import { useNow } from "@/lib/use-now";

import { AlertChart } from "./alert-chart";
import { AlertTable, Empty, LoadError, Loading, PageTitle, Risk, Section } from "./parts";

const RANGES = {
  day: { label: "24 hours", bars: 24, hours: 1 },
  fortnight: { label: "14 days", bars: 14, hours: 24 },
} as const;
type Range = keyof typeof RANGES;

/** Start of the first bar, on a whole hour or midnight by the reader's clock. */
function rangeStart(range: Range, now: number) {
  const start = new Date(now);
  if (range === "day") start.setHours(start.getHours() - 23, 0, 0, 0);
  else {
    start.setDate(start.getDate() - 13);
    start.setHours(0, 0, 0, 0);
  }
  return start.toISOString();
}

export function Overview() {
  const trpc = useTRPC();
  const now = useNow();
  const [range, setRange] = useState<Range>("day");
  const { bars, hours } = RANGES[range];
  const from = rangeStart(range, now);
  const { data, error, refetch, isPlaceholderData } = useQuery(
    trpc.soc.overview.queryOptions(
      { from, bucketHours: hours },
      { refetchInterval: 4000, placeholderData: keepPreviousData },
    ),
  );
  if (!data) return error ? <LoadError error={error} retry={() => void refetch()} /> : <Loading />;
  const { open, speed, queue, risk, series } = data;

  return (
    <>
      <PageTitle
        title={
          open.exposed > 0
            ? `${open.exposed} ${open.exposed === 1 ? "vehicle is" : "vehicles are"} exposed right now`
            : open.total > 0
              ? "No vehicle is exposed right now"
              : "All clear"
        }
      >
        {formatCount(open.total)} unresolved, {formatCount(open.unassigned)} without an owner
      </PageTitle>

      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <Section
          title="Needs attention"
          aside={
            <Link href="/alerts" className="underline-offset-4 hover:text-foreground hover:underline">
              All alerts
            </Link>
          }
        >
          {queue.length === 0 ? (
            <Empty>
              Nothing to work on. Alerts appear here when an open vehicle app detects an attack.
            </Empty>
          ) : (
            <AlertTable alerts={queue} now={now} />
          )}
        </Section>
        <Section title="Vehicles at risk">
          {risk.length === 0 ? (
            <Empty>No vehicle has a risk score.</Empty>
          ) : (
            <ul className="pb-2">
              {risk.map((v) => (
                <li key={v.vehicleId}>
                  <Link
                    href={`/vehicles/${v.vehicleId}`}
                    className="flex items-center justify-between gap-3 px-4 py-2 text-sm hover:bg-muted/60"
                  >
                    <span>
                      <span className="font-semibold">{v.vehicleId}</span>
                      <span className="block text-xs text-muted-foreground">{v.model}</span>
                    </span>
                    <Risk score={v.risk} />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Section>
      </div>

      <Section
        title="Activity"
        aside={
          <div role="group" aria-label="Time range" className="flex border">
            {(Object.keys(RANGES) as Range[]).map((r) => (
              <button
                key={r}
                type="button"
                aria-pressed={range === r}
                onClick={() => setRange(r)}
                className="px-2.5 py-1 hover:text-foreground aria-pressed:bg-primary aria-pressed:text-primary-foreground"
              >
                {RANGES[r].label}
              </button>
            ))}
          </div>
        }
      >
        <div className={cn("grid gap-6 p-4 pt-1 lg:grid-cols-[11rem_minmax(0,1fr)]", isPlaceholderData && "opacity-60")}>
          <dl className="grid content-start gap-4 max-lg:grid-cols-3">
            <Figure label="Alerts" value={formatCount(speed.alerts)} />
            <Figure label="Average time to detect" value={formatSeconds(speed.detectS)} />
            <Figure label="Average time to isolate" value={formatSeconds(speed.containS)} />
          </dl>
          <AlertChart
            from={from}
            bucketHours={hours}
            bars={bars}
            series={isPlaceholderData ? [] : series}
          />
        </div>
      </Section>
    </>
  );
}

function Figure({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-2xl leading-tight font-semibold">{value}</dd>
    </div>
  );
}
