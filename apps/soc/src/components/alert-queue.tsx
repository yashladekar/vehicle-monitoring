"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Input } from "@vehicle-monitoring/ui/components/input";
import { ATTACKS } from "@vehicle-monitoring/voc-core/ids";
import { ATTACK_KINDS, SOC_SEVERITIES } from "@vehicle-monitoring/voc-core/soc";
import type { Route } from "next";
import { useRouter, useSearchParams } from "next/navigation";

import { useTRPC } from "@/lib/api";
import { formatCount } from "@/lib/format";
import { useNow } from "@/lib/use-now";

import { AlertTable, LoadError, Loading, Pager, PageTitle, selectClass } from "./parts";

const STATUSES = ["unresolved", "new", "investigating", "resolved", "all"] as const;
const OWNERS = ["me", "none"] as const;
const pick = <T extends string>(options: readonly T[], value: string | null) =>
  options.find((o) => o === value);
const sentence = (s: string) => s[0]!.toUpperCase() + s.slice(1);

/** Filters live in the address, so a view can be shared and the back button keeps it. */
export function AlertQueue() {
  const trpc = useTRPC();
  const router = useRouter();
  const params = useSearchParams();
  const now = useNow();
  const page = Math.min(1000, Math.max(0, Math.floor(Number(params.get("page"))) || 0));
  const filters = {
    status: pick(STATUSES, params.get("status")) ?? "unresolved",
    severity: pick(SOC_SEVERITIES, params.get("severity")),
    kind: pick(ATTACK_KINDS, params.get("kind")),
    owner: pick(OWNERS, params.get("owner")),
    vehicle: params.get("vehicle")?.slice(0, 20) || undefined,
  };
  const { data, error, refetch } = useQuery(
    trpc.soc.alerts.queryOptions(
      { ...filters, page },
      { refetchInterval: 4000, placeholderData: keepPreviousData },
    ),
  );
  const set = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    if (key !== "page") next.delete("page");
    router.replace(`/alerts?${next}` as Route, { scroll: false });
  };

  return (
    <>
      <PageTitle title="Alerts">{data && `${formatCount(data.total)} found`}</PageTitle>
      <div role="search" aria-label="Filter alerts" className="flex flex-wrap gap-2">
        <select
          aria-label="Case"
          className={selectClass}
          value={filters.status}
          onChange={(e) => set("status", e.target.value)}
        >
          {STATUSES.map((s) => (
            <option key={s} value={s}>
              {s === "all" ? "All cases" : sentence(s)}
            </option>
          ))}
        </select>
        <select
          aria-label="Severity"
          className={selectClass}
          value={filters.severity ?? ""}
          onChange={(e) => set("severity", e.target.value)}
        >
          <option value="">Any severity</option>
          {SOC_SEVERITIES.map((s) => (
            <option key={s} value={s}>
              {sentence(s)}
            </option>
          ))}
        </select>
        <select
          aria-label="Attack type"
          className={selectClass}
          value={filters.kind ?? ""}
          onChange={(e) => set("kind", e.target.value)}
        >
          <option value="">Any attack</option>
          {ATTACK_KINDS.map((k) => (
            <option key={k} value={k}>
              {ATTACKS[k].label}
            </option>
          ))}
        </select>
        <select
          aria-label="Owner"
          className={selectClass}
          value={filters.owner ?? ""}
          onChange={(e) => set("owner", e.target.value)}
        >
          <option value="">Any owner</option>
          <option value="me">Mine</option>
          <option value="none">Nobody</option>
        </select>
        <Input
          aria-label="Vehicle"
          placeholder="Vehicle, e.g. VOC-1234"
          maxLength={20}
          defaultValue={filters.vehicle}
          onChange={(e) => set("vehicle", e.target.value.trim())}
          className="w-48 bg-card"
        />
      </div>
      {!data ? (
        error ? (
          <LoadError error={error} retry={() => void refetch()} />
        ) : (
          <Loading />
        )
      ) : (
        <div className="border bg-card">
          {data.alerts.length === 0 ? (
            <p className="p-6 text-sm text-muted-foreground">No alerts match these filters.</p>
          ) : (
            <AlertTable alerts={data.alerts} now={now} />
          )}
          <Pager
            page={page}
            pageSize={data.pageSize}
            total={data.total}
            onPage={(p) => set("page", String(p))}
          />
        </div>
      )}
    </>
  );
}
