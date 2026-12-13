"use client";

import { Button } from "@vehicle-monitoring/ui/components/button";
import { cn } from "@vehicle-monitoring/ui/lib/utils";
import { type AttackKind, ATTACKS, IDS_RULES } from "@vehicle-monitoring/voc-core";

import { formatAgo, formatCount } from "@/lib/format";
import type { SecurityAlert } from "@/simulation/protocol";
import { simulation, useSim } from "@/simulation/store";

import { Section } from "./operations-panel";
import { useVoc } from "./voc-provider";

const STATUS: Record<SecurityAlert["status"], { label: string; tone: string }> = {
  open: { label: "Open", tone: "text-critical" },
  contained: { label: "Contained", tone: "text-warning" },
  closed: { label: "Closed", tone: "text-signal" },
};

export function SecurityPanel() {
  const alerts = useSim((s) => s.snapshot?.alerts);
  const now = useSim((s) => Math.floor(s.snapshot?.timeS ?? 0));
  if (!alerts) return null;

  const timed = alerts.flatMap((a) => (a.detectedInS === null ? [] : [a.detectedInS]));
  const detect = timed.length > 0 ? timed.reduce((a, b) => a + b, 0) / timed.length : null;
  const blocked = alerts.reduce((sum, a) => sum + a.blockedFrames, 0);
  const rank = { open: 0, contained: 1, closed: 2 };
  const ordered = [...alerts].sort((a, b) => rank[a.status] - rank[b.status] || b.firstS - a.firstS);

  return (
    <>
      <Section title="Intrusion alerts" aside={`${alerts.filter((a) => a.status !== "closed").length} active`}>
        <dl className="grid grid-cols-2 gap-3 text-xs">
          <div>
            <dt className="text-muted-foreground">Mean time to detect</dt>
            <dd className="text-lg leading-tight font-semibold">
              {detect === null ? "–" : `${detect.toFixed(1)} s`}
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Injected frames blocked</dt>
            <dd className="text-lg leading-tight font-semibold">{formatCount(Math.round(blocked))}</dd>
          </div>
        </dl>
        {ordered.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No intrusions detected. Start an exercise below to see one.
          </p>
        ) : (
          <ul className="-mx-4 border-t">
            {ordered.map((a) => (
              <AlertRow key={a.id} alert={a} now={now} />
            ))}
          </ul>
        )}
      </Section>
      <Exercise alerts={alerts} />
    </>
  );
}

function AlertRow({ alert, now }: { alert: SecurityAlert; now: number }) {
  const { select, selectedId, deployCanary, deploying, released, setPanel } = useVoc();
  const { vehicleId, kind, status } = alert;
  return (
    <li className={cn("border-b px-4 py-3 text-xs last:border-b-0", selectedId === vehicleId && "bg-secondary/60")}>
      <button type="button" onClick={() => select(vehicleId)} className="block w-full text-left">
        <span className="flex items-baseline justify-between gap-2">
          <span className="text-sm font-semibold">{vehicleId}</span>
          <span className={cn("font-medium", STATUS[status].tone)}>{STATUS[status].label}</span>
        </span>
        <span className="mt-0.5 block text-muted-foreground">
          {ATTACKS[kind].label}, {formatAgo(now - alert.firstS)}
          {alert.detectedInS !== null && `, detected in ${alert.detectedInS.toFixed(1)} s`}
        </span>
      </button>
      {status !== "closed" && (
        <>
          <ul className="mt-2 space-y-1">
            {alert.findings.map((f) => (
              <li key={`${f.rule}-${f.canId}`}>
                <span className="font-medium">{IDS_RULES[f.rule]}.</span>{" "}
                <span className="text-muted-foreground">{f.evidence}</span>
              </li>
            ))}
          </ul>
          <div className="mt-2.5">
            {status === "open" ? (
              <Button size="sm" onClick={() => simulation.send({ type: "isolate", vehicleId })}>
                Isolate vehicle
              </Button>
            ) : kind !== "flood" ? (
              <Button size="sm" onClick={() => simulation.send({ type: "evict_node", vehicleId })}>
                Evict node and rotate keys
              </Button>
            ) : released ? (
              <Button size="sm" disabled={deploying} onClick={() => void deployCanary(vehicleId)}>
                Patch with canary OTA
              </Button>
            ) : (
              <Button size="sm" variant="outline" onClick={() => setPanel("releases")}>
                Needs a patch: review release
              </Button>
            )}
          </div>
        </>
      )}
    </li>
  );
}

function Exercise({ alerts }: { alerts: SecurityAlert[] }) {
  const { selectedId } = useVoc();
  const busy = alerts.some((a) => a.vehicleId === selectedId && a.status !== "closed");
  return (
    <Section title="Attack exercise" aside={selectedId ?? undefined}>
      <p className="text-xs text-muted-foreground">
        {!selectedId
          ? "Select a simulated vehicle to attack."
          : busy
            ? "This vehicle is already under attack."
            : "Detection reads only the CAN frames. It is not told that an exercise is running."}
      </p>
      <ul className="space-y-2">
        {(Object.keys(ATTACKS) as AttackKind[]).map((kind) => (
          <li key={kind} className="flex items-center justify-between gap-3 text-xs">
            <span>
              <span className="font-medium">{ATTACKS[kind].label}</span>
              <span className="block text-muted-foreground">{ATTACKS[kind].summary}</span>
            </span>
            <Button
              size="sm"
              variant="outline"
              disabled={!selectedId || busy}
              aria-label={`Run ${ATTACKS[kind].label.toLowerCase()} exercise`}
              onClick={() =>
                selectedId && simulation.send({ type: "attack", vehicleId: selectedId, kind })
              }
            >
              Run
            </Button>
          </li>
        ))}
      </ul>
    </Section>
  );
}
