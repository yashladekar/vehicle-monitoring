"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";

import { useTRPC } from "@/lib/api";
import { formatDateTime } from "@/lib/format";

import { LoadError, Loading, Pager, PageTitle, tdClass, thClass } from "./parts";

export function AuditLog() {
  const trpc = useTRPC();
  const [page, setPage] = useState(0);
  const { data, error, refetch } = useQuery(
    trpc.soc.audit.queryOptions(
      { page },
      { refetchInterval: 5000, placeholderData: keepPreviousData },
    ),
  );
  if (!data) return error ? <LoadError error={error} retry={() => void refetch()} /> : <Loading />;
  return (
    <>
      <PageTitle title="Audit log">Everything people did in the SOC, newest first</PageTitle>
      <div className="border bg-card">
        {data.events.length === 0 ? (
          <p className="p-6 text-sm text-muted-foreground">Nobody has done anything yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="border-b">
                <tr>
                  <th className={thClass}>Time</th>
                  <th className={thClass}>Who</th>
                  <th className={thClass}>Alert</th>
                  <th className={thClass}>What</th>
                </tr>
              </thead>
              <tbody>
                {data.events.map((e) => (
                  <tr key={e.id} className="border-b last:border-b-0">
                    <td className={`${tdClass} whitespace-nowrap text-muted-foreground tabular-nums`}>
                      {formatDateTime(e.createdAt)}
                    </td>
                    <td className={`${tdClass} whitespace-nowrap`}>{e.actorName}</td>
                    <td className={`${tdClass} whitespace-nowrap`}>
                      {e.alertId && (
                        <Link
                          href={`/alerts/${e.alertId}`}
                          className="underline decoration-border underline-offset-4 hover:decoration-foreground"
                        >
                          {e.vehicleId}
                        </Link>
                      )}
                    </td>
                    <td className={`${tdClass} min-w-64 break-words whitespace-pre-wrap`}>{e.detail}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <Pager page={page} pageSize={data.pageSize} total={data.total} onPage={setPage} />
      </div>
    </>
  );
}
