"use client";

import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import { Button } from "@vehicle-monitoring/ui/components/button";
import { Input } from "@vehicle-monitoring/ui/components/input";
import Link from "next/link";
import { useDeferredValue, useMemo, useState } from "react";

import { useTRPC, type Outputs } from "@/lib/api";
import { formatCount, formatDateTime } from "@/lib/format";

import { type DataColumn, DataTable, type SortState } from "./data-table";
import { PageTitle, selectClass } from "./parts";

type Event = Outputs["audit"]["events"][number];

const TYPES = [
  ["", "Any action"],
  ["note", "Note"],
  ["assigned", "Assignment"],
  ["action", "Response"],
  ["playbook", "Playbook"],
  ["resolved", "Resolved"],
  ["reopened", "Reopened"],
  ["export", "Report export"],
  ["role", "Role change"],
] as const;

export function AuditLog() {
  const trpc = useTRPC();
  const [q, setQ] = useState("");
  const [type, setType] = useState("");
  const [sort, setSort] = useState<SortState>({ id: "time", dir: "desc" });
  const deferredQ = useDeferredValue(q.trim());
  const query = useInfiniteQuery(
    trpc.soc.audit.infiniteQueryOptions(
      {
        cursor: 0,
        q: deferredQ || undefined,
        type: type || undefined,
        order: sort?.dir === "asc" ? "oldest" : "newest",
      },
      {
        initialCursor: 0,
        getNextPageParam: (lastPage, allPages) =>
          allPages.length * lastPage.pageSize < lastPage.total ? allPages.length : undefined,
        refetchInterval: 5000,
        placeholderData: keepPreviousData,
      },
    ),
  );
  const events = useMemo(() => {
    const seen = new Set<string>();
    return (query.data?.pages ?? [])
      .flatMap((page) => page.events)
      .filter((event) => {
        if (seen.has(event.id)) return false;
        seen.add(event.id);
        return true;
      });
  }, [query.data]);
  const total = query.data?.pages[0]?.total ?? 0;

  const columns: DataColumn<Event>[] = [
    {
      id: "time",
      header: "Time",
      width: 170,
      sortable: true,
      sortValue: (event) => new Date(event.createdAt).getTime(),
      render: (event) => (
        <span className="whitespace-nowrap text-muted-foreground tabular-nums">
          {formatDateTime(event.createdAt)}
        </span>
      ),
    },
    {
      id: "who",
      header: "Who",
      width: 150,
      render: (event) => <span className="truncate">{event.actorName}</span>,
    },
    {
      id: "alert",
      header: "Alert",
      width: 150,
      render: (event) =>
        event.alertId && event.vehicleId ? (
          <Link
            href={`/alerts/${event.alertId}`}
            className="underline decoration-border underline-offset-4 hover:decoration-foreground"
          >
            {event.vehicleId}
          </Link>
        ) : (
          <span className="text-muted-foreground">—</span>
        ),
    },
    {
      id: "what",
      header: "What",
      width: 420,
      grow: true,
      render: (event) => (
        <span className="line-clamp-2 break-words whitespace-pre-wrap" title={event.detail}>
          {event.detail}
        </span>
      ),
    },
  ];

  return (
    <>
      <PageTitle title="Audit log">
        {query.data ? `${formatCount(total)} entries` : "Everything people did in the SOC"}
      </PageTitle>
      <div role="search" aria-label="Filter audit log" className="flex flex-wrap items-center gap-2">
        <Input
          aria-label="Search"
          placeholder="Search detail, person or vehicle"
          value={q}
          maxLength={80}
          onChange={(event) => setQ(event.target.value)}
          className="w-64 bg-card"
        />
        <select
          aria-label="Action"
          className={selectClass}
          value={type}
          onChange={(event) => setType(event.target.value)}
        >
          {TYPES.map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
        {(q || type) && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setQ("");
              setType("");
            }}
          >
            Clear
          </Button>
        )}
      </div>
      {!query.data ? (
        query.error ? (
          <div className="border bg-card p-6 text-sm">
            <p>The audit log could not be loaded.</p>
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
          storageKey="audit"
          resetKey={`${deferredQ}|${type}|${sort?.id ?? ""}|${sort?.dir ?? ""}`}
          rows={events}
          rowKey={(event) => event.id}
          columns={columns}
          rowHeight={52}
          height="min(68vh, 720px)"
          sortable
          sort={sort}
          onSortChange={setSort}
          hasNextPage={query.hasNextPage}
          loading={query.isFetchingNextPage}
          onLoadMore={() => void query.fetchNextPage()}
          empty={q || type ? "No entry matches these filters." : "Nobody has done anything yet."}
          toolbar={
            <span>
              {formatCount(events.length)} of {formatCount(total)} loaded
            </span>
          }
          footer={
            <>
              <span>
                {formatCount(events.length)} loaded · {formatCount(total)} total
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
