"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { cn } from "@vehicle-monitoring/ui/lib/utils";
import { ATTACKS } from "@vehicle-monitoring/voc-core/ids";
import {
  ATTACK_KINDS,
  ATTACK_TECHNIQUES,
  ATM_TECHNIQUE_COUNT,
  RESOLUTION_LABEL,
  SOC_SEVERITIES,
} from "@vehicle-monitoring/voc-core/soc";
import Link from "next/link";
import { useState } from "react";

import { useTRPC } from "@/lib/api";
import { formatCount, formatDateTime, formatSeconds, timeAgo } from "@/lib/format";
import { useNow } from "@/lib/use-now";

import { AlertChart } from "./alert-chart";
import {
  ATTACK_COLOR,
  BarList,
  Donut,
  Heatmap,
  OUTCOME_COLOR,
  SEVERITY_COLOR,
  Sparkline,
} from "./charts";
import { Dashboard } from "./dashboard";
import { AlertTable, Empty, LoadError, Loading, PageTitle, Risk, Stat } from "./parts";

const RANGES = {
  "24h": { label: "24h", bars: 24, bucketHours: 1 },
  "7d": { label: "7d", bars: 28, bucketHours: 6 },
  "14d": { label: "14d", bars: 14, bucketHours: 24 },
  "30d": { label: "30d", bars: 30, bucketHours: 24 },
} as const;
type Range = keyof typeof RANGES;
type Window = {
  from: string;
  to?: string;
  bars: number;
  bucketHours: 1 | 6 | 24;
};

const DETECTABLE = new Set(
  ATTACK_KINDS.flatMap((kind) =>
    ATTACK_TECHNIQUES[kind]
      .filter((technique) => technique.basis === "detected")
      .map((technique) => technique.id),
  ),
).size;

const WINDOW_FORMAT = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
});

/** Start of the first bucket, aligned to the reader's own clock. */
function rangeStart(bucketHours: 1 | 6 | 24, bars: number, now: number) {
  const start = new Date(now);
  if (bucketHours === 1) {
    start.setHours(start.getHours() - (bars - 1), 0, 0, 0);
  } else if (bucketHours === 6) {
    start.setMinutes(0, 0, 0);
    start.setHours(Math.floor(start.getHours() / 6) * 6 - (bars - 1) * 6);
  } else {
    start.setDate(start.getDate() - (bars - 1));
    start.setHours(0, 0, 0, 0);
  }
  return start.toISOString();
}

const sentence = (value: string) => value[0]!.toUpperCase() + value.slice(1);

export function Overview() {
  const trpc = useTRPC();
  const now = useNow();
  const [range, setRange] = useState<Range>("24h");
  const [zoom, setZoom] = useState<Window | null>(null);
  const base = RANGES[range];
  const window: Window = zoom ?? {
    from: rangeStart(base.bucketHours, base.bars, now),
    bars: base.bars,
    bucketHours: base.bucketHours,
  };
  const { data, error, refetch, isPlaceholderData } = useQuery(
    trpc.soc.overview.queryOptions(
      { from: window.from, to: window.to, bucketHours: window.bucketHours },
      { refetchInterval: 4000, placeholderData: keepPreviousData },
    ),
  );

  const selectRange = (start: number, end: number) => {
    const bucketMs = window.bucketHours * 3_600_000;
    const fromMs = Date.parse(window.from);
    setZoom({
      from: new Date(fromMs + start * bucketMs).toISOString(),
      to: new Date(fromMs + (end + 1) * bucketMs).toISOString(),
      bars: end - start + 1,
      bucketHours: window.bucketHours,
    });
  };

  if (!data) return error ? <LoadError error={error} retry={() => void refetch()} /> : <Loading />;
  const { open, speed, queue, risk, series, severityMix, resolutionMix, heatmap, activity } = data;

  const perBucket = Array.from({ length: window.bars }, (_, bucket) =>
    series.filter((point) => point.bucket === bucket).reduce((sum, point) => sum + point.total, 0),
  );
  const attackBars = ATTACK_KINDS.map((kind) => ({
    label: ATTACKS[kind].label,
    value: series.filter((point) => point.kind === kind).reduce((sum, point) => sum + point.total, 0),
    color: ATTACK_COLOR[kind],
  }));
  const severitySegments = SOC_SEVERITIES.map((severity) => ({
    label: sentence(severity),
    value: severityMix.find((entry) => entry.severity === severity)?.total ?? 0,
    color: SEVERITY_COLOR[severity],
  }));
  const outcomeBars = [
    {
      label: "Unresolved",
      value: resolutionMix.find((entry) => entry.resolution === null)?.total ?? 0,
      color: OUTCOME_COLOR.unresolved,
    },
    ...(["true_positive", "exercise", "false_positive"] as const).map((resolution) => ({
      label: RESOLUTION_LABEL[resolution],
      value: resolutionMix.find((entry) => entry.resolution === resolution)?.total ?? 0,
      color: OUTCOME_COLOR[resolution],
    })),
  ];
  const delta =
    speed.previous === 0
      ? null
      : Math.round(((speed.alerts - speed.previous) / speed.previous) * 100);
  const windowLabel = zoom ? WINDOW_FORMAT.format(new Date(zoom.from)) : null;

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

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
        <Stat
          label="Unresolved"
          value={formatCount(open.total)}
          detail={`${formatCount(open.unassigned)} unassigned`}
          tone={open.exposed > 0 ? "text-critical" : undefined}
        />
        <Stat
          label="Exposed now"
          value={formatCount(open.exposed)}
          detail={open.exposed > 0 ? "Reporting an attack" : "Nothing reporting"}
          tone={open.exposed > 0 ? "text-critical" : undefined}
        />
        <Stat
          label={`Alerts · ${zoom ? "zoom" : RANGES[range].label}`}
          value={formatCount(speed.alerts)}
          detail={
            delta === null
              ? `${formatCount(speed.previous)} in the previous period`
              : `${delta >= 0 ? "+" : ""}${delta}% vs previous period`
          }
        >
          <Sparkline values={perBucket} color="var(--signal)" height={24} className="w-20" />
        </Stat>
        <Stat label="Time to detect" value={formatSeconds(speed.detectS)} detail="Average" />
        <Stat label="Time to isolate" value={formatSeconds(speed.containS)} detail="Average" />
      </div>

      <Dashboard
        storageKey="overview"
        toolbar={
          <div className="flex flex-wrap items-center gap-2">
            <div role="group" aria-label="Time range" className="flex border text-xs">
              {(Object.keys(RANGES) as Range[]).map((option) => (
                <button
                  key={option}
                  type="button"
                  aria-pressed={range === option}
                  onClick={() => {
                    setRange(option);
                    setZoom(null);
                  }}
                  className="px-2.5 py-1 hover:text-foreground aria-pressed:bg-primary aria-pressed:text-primary-foreground"
                >
                  {RANGES[option].label}
                </button>
              ))}
            </div>
            {windowLabel && (
              <span className="flex items-center gap-1.5 text-xs">
                <span className="hidden sm:inline">
                  {windowLabel} – {WINDOW_FORMAT.format(new Date(zoom!.to!))}
                </span>
                <button
                  type="button"
                  onClick={() => setZoom(null)}
                  className="border px-1.5 py-1 text-[10px] uppercase tracking-[0.08em] hover:text-foreground"
                >
                  Reset zoom
                </button>
              </span>
            )}
          </div>
        }
        panels={[
          {
            id: "volume",
            title: "Alert volume",
            span: 2,
            content: (editing) => (
              <div className={cn("p-4 pt-1", isPlaceholderData && "opacity-60")}>
                <AlertChart
                  from={window.from}
                  bucketHours={window.bucketHours}
                  bars={window.bars}
                  series={isPlaceholderData ? [] : series}
                  zoomable={!editing}
                  onRangeSelect={selectRange}
                />
              </div>
            ),
          },
          {
            id: "severity",
            title: "Severity mix",
            aside: "Selected range",
            content: <Donut segments={severitySegments} centerLabel="alerts" />,
          },
          {
            id: "attacks",
            title: "Attack types",
            aside: "Selected range",
            content: <BarList items={attackBars} empty="No alerts in this period." />,
          },
          {
            id: "outcomes",
            title: "Case outcomes",
            aside: "Selected range",
            content: <BarList items={outcomeBars} empty="No alerts in this period." />,
          },
          {
            id: "speed",
            title: "Response speed",
            content: (
              <div className="space-y-4 px-4 pb-4">
                <div>
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="text-sm text-muted-foreground">Detect</span>
                    <span className="text-lg font-semibold tabular-nums">
                      {formatSeconds(speed.detectS)}
                    </span>
                  </div>
                  <p className="mt-1 text-[11px] text-muted-foreground">
                    From the first malicious frame to an alert.
                  </p>
                </div>
                <div>
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="text-sm text-muted-foreground">Isolate</span>
                    <span className="text-lg font-semibold tabular-nums">
                      {formatSeconds(speed.containS)}
                    </span>
                  </div>
                  <p className="mt-1 text-[11px] text-muted-foreground">
                    Until the gateway confirms the vehicle is contained.
                  </p>
                </div>
                <div>
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="text-sm text-muted-foreground">Resolved</span>
                    <span className="text-lg font-semibold tabular-nums">
                      {formatCount(speed.resolved)}
                    </span>
                  </div>
                  <p className="mt-1 text-[11px] text-muted-foreground">Closed during this period.</p>
                </div>
              </div>
            ),
          },
          {
            id: "density",
            title: "Alert density",
            span: 3,
            aside: "Hour of day · last 7 days",
            content: <Heatmap data={heatmap} />,
          },
          {
            id: "queue",
            title: "Needs attention",
            span: 2,
            aside: (
              <Link
                href="/alerts"
                className="underline-offset-4 hover:text-foreground hover:underline"
              >
                All alerts
              </Link>
            ),
            content:
              queue.length === 0 ? (
                <Empty>
                  Nothing to work on. Alerts appear here when an open vehicle app detects an attack.
                </Empty>
              ) : (
                <AlertTable alerts={queue} now={now} />
              ),
          },
          {
            id: "risk",
            title: "Vehicles at risk",
            content:
              risk.length === 0 ? (
                <Empty>No vehicle has a risk score.</Empty>
              ) : (
                <ul className="pb-2">
                  {risk.map((vehicle) => (
                    <li key={vehicle.vehicleId}>
                      <Link
                        href={`/vehicles/${vehicle.vehicleId}`}
                        className="flex items-center justify-between gap-3 px-4 py-2 text-sm hover:bg-muted/60"
                      >
                        <span className="min-w-0">
                          <span className="flex items-center gap-1.5 font-semibold">
                            {vehicle.exposed > 0 && (
                              <span
                                className="size-1.5 shrink-0 rounded-full bg-critical"
                                title="Exposed right now"
                              />
                            )}
                            {vehicle.vehicleId}
                          </span>
                          <span className="block truncate text-xs text-muted-foreground">
                            {vehicle.model}
                            {vehicle.exposed > 0 && ` · ${vehicle.exposed} exposed`}
                          </span>
                        </span>
                        <Risk score={vehicle.risk} />
                      </Link>
                    </li>
                  ))}
                </ul>
              ),
          },
          {
            id: "activity",
            title: "Live activity",
            span: 2,
            aside: "Newest first",
            content:
              activity.length === 0 ? (
                <Empty>No analyst or vehicle activity yet.</Empty>
              ) : (
                <ul className="divide-y divide-border/60">
                  {activity.map((event) => (
                    <li key={event.id} className="flex gap-3 px-4 py-2 text-sm">
                      <time
                        dateTime={String(event.createdAt)}
                        title={formatDateTime(event.createdAt)}
                        className="w-16 shrink-0 pt-0.5 text-xs text-muted-foreground"
                      >
                        {timeAgo(event.createdAt, now)}
                      </time>
                      <span
                        aria-hidden
                        className={cn(
                          "mt-1.5 size-1.5 shrink-0 rounded-full",
                          event.type === "resolved"
                            ? "bg-signal"
                            : event.type === "action" || event.type === "reopened"
                              ? "bg-critical"
                              : "bg-muted-foreground",
                        )}
                      />
                      <span className="min-w-0 flex-1">
                        <span className="text-muted-foreground">
                          {event.actorName ? `${event.actorName} ` : "Vehicle "}
                        </span>
                        <span className="line-clamp-2 break-words">{event.detail}</span>
                        {event.alertId && event.vehicleId && (
                          <Link
                            href={`/alerts/${event.alertId}`}
                            className="ml-1 text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
                          >
                            {event.vehicleId}
                          </Link>
                        )}
                      </span>
                    </li>
                  ))}
                </ul>
              ),
          },
          {
            id: "coverage",
            title: "Detection coverage",
            aside: <Link href="/matrix">Matrix</Link>,
            content: (
              <div className="px-4 pb-4">
                <p className="text-2xl font-semibold tabular-nums">
                  {DETECTABLE}
                  <span className="text-sm font-normal text-muted-foreground">
                    {" "}
                    of {ATM_TECHNIQUE_COUNT}
                  </span>
                </p>
                <p className="text-xs text-muted-foreground">
                  Automotive Threat Matrix techniques seen.
                </p>
                <div className="mt-3 h-1.5 w-full overflow-hidden bg-muted">
                  <div
                    className="h-full bg-signal"
                    style={{ width: `${(DETECTABLE / ATM_TECHNIQUE_COUNT) * 100}%` }}
                  />
                </div>
                <p className="mt-2 text-[11px] text-muted-foreground">
                  The detector reads CAN traffic only. An unmonitored technique is not a safe one.
                </p>
              </div>
            ),
          },
        ]}
      />
    </>
  );
}
