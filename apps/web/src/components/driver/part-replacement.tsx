"use client";

import { Button } from "@vehicle-monitoring/ui/components/button";
import type { DtcCode } from "@vehicle-monitoring/voc-core";

import {
  currentRequest,
  formatTime,
  formatWhen,
  PartTimeline,
  type PartRequest,
  usePartActions,
  usePartRequests,
} from "@/components/voc/part-requests";
import { ServiceBooking } from "@/components/voc/service-booking";
import { useVoc } from "@/components/voc/voc-provider";

/**
 * The driver's side of a parts replacement: approve it, then follow the part to a garage and book
 * the visit. Without a saved request (offline, or a fault from before) it falls back to booking.
 */
export function PartReplacement({ vehicleId, dtc }: { vehicleId: string; dtc: DtcCode }) {
  const requests = usePartRequests(vehicleId);
  const request = currentRequest(requests.data, vehicleId, dtc);

  if (requests.isPending)
    return <p className="text-sm text-muted-foreground">Checking for a replacement part…</p>;
  if (!request)
    return <ServiceBooking vehicleId={vehicleId} dtc={dtc} confirmLabel="Reserve part and book" roomy />;
  return <RequestCard request={request} dtc={dtc} />;
}

function RequestCard({ request, dtc }: { request: PartRequest; dtc: DtcCode }) {
  const { canWrite } = useVoc();
  const actions = usePartActions();
  const part = request.partName.toLowerCase();
  const fromFactory = request.source === "manufacturing";

  if (request.state === "awaiting_approval")
    return (
      <div className="space-y-3 rounded-2xl bg-muted px-4 py-3.5 text-sm">
        <div>
          <p className="font-semibold">Replace the {part}?</p>
          <p className="mt-1 text-muted-foreground">
            We look for one at a garage near you first, then in our warehouse. If neither has one,
            we order it from the factory.
          </p>
          <p className="mt-1 font-mono text-xs text-muted-foreground">{request.sku}</p>
        </div>
        {canWrite ? (
          <div className="grid grid-cols-[1fr_auto] gap-2">
            <Button
              className="h-12 rounded-xl text-sm font-semibold"
              disabled={actions.busy}
              onClick={() => actions.approve(request)}
            >
              {actions.busy ? "Finding your part…" : "Approve replacement"}
            </Button>
            <Button
              variant="outline"
              className="h-12 rounded-xl"
              disabled={actions.busy}
              onClick={() => actions.decline(request)}
            >
              Not now
            </Button>
          </div>
        ) : (
          <p className="text-muted-foreground">Waiting for the driver to answer.</p>
        )}
        <p className="text-xs text-muted-foreground">Answer by {formatWhen(request.expiresAt)}.</p>
      </div>
    );

  if (request.state === "declined" || request.state === "expired")
    return (
      <div className="space-y-3 rounded-2xl bg-muted px-4 py-3.5 text-sm">
        <p>
          {request.state === "declined"
            ? `You chose not to replace the ${part} for now.`
            : "We did not hear back in time, so nothing was ordered."}
        </p>
        {canWrite && (
          <Button
            variant="outline"
            className="h-11 w-full rounded-xl"
            disabled={actions.busy}
            onClick={() => actions.reopen(request)}
          >
            Replace it after all
          </Button>
        )}
      </div>
    );

  return (
    <div className="space-y-3">
      {request.state === "reserved" ? (
        <>
          <div className="rounded-2xl bg-muted px-4 py-3 text-sm">
            <p className="font-semibold">Your part is waiting at {request.garageName}</p>
            <p className="text-muted-foreground">Pick a time to drop the car off.</p>
          </div>
          <ServiceBooking
            vehicleId={request.vehicleId}
            dtc={dtc}
            heldAt={request.garageId ?? undefined}
            confirmLabel="Book drop-off"
            roomy
          />
        </>
      ) : request.state === "in_transit" ? (
        <div className="rounded-2xl bg-muted px-4 py-3 text-sm">
          <p className="font-semibold">On its way to {request.garageName}</p>
          <p className="text-muted-foreground">
            {fromFactory ? "From the factory" : "From our warehouse"}
            {request.readyAt && `, there by ${formatTime(request.readyAt)}`}. You can book a time
            once it arrives.
          </p>
        </div>
      ) : request.state === "on_order" ? (
        <div className="rounded-2xl bg-muted px-4 py-3 text-sm">
          <p className="font-semibold">Ordered from the factory</p>
          <p className="text-muted-foreground">
            No garage or warehouse has one, so we raised ticket {request.ticket?.reference}.
            {request.ticket && ` Expected by ${formatWhen(request.ticket.dueAt)}.`} We will let you
            know when it ships to {request.garageName}.
          </p>
        </div>
      ) : (
        <div className="rounded-2xl bg-muted px-4 py-3 text-sm">
          <p className="font-semibold">Garage visit booked at {request.garageName}</p>
        </div>
      )}
      <details className="px-1">
        <summary className="cursor-pointer text-xs text-muted-foreground">What happened so far</summary>
        <PartTimeline steps={request.steps} className="mt-2" />
      </details>
    </div>
  );
}
