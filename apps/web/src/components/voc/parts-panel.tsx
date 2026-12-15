"use client";

import { Button } from "@vehicle-monitoring/ui/components/button";
import { cn } from "@vehicle-monitoring/ui/lib/utils";
import { PART_REQUEST_STATE_LABEL, type PartRequestState, WAREHOUSE } from "@vehicle-monitoring/voc-core";

import { Section } from "./operations-panel";
import {
  formatTime,
  formatWhen,
  PartTimeline,
  type PartRequest,
  usePartActions,
  usePartRequests,
} from "./part-requests";
import { useVoc } from "./voc-provider";

const GROUPS: { title: string; states: PartRequestState[]; empty: string }[] = [
  { title: "Waiting for drivers", states: ["awaiting_approval"], empty: "No driver has a question open." },
  { title: "Ordered from manufacturing", states: ["on_order"], empty: "Nothing on order." },
  { title: "On the way to garages", states: ["in_transit"], empty: "Nothing in transit." },
  { title: "At garages", states: ["reserved", "booked"], empty: "No part is waiting at a garage." },
];
const CLOSED: PartRequestState[] = ["completed", "cancelled", "declined", "expired"];
const SOURCE = { garage: "garage stock", warehouse: WAREHOUSE.name, manufacturing: "manufacturing" };

/**
 * Every replacement part the fleet's drivers were asked about, grouped by what it is waiting for.
 * Operators can stand in for manufacturing and mark an ordered part as delivered.
 */
export function PartsPanel() {
  const requests = usePartRequests();
  const list = requests.data ?? [];
  if (requests.isPending)
    return <p className="px-4 py-3.5 text-xs text-muted-foreground">Loading parts…</p>;
  if (requests.isError)
    return <p className="px-4 py-3.5 text-xs text-muted-foreground">Parts are unavailable right now.</p>;

  const sourced = list.filter((r) => r.source);
  return (
    <>
      <Section title="How parts were found" aside={`${sourced.length} approved`}>
        <dl className="grid grid-cols-3 gap-2 text-xs">
          {(["garage", "warehouse", "manufacturing"] as const).map((source) => (
            <div key={source} className="rounded-md border px-2 py-1.5">
              <dt className="text-muted-foreground capitalize">{source}</dt>
              <dd className="text-base font-semibold tabular-nums">
                {sourced.filter((r) => r.source === source).length}
              </dd>
            </div>
          ))}
        </dl>
        <p className="text-xs text-muted-foreground">
          After the driver approves, the part comes from the first that has it: a garage within 10
          km, the warehouse, then a ticket with manufacturing.
        </p>
      </Section>
      {GROUPS.map((group) => {
        const rows = list.filter((r) => group.states.includes(r.state));
        return (
          <Section key={group.title} title={group.title} aside={rows.length}>
            {rows.length === 0 ? (
              <p className="text-xs text-muted-foreground">{group.empty}</p>
            ) : (
              <ul className="space-y-2">
                {rows.map((r) => (
                  <Row key={r.id} request={r} />
                ))}
              </ul>
            )}
          </Section>
        );
      })}
      <Section title="Closed" aside="newest first">
        <ul className="space-y-2">
          {list
            .filter((r) => CLOSED.includes(r.state))
            .slice(0, 8)
            .map((r) => (
              <Row key={r.id} request={r} />
            ))}
        </ul>
      </Section>
    </>
  );
}

function Row({ request }: { request: PartRequest }) {
  const { select, selectedId, canWrite } = useVoc();
  const actions = usePartActions();
  const ticket = request.ticket;
  return (
    <li
      className={cn(
        "rounded-md border px-2.5 py-2 text-xs",
        selectedId === request.vehicleId && "border-foreground",
      )}
    >
      <button
        type="button"
        onClick={() => select(request.vehicleId)}
        className="flex w-full items-baseline justify-between gap-2 text-left"
      >
        <span className="min-w-0">
          <span className="font-semibold">{request.vehicleId}</span>{" "}
          <span className="text-muted-foreground">{request.dtc}</span>
          <span className="block truncate">{request.partName}</span>
        </span>
        <span className="shrink-0 text-muted-foreground">{PART_REQUEST_STATE_LABEL[request.state]}</span>
      </button>
      <p className="mt-1 text-muted-foreground">
        {request.source && `From ${SOURCE[request.source]}`}
        {request.garageName && `${request.source ? ", for" : "For"} ${request.garageName}`}
        {request.state === "in_transit" && request.readyAt && `, arrives ${formatTime(request.readyAt)}`}
        {request.state === "awaiting_approval" && `Answer due ${formatWhen(request.expiresAt)}`}
      </p>
      {ticket && ticket.status === "open" && (
        <div className="mt-2 flex items-center justify-between gap-2">
          <span>
            <span className="font-mono">{ticket.reference}</span>{" "}
            <span className="text-muted-foreground">due {formatWhen(ticket.dueAt)}</span>
          </span>
          {canWrite && (
            <Button
              size="sm"
              variant="outline"
              disabled={actions.busy}
              onClick={() => actions.fulfil(ticket.id)}
            >
              Mark delivered
            </Button>
          )}
        </div>
      )}
      <details className="mt-1.5">
        <summary className="cursor-pointer text-muted-foreground">History</summary>
        <PartTimeline steps={request.steps} className="mt-1.5" />
      </details>
    </li>
  );
}
