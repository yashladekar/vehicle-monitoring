"use client";

import { useQuery } from "@tanstack/react-query";
import { Button } from "@vehicle-monitoring/ui/components/button";
import { cn } from "@vehicle-monitoring/ui/lib/utils";
import { type DtcCode, resolvePart } from "@vehicle-monitoring/voc-core";
import { useState } from "react";

import { formatSlot, formatUsd } from "@/lib/format";
import { simulation } from "@/simulation/store";
import { useTRPC } from "@/utils/trpc";

import { useVoc } from "./voc-provider";

type Props = {
  vehicleId: string;
  dtc: DtcCode;
  confirmLabel: string;
  /** Touch-sized controls for the companion app. */
  roomy?: boolean;
  /** The garage already holding this car's part. It is the only choice, and needs no stock. */
  heldAt?: string;
  onBooked?: () => void;
};

/** VIN-exact part, certified garages with stock, and a time. Nearest in stock is preselected. */
export function ServiceBooking({ vehicleId, dtc, confirmLabel, roomy, heldAt, onBooked }: Props) {
  const trpc = useTRPC();
  const { demoSessionId, bookService } = useVoc();
  // Fixed when the panel opens, so the list does not reorder as the car drives.
  const [position] = useState(() => {
    const v = simulation.getState().snapshot?.vehicles.find((x) => x.id === vehicleId);
    return { x: Math.round(v?.x ?? 0), y: Math.round(v?.y ?? 0) };
  });
  const [garageId, setGarageId] = useState<string | null>(null);
  const [slot, setSlot] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const query = useQuery({
    ...trpc.service.findGarages.queryOptions({ demoSessionId, vehicleId, dtc, position }),
    meta: { silent: true },
    retry: 1,
  });
  const part = resolvePart(vehicleId, dtc);
  const garages = (query.data?.garages ?? []).filter((g) => !heldAt || g.id === heldAt);
  const hasPart = (g: { id: string; stock: number }) => g.id === heldAt || g.stock > 0;
  const garage = garages.find((g) => g.id === garageId) ?? garages.find(hasPart);
  const time = slot && garage?.slots.includes(slot) ? slot : garage?.slots[0];

  const book = async () => {
    if (!garage || !time) return;
    setBusy(true);
    setError(null);
    try {
      await bookService({ vehicleId, dtc, garageId: garage.id, slot: time });
      onBooked?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : "The booking did not go through. Try again.");
      void query.refetch();
    } finally {
      setBusy(false);
    }
  };

  const radius = roomy ? "rounded-xl" : "";
  return (
    <div className="space-y-3 text-sm">
      {part && !heldAt && (
        <div className="flex items-baseline justify-between gap-3">
          <span className="font-medium">{part.name}</span>
          <span className="font-mono text-xs text-muted-foreground">{part.sku}</span>
        </div>
      )}

      {query.isPending && <p className="text-muted-foreground">Checking garage stock…</p>}
      {query.isError && (
        <div className="flex items-center justify-between gap-3">
          <p className="text-muted-foreground">Garage stock is unavailable right now.</p>
          <Button variant="outline" size="sm" className={radius} onClick={() => query.refetch()}>
            Try again
          </Button>
        </div>
      )}

      {garage && (
        <>
          <div role="radiogroup" aria-label="Garage" className="space-y-1.5">
            {garages.map((g) => {
              const available = hasPart(g);
              const checked = g.id === garage.id;
              return (
                <button
                  key={g.id}
                  type="button"
                  role="radio"
                  aria-checked={checked}
                  disabled={!available}
                  onClick={() => setGarageId(g.id)}
                  className={cn(
                    "flex w-full items-center justify-between gap-3 border bg-background px-3 py-2 text-left disabled:opacity-55",
                    checked ? "border-foreground" : "enabled:hover:border-input",
                    radius,
                  )}
                >
                  <span className="min-w-0">
                    <span className="block truncate font-medium">{g.name}</span>
                    <span className="block text-xs text-muted-foreground">
                      {g.distanceKm.toFixed(1)} km, rated {g.rating},{" "}
                      {g.id === heldAt
                        ? "holding your part"
                        : available
                          ? `${g.stock} in stock`
                          : "out of stock"}
                    </span>
                  </span>
                  <span className="font-semibold tabular-nums">{formatUsd(g.quoteUsd)}</span>
                </button>
              );
            })}
          </div>

          <label className="block">
            <span className="mb-1 block text-xs text-muted-foreground">Drop-off time</span>
            <select
              value={time}
              onChange={(e) => setSlot(e.target.value)}
              className={cn(
                "w-full border bg-background px-2.5 outline-none focus-visible:border-ring",
                roomy ? "h-11" : "h-8",
                radius,
              )}
            >
              {garage.slots.map((s) => (
                <option key={s} value={s}>
                  {formatSlot(new Date(s))}
                </option>
              ))}
            </select>
          </label>

          {error && (
            <p role="alert" className="text-critical">
              {error}
            </p>
          )}
          <Button
            onClick={book}
            disabled={busy || !time}
            className={cn("w-full", roomy && "h-12 rounded-xl text-sm font-semibold")}
          >
            {busy ? "Booking…" : confirmLabel}
          </Button>
        </>
      )}
    </div>
  );
}
