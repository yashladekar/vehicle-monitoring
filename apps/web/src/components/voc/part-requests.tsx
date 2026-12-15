"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "@vehicle-monitoring/api/routers/index";
import { cn } from "@vehicle-monitoring/ui/lib/utils";
import { toast } from "sonner";

import { simulation } from "@/simulation/store";
import { useTRPC } from "@/utils/trpc";

import { useVoc } from "./voc-provider";

export type PartRequest = inferRouterOutputs<AppRouter>["parts"]["list"][number];

/** Moves that need time are applied when the list is read, so polling also moves parts along. */
const POLL_MS = 5000;

export function usePartRequests(vehicleId?: string) {
  const trpc = useTRPC();
  const { demoSessionId } = useVoc();
  return useQuery({
    ...trpc.parts.list.queryOptions({ demoSessionId, vehicleId }),
    meta: { silent: true },
    retry: 1,
    refetchInterval: POLL_MS,
  });
}

/** The newest request for a fault that is still worth showing: open, or waiting to be asked again. */
export const currentRequest = (requests: PartRequest[] | undefined, vehicleId: string, dtc: string) =>
  requests?.find(
    (r) =>
      r.vehicleId === vehicleId &&
      r.dtc === dtc &&
      r.state !== "completed" &&
      r.state !== "cancelled",
  );

export function usePartActions() {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const { demoSessionId } = useVoc();
  const options = {
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: trpc.parts.list.queryKey() }),
        queryClient.invalidateQueries({ queryKey: trpc.service.findGarages.queryKey() }),
      ]),
    onError: (error: { message: string }) =>
      toast.error("That did not go through", { description: error.message }),
  };
  const approve = useMutation(trpc.parts.approve.mutationOptions(options));
  const decline = useMutation(trpc.parts.decline.mutationOptions(options));
  const reopen = useMutation(trpc.parts.reopen.mutationOptions(options));
  const fulfil = useMutation(trpc.parts.fulfilTicket.mutationOptions(options));
  return {
    busy: approve.isPending || decline.isPending || reopen.isPending || fulfil.isPending,
    approve: (request: PartRequest) => {
      // Garages are judged from where the car is now.
      const car = simulation.getState().snapshot?.vehicles.find((v) => v.id === request.vehicleId);
      approve.mutate({
        demoSessionId,
        requestId: request.id,
        position: { x: Math.round(car?.x ?? 0), y: Math.round(car?.y ?? 0) },
      });
    },
    decline: (request: PartRequest) => decline.mutate({ demoSessionId, requestId: request.id }),
    reopen: (request: PartRequest) => reopen.mutate({ demoSessionId, requestId: request.id }),
    fulfil: (ticketId: string) => fulfil.mutate({ demoSessionId, ticketId }),
  };
}

export const formatWhen = (value: Date | string) =>
  new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(value));

export const formatTime = (value: Date | string) =>
  new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" }).format(new Date(value));

/** What happened so far, oldest first. */
export function PartTimeline({ steps, className }: { steps: PartRequest["steps"]; className?: string }) {
  return (
    <ol className={cn("space-y-1.5 text-xs", className)}>
      {steps.map((step, i) => (
        <li key={`${step.kind}-${i}`} className="grid grid-cols-[3rem_minmax(0,1fr)] gap-2">
          <time dateTime={new Date(step.createdAt).toISOString()} className="text-muted-foreground tabular-nums">
            {formatTime(step.createdAt)}
          </time>
          <span className={cn(i === steps.length - 1 ? "text-foreground" : "text-muted-foreground")}>
            {step.note}
          </span>
        </li>
      ))}
    </ol>
  );
}
