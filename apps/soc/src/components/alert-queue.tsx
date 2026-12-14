"use client";

import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import { Button } from "@vehicle-monitoring/ui/components/button";
import { Input } from "@vehicle-monitoring/ui/components/input";
import { ATTACKS } from "@vehicle-monitoring/voc-core/ids";
import { ATTACK_KINDS, SOC_SEVERITIES } from "@vehicle-monitoring/voc-core/soc";
import type { Route } from "next";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useMemo, useState } from "react";
import { toast } from "sonner";

import { type Alert, useTRPC } from "@/lib/api";
import { formatCount, timeAgo } from "@/lib/format";
import { useNow } from "@/lib/use-now";

import { type DataColumn, DataTable, type SortState } from "./data-table";
import {
  CASE_LABEL,
  PageTitle,
  Severity,
  VehicleCondition,
  selectClass,
} from "./parts";

const STATUSES = ["unresolved", "new", "investigating", "resolved", "all"] as const;
const OWNERS = ["me", "none"] as const;
const SORT_FIELDS = ["vehicle", "severity", "case", "detected"] as const;
const DIRECTIONS = ["asc", "desc"] as const;
const pick = <T extends string>(options: readonly T[], value: string | null) =>
  options.find((option) => option === value);
const sentence = (value: string) => value[0]!.toUpperCase() + value.slice(1);

/** Filters live in the address, so a view can be shared and the back button keeps it. */
export function AlertQueue() {
  const trpc = useTRPC();
  const router = useRouter();
  const params = useSearchParams();
  const now = useNow();
  const filters = {
    status: pick(STATUSES, params.get("status")) ?? "unresolved",
    severity: pick(SOC_SEVERITIES, params.get("severity")),
    kind: pick(ATTACK_KINDS, params.get("kind")),
    owner: pick(OWNERS, params.get("owner")),
    vehicle: params.get("vehicle")?.slice(0, 20) || undefined,
  };
  const [vehicleText, setVehicleText] = useState(filters.vehicle ?? "");
  const sortField = pick(SORT_FIELDS, params.get("sort"));
  const sortDir = pick(DIRECTIONS, params.get("dir")) ?? "asc";
  const apiSort =
    sortField === "detected" ? (sortDir === "asc" ? "oldest" : "newest") : (sortField ?? "urgency");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const query = useInfiniteQuery(
    trpc.soc.alerts.infiniteQueryOptions(
      { ...filters, sort: apiSort, dir: sortDir, cursor: 0 },
      {
        initialCursor: 0,
        getNextPageParam: (lastPage, allPages) =>
          allPages.length * lastPage.pageSize < lastPage.total ? allPages.length : undefined,
        refetchInterval: 4000,
        placeholderData: keepPreviousData,
      },
    ),
  );
  const alerts = useMemo(() => {
    const seen = new Set<string>();
    return (query.data?.pages ?? [])
      .flatMap((page) => page.alerts)
      .filter((alert) => {
        if (seen.has(alert.id)) return false;
        seen.add(alert.id);
        return true;
      });
  }, [query.data]);
  const total = query.data?.pages[0]?.total ?? 0;

  const set = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    router.replace(`/alerts?${next}` as Route, { scroll: false });
  };
  const setSort = (next: SortState) => {
    const search = new URLSearchParams(params);
    if (!next) {
      search.delete("sort");
      search.delete("dir");
    } else {
      search.set("sort", next.id);
      search.set("dir", next.dir);
    }
    router.replace(`/alerts?${search}` as Route, { scroll: false });
  };
  const filtered = !!(
    filters.severity ||
    filters.kind ||
    filters.owner ||
    filters.vehicle ||
    filters.status !== "unresolved"
  );

  const columns: DataColumn<Alert>[] = [
    {
      id: "vehicle",
      header: "Alert",
      width: 220,
      sortable: true,
      sortValue: (alert) => alert.vehicleId,
      render: (alert) => (
        <div className="min-w-0">
          <Link
            href={`/alerts/${alert.id}`}
            className="block truncate font-semibold hover:underline"
          >
            {alert.vehicleId}
          </Link>
          <span className="block truncate text-xs text-muted-foreground">
            {ATTACKS[alert.kind].label}
          </span>
        </div>
      ),
    },
    {
      id: "severity",
      header: "Severity",
      width: 115,
      sortable: true,
      sortValue: (alert) => alert.severity,
      render: (alert) => <Severity level={alert.severity} />,
    },
    {
      id: "status",
      header: "Vehicle status",
      width: 140,
      render: (alert) => <VehicleCondition alert={alert} />,
    },
    {
      id: "case",
      header: "Case",
      width: 120,
      sortable: true,
      sortValue: (alert) => CASE_LABEL[alert.caseStatus],
      render: (alert) => CASE_LABEL[alert.caseStatus],
    },
    {
      id: "owner",
      header: "Owner",
      width: 150,
      render: (alert) =>
        alert.assigneeName ?? <span className="text-muted-foreground">Nobody</span>,
    },
    {
      id: "detected",
      header: "Detected",
      width: 130,
      align: "right",
      sortable: true,
      sortValue: (alert) => new Date(alert.detectedAt).getTime(),
      render: (alert) => (
        <span className="whitespace-nowrap text-muted-foreground">
          {timeAgo(alert.detectedAt, now)}
        </span>
      ),
      grow: true,
    },
  ];

  return (
    <>
      <PageTitle title="Alerts">{query.data && `${formatCount(total)} found`}</PageTitle>
      <div role="search" aria-label="Filter alerts" className="flex flex-wrap items-center gap-2">
        <select
          aria-label="Case"
          className={selectClass}
          value={filters.status}
          onChange={(event) => set("status", event.target.value)}
        >
          {STATUSES.map((status) => (
            <option key={status} value={status}>
              {status === "all" ? "All cases" : sentence(status)}
            </option>
          ))}
        </select>
        <select
          aria-label="Severity"
          className={selectClass}
          value={filters.severity ?? ""}
          onChange={(event) => set("severity", event.target.value)}
        >
          <option value="">Any severity</option>
          {SOC_SEVERITIES.map((severity) => (
            <option key={severity} value={severity}>
              {sentence(severity)}
            </option>
          ))}
        </select>
        <select
          aria-label="Attack type"
          className={selectClass}
          value={filters.kind ?? ""}
          onChange={(event) => set("kind", event.target.value)}
        >
          <option value="">Any attack</option>
          {ATTACK_KINDS.map((kind) => (
            <option key={kind} value={kind}>
              {ATTACKS[kind].label}
            </option>
          ))}
        </select>
        <select
          aria-label="Owner"
          className={selectClass}
          value={filters.owner ?? ""}
          onChange={(event) => set("owner", event.target.value)}
        >
          <option value="">Any owner</option>
          <option value="me">Mine</option>
          <option value="none">Nobody</option>
        </select>
        <Input
          aria-label="Vehicle"
          placeholder="Vehicle, e.g. VOC-1234"
          maxLength={20}
          value={vehicleText}
          onChange={(event) => {
            setVehicleText(event.target.value);
            set("vehicle", event.target.value.trim());
          }}
          className="w-48 bg-card"
        />
        {filtered && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setVehicleText("");
              router.replace("/alerts" as Route);
            }}
          >
            Clear
          </Button>
        )}
      </div>

      {!query.data ? (
        query.error ? (
          <div className="border bg-card p-6 text-sm">
            <p>The alert queue could not be loaded.</p>
            <Button className="mt-3" variant="outline" onClick={() => void query.refetch()}>
              Try again
            </Button>
          </div>
        ) : (
          <p role="status" className="py-16 text-center text-sm text-muted-foreground">
            Loading…
          </p>
        )
      ) : (
        <DataTable
          storageKey="alerts"
          resetKey={`${filters.status}|${filters.severity ?? ""}|${filters.kind ?? ""}|${filters.owner ?? ""}|${filters.vehicle ?? ""}|${apiSort}|${sortDir}`}
          rows={alerts}
          rowKey={(alert) => alert.id}
          columns={columns}
          rowHeight={48}
          height="min(68vh, 720px)"
          sortable
          sort={sortField ? { id: sortField, dir: sortDir } : null}
          onSortChange={setSort}
          selectable
          selected={selected}
          onSelectedChange={setSelected}
          hasNextPage={query.hasNextPage}
          loading={query.isFetchingNextPage}
          onLoadMore={() => void query.fetchNextPage()}
          empty={
            filtered
              ? "No alerts match these filters."
              : "No open alerts. When a vehicle app detects an attack it appears here."
          }
          toolbar={
            selected.size > 0 ? (
              <>
                <span className="font-medium text-foreground">{selected.size} selected</span>
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => {
                    void navigator.clipboard.writeText([...selected].join("\n"));
                    toast.success(`${selected.size} alert IDs copied`);
                  }}
                >
                  Copy IDs
                </Button>
                <Button size="xs" variant="ghost" onClick={() => setSelected(new Set())}>
                  Clear
                </Button>
              </>
            ) : (
              <span>
                {formatCount(alerts.length)} of {formatCount(total)} loaded
              </span>
            )
          }
          footer={
            <>
              <span>
                {formatCount(alerts.length)} loaded · {formatCount(total)} total
              </span>
              <span>
                {query.isFetchingNextPage
                  ? "Loading more…"
                  : query.hasNextPage
                    ? "Scroll for more"
                    : "All loaded"}
              </span>
            </>
          }
        />
      )}
    </>
  );
}
