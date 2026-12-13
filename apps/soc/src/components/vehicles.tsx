"use client";

import { useQuery } from "@tanstack/react-query";
import { DTC_CATALOG, dtcCodeSchema } from "@vehicle-monitoring/voc-core/dtc";
import { RISK_WINDOW_DAYS } from "@vehicle-monitoring/voc-core/soc";
import Link from "next/link";

import { useTRPC } from "@/lib/api";
import { timeAgo } from "@/lib/format";
import { useNow } from "@/lib/use-now";

import { AlertTable, Empty, LoadError, Loading, PageTitle, Risk, Section, tdClass, thClass } from "./parts";

export function VehicleList() {
  const trpc = useTRPC();
  const now = useNow();
  const { data, error, refetch } = useQuery(
    trpc.soc.vehicles.queryOptions(undefined, { refetchInterval: 5000 }),
  );
  if (!data) return error ? <LoadError error={error} retry={() => void refetch()} /> : <Loading />;
  return (
    <>
      <PageTitle title="Vehicles">With an alert in the last {RISK_WINDOW_DAYS} days</PageTitle>
      <div className="overflow-x-auto border bg-card">
        {data.length === 0 ? (
          <p className="p-6 text-sm text-muted-foreground">No vehicle has raised an alert.</p>
        ) : (
          <table className="w-full text-sm">
            <thead className="border-b">
              <tr>
                <th className={thClass}>Vehicle</th>
                <th className={thClass}>Risk</th>
                <th className={thClass}>Unresolved</th>
                <th className={thClass}>All alerts</th>
                <th className={thClass}>Last alert</th>
              </tr>
            </thead>
            <tbody>
              {data.map((v) => (
                <tr key={v.vehicleId} className="relative border-b last:border-b-0 hover:bg-muted/60">
                  <td className={tdClass}>
                    <Link
                      href={`/vehicles/${v.vehicleId}`}
                      className="font-semibold outline-none after:absolute after:inset-0 focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-ring"
                    >
                      {v.vehicleId}
                    </Link>
                    <span className="block text-xs text-muted-foreground">{v.model}</span>
                  </td>
                  <td className={tdClass}>
                    <Risk score={v.risk} />
                  </td>
                  <td className={`${tdClass} tabular-nums`}>{v.unresolved}</td>
                  <td className={`${tdClass} tabular-nums`}>{v.alerts}</td>
                  <td className={`${tdClass} whitespace-nowrap text-muted-foreground`}>
                    {timeAgo(v.lastAlertAt, now)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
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
  return (
    <>
      <PageTitle title={spec.id}>
        {spec.model}, {spec.powertrain === "EV" ? "electric" : "combustion"}, VIN{" "}
        <span className="font-mono text-xs">{spec.vin}</span>
      </PageTitle>
      <div className="flex items-center gap-3 text-sm">
        Risk <Risk score={risk} />
      </div>
      <Section title="Security alerts" aside="Newest first">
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
              {faults.map((f) => {
                const code = dtcCodeSchema.safeParse(f.dtc);
                return (
                  <li key={f.id} className="flex justify-between gap-4 border-b px-4 py-2 last:border-b-0">
                    <span>
                      <span className="font-mono text-xs">{f.dtc}</span>{" "}
                      {code.success && DTC_CATALOG[code.data].title}
                      <span className="block text-xs text-muted-foreground">
                        {timeAgo(f.createdAt, now)}
                      </span>
                    </span>
                    <span className="text-muted-foreground capitalize">{f.status}</span>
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
              {updates.map((u) => (
                <li key={u.id} className="flex justify-between gap-4 border-b px-4 py-2 last:border-b-0">
                  <span>
                    {u.fromVersion} to {u.toVersion}
                    <span className="block text-xs text-muted-foreground">
                      {timeAgo(u.createdAt, now)}
                    </span>
                  </span>
                  <span className="text-muted-foreground">{STAGES[u.stage]}</span>
                </li>
              ))}
            </ul>
          )}
        </Section>
      </div>
    </>
  );
}
