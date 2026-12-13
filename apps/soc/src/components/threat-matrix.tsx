"use client";

import { useQuery } from "@tanstack/react-query";
import { cn } from "@vehicle-monitoring/ui/lib/utils";
import { ATTACKS } from "@vehicle-monitoring/voc-core/ids";
import {
  ATM_TACTICS,
  ATM_TECHNIQUE_COUNT,
  ATM_URL,
  atmName,
  ATTACK_KINDS,
  ATTACK_TECHNIQUES,
} from "@vehicle-monitoring/voc-core/soc";
import Link from "next/link";

import { useTRPC } from "@/lib/api";

import { LoadError, Loading, PageTitle } from "./parts";

/** Attacks matching one cell. Evidence counts only under the tactic it was mapped to. */
const matchesFor = (tacticId: string, techniqueId: string) =>
  ATTACK_KINDS.flatMap((kind) =>
    ATTACK_TECHNIQUES[kind]
      .filter((t) => t.id === techniqueId && t.tacticId === tacticId)
      .map((t) => ({ kind, basis: t.basis })),
  );
const DETECTABLE = new Set(
  ATTACK_KINDS.flatMap((k) =>
    ATTACK_TECHNIQUES[k].filter((t) => t.basis === "detected").map((t) => t.id),
  ),
).size;

const isMonitored = (tactic: (typeof ATM_TACTICS)[number]) =>
  tactic.techniques.some((id) => matchesFor(tactic.id, id).length > 0);

export function ThreatMatrix() {
  const trpc = useTRPC();
  const { data, error, refetch } = useQuery(
    trpc.soc.attackCounts.queryOptions(undefined, { refetchInterval: 10_000 }),
  );
  if (!data) return error ? <LoadError error={error} retry={() => void refetch()} /> : <Loading />;
  return (
    <>
      <PageTitle title="Threat matrix">
        Detects {DETECTABLE} of {ATM_TECHNIQUE_COUNT} techniques, counts from the last 30 days
      </PageTitle>
      <p className="max-w-prose text-sm text-muted-foreground">
        The detector reads only CAN bus traffic, so most of the matrix is out of its sight. An empty
        cell means &quot;not monitored&quot;, not &quot;safe&quot;.
      </p>
      <p className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
        <span className="text-muted-foreground">Jump to what is monitored:</span>
        {ATM_TACTICS.filter(isMonitored).map((tactic) => (
          <a key={tactic.id} href={`#${tactic.id}`} className="underline underline-offset-4">
            {tactic.name}
          </a>
        ))}
      </p>
      <div className="overflow-x-auto border bg-card" tabIndex={0} role="region" aria-label="Matrix">
        <div className="flex w-max gap-px bg-border">
          {ATM_TACTICS.map((tactic) => {
            return (
              <section
                key={tactic.id}
                id={tactic.id}
                className={cn("bg-card", isMonitored(tactic) ? "w-52" : "w-36")}
              >
                <h2 className="flex h-12 items-end border-b px-2.5 pb-2 text-xs font-semibold">
                  {tactic.name}
                </h2>
                <ul>
                  {tactic.techniques.map((id) => {
                    const matches = matchesFor(tactic.id, id);
                    const name = atmName(id);
                    if (matches.length === 0)
                      return (
                        <li key={id} className="px-2.5 py-1.5 text-xs text-muted-foreground">
                          {name}
                        </li>
                      );
                    const implied = matches.every((m) => m.basis === "implied");
                    return (
                      <li
                        key={id}
                        className={cn(
                          "m-1.5 border p-2 text-xs",
                          implied ? "border-dashed border-muted-foreground" : "border-foreground bg-secondary",
                        )}
                      >
                        <a
                          href={`${ATM_URL}/technique/${tactic.id}/${id}`}
                          target="_blank"
                          rel="noreferrer"
                          className="font-semibold underline-offset-4 hover:underline"
                        >
                          {name}
                        </a>
                        {implied && <p className="text-muted-foreground">Implied, not seen directly</p>}
                        <ul className="mt-1.5 space-y-0.5">
                          {matches.map(({ kind }) => (
                            <li key={kind}>
                              <Link
                                href={{ pathname: "/alerts", query: { status: "all", kind } }}
                                className="flex justify-between gap-2 hover:underline"
                              >
                                {ATTACKS[kind].label}
                                <span className="font-semibold tabular-nums">
                                  {data.find((d) => d.kind === kind)?.total ?? 0}
                                </span>
                              </Link>
                            </li>
                          ))}
                        </ul>
                      </li>
                    );
                  })}
                </ul>
              </section>
            );
          })}
        </div>
      </div>
      <p className="max-w-prose text-xs text-muted-foreground">
        Tactics and techniques come from the{" "}
        <a href={ATM_URL} target="_blank" rel="noreferrer" className="underline underline-offset-4">
          Auto-ISAC Automotive Threat Matrix
        </a>
        . Matching them to these attacks is this project&apos;s own reading.
      </p>
    </>
  );
}
