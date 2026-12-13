"use client";

import { cn } from "@vehicle-monitoring/ui/lib/utils";
import { Button } from "@vehicle-monitoring/ui/components/button";
import { riskBand, type SocSeverity } from "@vehicle-monitoring/voc-core/soc";
import { ATTACKS } from "@vehicle-monitoring/voc-core/ids";
import Link from "next/link";

import { type Alert, errorText } from "@/lib/api";
import { timeAgo } from "@/lib/format";

export function Section({
  title,
  aside,
  className,
  children,
}: {
  title: string;
  aside?: React.ReactNode;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <section className={cn("min-w-0 border bg-card", className)}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 px-4 pt-3.5 pb-2.5">
        <h2 className="text-sm font-semibold">{title}</h2>
        {aside && <div className="text-xs text-muted-foreground">{aside}</div>}
      </div>
      {children}
    </section>
  );
}

export function PageTitle({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
      <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
      {children && <p className="text-sm text-muted-foreground">{children}</p>}
    </div>
  );
}

const SEVERITY: Record<SocSeverity, { label: string; bars: number; tone: string }> = {
  critical: { label: "Critical", bars: 3, tone: "bg-critical" },
  high: { label: "High", bars: 2, tone: "bg-warning" },
  medium: { label: "Medium", bars: 1, tone: "bg-muted-foreground" },
};
/** Level is shown by bar count and word as well as colour. */
export function Severity({ level }: { level: SocSeverity }) {
  const { label, bars, tone } = SEVERITY[level];
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
      <span aria-hidden className="flex items-end gap-px">
        {[1, 2, 3].map((n) => (
          <span
            key={n}
            className={cn("w-[3px]", n <= bars ? tone : "bg-border")}
            style={{ height: 3 + n * 3 }}
          />
        ))}
      </span>
      {label}
    </span>
  );
}

export function vehicleCondition(alert: Pick<Alert, "vehicleState" | "live">) {
  if (alert.vehicleState === "closed") return { label: "Attack ended", tone: "text-signal" };
  if (!alert.live) return { label: "No contact", tone: "text-muted-foreground" };
  return alert.vehicleState === "open"
    ? { label: "Exposed", tone: "text-critical" }
    : { label: "Isolated", tone: "text-warning" };
}
export function VehicleCondition({ alert }: { alert: Pick<Alert, "vehicleState" | "live"> }) {
  const { label, tone } = vehicleCondition(alert);
  return <span className={cn("font-medium whitespace-nowrap", tone)}>{label}</span>;
}

export const CASE_LABEL: Record<Alert["caseStatus"], string> = {
  new: "New",
  investigating: "Investigating",
  resolved: "Resolved",
};

export function Risk({ score }: { score: number }) {
  const band = riskBand(score);
  return (
    <span className="inline-flex items-center gap-2" title={`Risk is ${band}: ${score} of 100`}>
      <span aria-hidden className="h-1.5 w-16 overflow-hidden bg-muted">
        <span
          className={cn(
            "block h-full",
            band === "high" ? "bg-critical" : band === "elevated" ? "bg-warning" : "bg-muted-foreground",
          )}
          style={{ width: `${score}%` }}
        />
      </span>
      <span className="w-6 text-right font-semibold tabular-nums">{score}</span>
    </span>
  );
}

export const Empty = ({ children }: { children: React.ReactNode }) => (
  <p className="px-4 pb-4 text-sm text-muted-foreground">{children}</p>
);

export function Loading() {
  return (
    <p role="status" className="py-16 text-center text-sm text-muted-foreground">
      Loading…
    </p>
  );
}

export function LoadError({ error, retry }: { error: unknown; retry: () => void }) {
  return (
    <div role="alert" className="border bg-card p-6 text-sm">
      <p>{errorText(error)}</p>
      <Button className="mt-3" variant="outline" onClick={retry}>
        Try again
      </Button>
    </div>
  );
}

export const selectClass =
  "h-8 border border-input bg-card px-2 text-xs text-foreground outline-none focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring/50 disabled:opacity-50";

export const thClass = "px-4 py-2 text-left text-xs font-normal text-muted-foreground";
export const tdClass = "px-4 py-2.5 align-baseline";

export function AlertTable({
  alerts,
  now,
  hideVehicle,
}: {
  alerts: Alert[];
  now: number;
  hideVehicle?: boolean;
}) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="border-b">
          <tr>
            <th className={thClass}>Alert</th>
            <th className={thClass}>Severity</th>
            <th className={thClass}>Vehicle status</th>
            <th className={cn(thClass, "max-md:hidden")}>Case</th>
            <th className={cn(thClass, "max-md:hidden")}>Owner</th>
            <th className={cn(thClass, "max-sm:hidden")}>Detected</th>
          </tr>
        </thead>
        <tbody>
          {alerts.map((a) => (
            <tr key={a.id} className="relative border-b last:border-b-0 hover:bg-muted/60">
              <td className={tdClass}>
                {/* The link covers the row, so anywhere on it opens the alert. */}
                <Link
                  href={`/alerts/${a.id}`}
                  className="font-semibold whitespace-nowrap outline-none after:absolute after:inset-0 focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-ring"
                >
                  {hideVehicle ? ATTACKS[a.kind].label : a.vehicleId}
                </Link>
                {!hideVehicle && (
                  <span className="block text-xs text-muted-foreground">{ATTACKS[a.kind].label}</span>
                )}
              </td>
              <td className={tdClass}>
                <Severity level={a.severity} />
              </td>
              <td className={tdClass}>
                <VehicleCondition alert={a} />
              </td>
              <td className={cn(tdClass, "max-md:hidden")}>{CASE_LABEL[a.caseStatus]}</td>
              <td className={cn(tdClass, "max-md:hidden")}>
                {a.assigneeName ?? <span className="text-muted-foreground">Nobody</span>}
              </td>
              <td className={cn(tdClass, "whitespace-nowrap text-muted-foreground max-sm:hidden")}>
                {timeAgo(a.detectedAt, now)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Pager({
  page,
  pageSize,
  total,
  onPage,
}: {
  page: number;
  pageSize: number;
  total: number;
  onPage: (page: number) => void;
}) {
  if (total <= pageSize && page === 0) return null;
  return (
    <div className="flex items-center justify-end gap-3 border-t px-4 py-2.5 text-xs text-muted-foreground">
      <span className="tabular-nums">
        {total === 0 ? 0 : page * pageSize + 1}–{Math.min(total, (page + 1) * pageSize)} of {total}
      </span>
      <Button size="sm" variant="outline" disabled={page === 0} onClick={() => onPage(page - 1)}>
        Previous
      </Button>
      <Button
        size="sm"
        variant="outline"
        disabled={(page + 1) * pageSize >= total}
        onClick={() => onPage(page + 1)}
      >
        Next
      </Button>
    </div>
  );
}
