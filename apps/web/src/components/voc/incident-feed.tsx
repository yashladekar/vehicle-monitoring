"use client";

import { cn } from "@vehicle-monitoring/ui/lib/utils";
import { DTC_CATALOG, HERO_FLEET, shortCell } from "@vehicle-monitoring/voc-core";
import { CheckCircle2, OctagonAlert, Siren, TriangleAlert, Wrench } from "lucide-react";

import { formatAgo, formatClock } from "@/lib/format";
import type { EcallState, SimEventKind } from "@/simulation/protocol";
import { type IncidentRecord, useSim } from "@/simulation/store";

import { useVoc } from "./voc-provider";

const EVENT_LABEL: Record<SimEventKind, string> = {
  info: "Vehicle",
  security: "Security",
  ecall: "eCall",
  v2v: "V2V",
  v2n: "V2N",
  v2i: "V2I",
  v2g: "V2G",
  ota: "OTA",
  service: "Service",
};

/** What the emergency call has reached, shown on the collision it belongs to. */
const ECALL_LABEL: Record<EcallState["phase"], string> = {
  detected: "Placing eCall",
  sent: "eCall sent",
  answered: "eCall answered",
  dispatched: "Help on the way",
  cleared: "Scene cleared",
};

export function IncidentFeed() {
  const incidents = useSim((s) => s.incidents);
  const events = useSim((s) => s.events);
  const ecalls = useSim((s) => s.snapshot?.ecalls);
  const now = useSim((s) => Math.floor(s.snapshot?.timeS ?? 0));
  const { selectedId, select } = useVoc();

  const rank = { open: 0, scheduled: 1, resolved: 2 };
  const ordered = [...incidents].sort((a, b) => rank[a.status] - rank[b.status]);
  const open = incidents.filter((i) => i.status !== "resolved").length;

  return (
    <div className="grid min-h-0 grid-rows-[auto_minmax(0,1.5fr)_auto_minmax(0,1fr)]">
      <header className="space-y-2.5 px-4 pt-3.5 pb-3">
        <div className="flex items-baseline justify-between">
          <h2 className="text-base font-semibold">Flagged vehicles</h2>
          <span className="text-sm text-muted-foreground tabular-nums">{open} open</span>
        </div>
        <label className="block">
          <span className="sr-only">Open a vehicle by ID</span>
          <select
            value={selectedId ?? ""}
            onChange={(e) => select(e.target.value || null)}
            className="h-8 w-full border bg-background px-2 text-xs outline-none focus-visible:border-ring"
          >
            <option value="">Open any of the {HERO_FLEET.length} live vehicles…</option>
            {HERO_FLEET.map((v) => (
              <option key={v.id} value={v.id}>
                {v.id}, {v.model} ({v.powertrain})
              </option>
            ))}
          </select>
        </label>
      </header>

      <ul className="min-h-0 overflow-y-auto border-t">
        {ordered.length === 0 && (
          <li className="px-4 py-6 text-sm text-muted-foreground">
            No faults yet. Start a scenario below, or wait for one to appear.
          </li>
        )}
        {ordered.map((i) => (
          <IncidentRow
            key={i.id}
            incident={i}
            now={now}
            ecall={
              i.dtc === "B0001" && i.status !== "resolved"
                ? ecalls?.find((e) => e.vehicleId === i.vehicleId)?.phase
                : undefined
            }
            selected={i.vehicleId === selectedId}
            onSelect={() => select(i.vehicleId)}
          />
        ))}
      </ul>

      <h2 className="border-t px-4 pt-3 pb-2 text-sm font-semibold">Activity</h2>
      <ol className="min-h-0 overflow-y-auto px-4 pb-3 text-xs">
        {events.map((e) => (
          <li key={`${e.id}-${e.timeS}`} className="feed-enter flex gap-2.5 py-1.5">
            <span className="w-8 shrink-0 text-muted-foreground tabular-nums">
              {formatClock(e.timeS)}
            </span>
            <span className="min-w-0 leading-snug">
              <span className="font-semibold">
                {EVENT_LABEL[e.kind]}
                {e.vehicleId && ` ${e.vehicleId}`}
              </span>{" "}
              <span className="text-muted-foreground">{e.text}</span>
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}

function IncidentRow({
  incident,
  now,
  ecall,
  selected,
  onSelect,
}: {
  incident: IncidentRecord;
  now: number;
  ecall?: EcallState["phase"];
  selected: boolean;
  onSelect: () => void;
}) {
  const { dtc, severity, status } = incident;
  const Icon =
    status === "resolved"
      ? CheckCircle2
      : status === "scheduled"
        ? Wrench
        : severity === "critical"
          ? OctagonAlert
          : TriangleAlert;
  return (
    <li className="feed-enter border-b">
      <button
        type="button"
        onClick={onSelect}
        aria-current={selected || undefined}
        className={cn(
          "flex w-full gap-3 px-4 py-2.5 text-left hover:bg-secondary/60",
          selected && "bg-secondary",
        )}
      >
        <Icon
          aria-hidden
          className={cn(
            "mt-0.5 size-4 shrink-0",
            status === "resolved"
              ? "text-signal"
              : severity === "critical"
                ? "text-critical"
                : "text-warning",
          )}
        />
        <span className={cn("min-w-0 flex-1", status === "resolved" && "text-muted-foreground")}>
          <span className="flex items-baseline justify-between gap-2">
            <span className="font-semibold">{incident.vehicleId}</span>
            <span className="font-mono text-xs">{dtc}</span>
          </span>
          <span className="mt-0.5 block text-xs leading-snug text-muted-foreground">
            {DTC_CATALOG[dtc].title}
          </span>
          {ecall && (
            <span className="mt-1.5 inline-flex items-center gap-1.5 border border-critical px-1.5 py-0.5 text-[11px] font-medium text-critical">
              <Siren aria-hidden className="size-3" />
              {ECALL_LABEL[ecall]}
            </span>
          )}
          <span className="mt-1 block text-[11px] text-muted-foreground">
            {status === "open" ? (severity === "critical" ? "Critical" : "Warning") : status === "scheduled" ? "Service booked" : "Resolved"}
            , zone {shortCell(incident.district)}
            {incident.timeS > 0 ? `, ${formatAgo(now - incident.timeS)}` : ", from your last visit"}
          </span>
        </span>
      </button>
    </li>
  );
}
