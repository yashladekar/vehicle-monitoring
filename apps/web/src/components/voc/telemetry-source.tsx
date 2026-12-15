"use client";

import { Button } from "@vehicle-monitoring/ui/components/button";
import { useState } from "react";
import { toast } from "sonner";

import type { TelemetryMode, VehicleState } from "@/simulation/protocol";
import { simulation } from "@/simulation/store";
import { serverUrl } from "@/lib/server-url";

import { useVoc } from "./voc-provider";

const MODES: { id: TelemetryMode; label: string; note: string }[] = [
  {
    id: "trace",
    label: "Trace",
    note: "Sensor noise, gear shifts and pedal work replayed from modelled drives.",
  },
  { id: "synthetic", label: "Synthetic", note: "Smooth values straight from the physics." },
];

/** Chooses where the charts' detail comes from, and lets a real car take over. */
export function TelemetrySource({ vehicle, mode }: { vehicle: VehicleState; mode: TelemetryMode }) {
  const [open, setOpen] = useState(false);
  const { liveLink } = useVoc();
  return (
    <div className="mb-3 space-y-2 border-b pb-3 text-xs">
      <div className="flex items-center justify-between gap-3">
        <div role="group" aria-label="Telemetry source" className="flex border">
          {MODES.map((m) => (
            <button
              key={m.id}
              type="button"
              aria-pressed={mode === m.id}
              onClick={() => simulation.send({ type: "telemetry_mode", mode: m.id })}
              className="px-2.5 py-1 text-muted-foreground hover:text-foreground aria-pressed:bg-secondary aria-pressed:text-foreground"
            >
              {m.label}
            </button>
          ))}
        </div>
        {!vehicle.charging && (
          <Button variant="outline" size="sm" aria-expanded={open} onClick={() => setOpen(!open)}>
            {vehicle.live ? "Real car connected" : liveLink === "off" ? "Connect a real car" : "Real car setup"}
          </Button>
        )}
      </div>
      <p className="text-muted-foreground">
        {vehicle.live
          ? "Readings come from a real car. Anything it does not send is simulated."
          : MODES.find((m) => m.id === mode)!.note}
      </p>
      {open && !vehicle.charging && <LiveSetup vehicle={vehicle} />}
    </div>
  );
}

function LiveSetup({ vehicle }: { vehicle: VehicleState }) {
  const { demoSessionId, workspace, liveLink, setLiveLink } = useVoc();
  const listening = liveLink !== "off";
  const reading = { vehicleId: vehicle.id, obd: { "0D": 42, "0C": 1850, "11": 17 } };
  const request = workspace
    ? {
        url: `${serverUrl()}/v1/telemetry`,
        headers: "Authorization: Bearer <your API key>\n",
        body: reading,
        hint: "Put in a key with the telemetry permission. Owners create keys in the workspace settings.",
      }
    : {
        url: `${serverUrl()}/telemetry/ingest`,
        headers: "",
        body: { demoSessionId, ...reading },
        hint: "Its session ID lets anyone send data to this page, so keep it private.",
      };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(
        `POST ${request.url}\n${request.headers}Content-Type: application/json\n\n${JSON.stringify(request.body, null, 2)}\n`,
      );
      toast.success("Example request copied", { description: request.hint });
    } catch {
      toast.error("The browser blocked copying");
    }
  };
  return (
    <div className="space-y-2 bg-background p-2.5">
      <p aria-live="polite">
        {vehicle.live
          ? "Receiving. The car's speed moves it along the map's roads, not its real position."
          : liveLink === "unreachable"
            ? "The backend is unreachable. Trying again every few seconds."
            : listening
              ? `Waiting for readings for ${vehicle.id}.`
              : "An OBD-II bridge in a real car can post its readings here at least every 5 seconds."}
      </p>
      <p className="font-mono text-[11px] break-all text-muted-foreground">POST {request.url}</p>
      <div className="flex gap-2">
        <Button size="sm" variant={listening ? "outline" : "default"} onClick={() => setLiveLink(!listening)}>
          {listening ? "Stop listening" : "Start listening"}
        </Button>
        <Button size="sm" variant="outline" onClick={() => void copy()}>
          Copy example request
        </Button>
      </div>
    </div>
  );
}
