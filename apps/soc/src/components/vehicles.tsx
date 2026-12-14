"use client";

import { useQuery } from "@tanstack/react-query";
import { Input } from "@vehicle-monitoring/ui/components/input";
import { cn } from "@vehicle-monitoring/ui/lib/utils";
import { DTC_CATALOG, dtcCodeSchema } from "@vehicle-monitoring/voc-core/dtc";
import { RISK_WINDOW_DAYS } from "@vehicle-monitoring/voc-core/soc";
import Link from "next/link";
import { useMemo, useState } from "react";

import { useTRPC, type Outputs } from "@/lib/api";
import { formatCount, timeAgo } from "@/lib/format";
import { useNow } from "@/lib/use-now";

import { Sparkline } from "./charts";
import { type DataColumn, DataTable } from "./data-table";
import {
  AlertTable,
  Empty,
  LoadError,
  Loading,
  PageTitle,
  Risk,
  Section,
} from "./parts";

type Vehicle = Outputs["vehicles"][number];

export function VehicleList() {
  const trpc = useTRPC();
  const now = useNow();
  const [q, setQ] = useState("");
  const { data, error, refetch } = useQuery(
    trpc.soc.vehicles.queryOptions(undefined, { refetchInterval: 5000 }),
  );
  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return (data ?? []).filter(
      (vehicle) =>
        !needle ||
        vehicle.vehicleId.toLowerCase().includes(needle) ||
        vehicle.model.toLowerCase().includes(needle),
    );
  }, [data, q]);

  if (!data) return error ? <LoadError error={error} retry={() => void refetch()} /> : <Loading />;

  const columns: DataColumn<Vehicle>[] = [
    {
      id: "vehicle",
      header: "Vehicle",
      width: 200,
      sortable: true,
      sortValue: (vehicle) => vehicle.vehicleId,
      render: (vehicle) => (
        <div className="min-w-0">
          <Link
            href={`/vehicles/${vehicle.vehicleId}`}
            className="block truncate font-semibold outline-none after:absolute after:inset-0 focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-ring"
          >
            {vehicle.vehicleId}
          </Link>
          <span className="block truncate text-xs text-muted-foreground">{vehicle.model}</span>
        </div>
      ),
    },
    {
      id: "status",
      header: "Status",
      width: 120,
      sortable: true,
      sortValue: (vehicle) => vehicle.exposed,
      render: (vehicle) =>
        vehicle.exposed > 0 ? (
          <span className="inline-flex items-center gap-1.5 font-medium whitespace-nowrap text-critical">
            <span className="size-1.5 rounded-full bg-critical" />
            Exposed
          </span>
        ) : (
          <span className="text-muted-foreground">Clear</span>
        ),
    },
    {
      id: "risk",
      header: "Risk",
      width: 150,
      sortable: true,
      sortValue: (vehicle) => vehicle.risk,
      render: (vehicle) => <Risk score={vehicle.risk} />,
    },
    {
      id: "unresolved",
      header: "Unresolved",
      width: 120,
      align: "right",
      sortable: true,
      sortValue: (vehicle) => vehicle.unresolved,
      render: (vehicle) => <span className="tabular-nums">{vehicle.unresolved}</span>,
    },
    {
      id: "alerts",
      header: "All alerts",
      width: 110,
      align: "right",
      sortable: true,
      sortValue: (vehicle) => vehicle.alerts,
      render: (vehicle) => <span className="tabular-nums">{vehicle.alerts}</span>,
    },
    {
      id: "last",
      header: "Last alert",
      width: 140,
      align: "right",
      sortable: true,
      sortValue: (vehicle) => new Date(vehicle.lastAlertAt).getTime(),
      render: (vehicle) => (
        <span className="whitespace-nowrap text-muted-foreground">
          {timeAgo(vehicle.lastAlertAt, now)}
        </span>
      ),
      grow: true,
    },
  ];

  return (
    <>
      <PageTitle title="Vehicles">With an alert in the last {RISK_WINDOW_DAYS} days</PageTitle>
      <div className="flex flex-wrap items-center gap-2">
        <Input
          aria-label="Search vehicles"
          placeholder="Search vehicle or model"
          value={q}
          maxLength={40}
          onChange={(event) => setQ(event.target.value)}
          className="w-56 bg-card"
        />
        <span className="ml-auto text-xs text-muted-foreground">
          {formatCount(rows.length)} {rows.length === 1 ? "vehicle" : "vehicles"}
        </span>
      </div>
      <DataTable
        storageKey="vehicles"
        resetKey={q}
        rows={rows}
        rowKey={(vehicle) => vehicle.vehicleId}
        columns={columns}
        rowHeight={48}
        height="min(66vh, 700px)"
        sortable
        initialSort={{ id: "risk", dir: "desc" }}
        empty={data.length === 0 ? "No vehicle has raised an alert." : "No vehicle matches this search."}
        toolbar={
          <span>
            {formatCount(rows.length)} of {formatCount(data.length)} vehicles
          </span>
        }
        footer={<span>Risk is recalculated on every refresh.</span>}
      />
      <p className="max-w-prose text-xs text-muted-foreground">
        Risk runs from 0 to 100. It adds up each alert&apos;s severity, halves it every seven days,
        and counts exposed vehicles more and resolved alerts less. Exercises and false alarms count
        for nothing once resolved as such.
      </p>
    </>
  );
}

const STAGES: Record<string, string> = {
  blocked: "Refused",
  canary: "Testing on 5%",
  promoted: "Installed",
  rolled_back: "Rolled back",
};

export function VehicleDetail({ vehicleId }: { vehicleId: string }) {
  const trpc = useTRPC();
  const now = useNow();
  const { data, error, refetch } = useQuery(
    trpc.soc.vehicle.queryOptions({ vehicleId }, { refetchInterval: 5000 }),
  );
  if (!data) return error ? <LoadError error={error} retry={() => void refetch()} /> : <Loading />;
  const { spec, alerts, faults, updates, risk } = data;
  const unresolved = alerts.filter((alert) => alert.caseStatus !== "resolved").length;
  const exposed = alerts.filter((alert) => alert.live && alert.vehicleState === "open").length;
  const daily = Array.from({ length: 30 }, () => 0);
  for (const alert of alerts) {
    const index = 29 - Math.floor((now - new Date(alert.detectedAt).getTime()) / 86_400_000);
    if (index >= 0 && index < 30) daily[index] = (daily[index] ?? 0) + 1;
  }
  return (
    <>
      <PageTitle title={spec.id}>
        {spec.model}, {spec.powertrain === "EV" ? "electric" : "combustion"}, VIN{" "}
        <span className="font-mono text-xs">{spec.vin}</span>
      </PageTitle>
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="border bg-card px-4 py-3">
          <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
            Risk
          </p>
          <div className="mt-2">
            <Risk score={risk} />
          </div>
        </div>
        <div className="border bg-card px-4 py-3">
          <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
            Unresolved
          </p>
          <p className="mt-1.5 text-2xl leading-none font-semibold tabular-nums">{unresolved}</p>
        </div>
        <div className="border bg-card px-4 py-3">
          <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
            Exposed now
          </p>
          <p
            className={cn(
              "mt-1.5 text-2xl leading-none font-semibold tabular-nums",
              exposed > 0 && "text-critical",
            )}
          >
            {exposed}
          </p>
        </div>
      </div>
      <Section
        title="Security alerts"
        aside={
          <span className="flex items-center gap-2">
            30-day trend
            <Sparkline values={daily} color="var(--signal)" height={18} className="w-20" />
          </span>
        }
      >
        {alerts.length === 0 ? (
          <Empty>This vehicle has never raised an alert.</Empty>
        ) : (
          <AlertTable alerts={alerts} now={now} hideVehicle />
        )}
      </Section>
      <div className="grid items-start gap-5 lg:grid-cols-2">
        <Section title="Faults">
          {faults.length === 0 ? (
            <Empty>No faults recorded.</Empty>
          ) : (
            <ul className="border-t text-sm">
              {faults.map((fault) => {
                const code = dtcCodeSchema.safeParse(fault.dtc);
                return (
                  <li
                    key={fault.id}
                    className="flex justify-between gap-4 border-b px-4 py-2 last:border-b-0"
                  >
                    <span>
                      <span className="font-mono text-xs">{fault.dtc}</span>{" "}
                      {code.success && DTC_CATALOG[code.data].title}
                      <span className="block text-xs text-muted-foreground">
                        {timeAgo(fault.createdAt, now)}
                      </span>
                    </span>
                    <span className="text-muted-foreground capitalize">{fault.status}</span>
                  </li>
                );
              })}
            </ul>
          )}
        </Section>
        <Section title="Firmware updates">
          {updates.length === 0 ? (
            <Empty>No update has been attempted.</Empty>
          ) : (
            <ul className="border-t text-sm">
              {updates.map((update) => (
                <li
                  key={update.id}
                  className="flex justify-between gap-4 border-b px-4 py-2 last:border-b-0"
                >
                  <span>
                    {update.fromVersion} to {update.toVersion}
                    <span className="block text-xs text-muted-foreground">
                      {timeAgo(update.createdAt, now)}
                    </span>
                  </span>
                  <span className="text-muted-foreground">{STAGES[update.stage]}</span>
                </li>
              ))}
            </ul>
          )}
        </Section>
      </div>
    </>
  );
}
