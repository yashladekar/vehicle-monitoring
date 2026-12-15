"use client";

import { useQuery } from "@tanstack/react-query";
import { Button } from "@vehicle-monitoring/ui/components/button";
import { cn } from "@vehicle-monitoring/ui/lib/utils";
import {
  ALL_APPROVAL_ROLES,
  checkFlashPreconditions,
  describeFrame,
  DTC_CATALOG,
  type DtcCode,
  ECU_NAMES,
  formatBytes,
  formatCanId,
  getCanMessage,
  getHeroVehicle,
  type HeroVehicle,
  OTA_RELEASE_NOTE,
  OTA_TARGET_VERSION,
  PART_REQUEST_STATE_LABEL,
  shortCell,
  TWIN_PARTS,
  type TwinPart,
  VSS_UNITS,
  type VssPath,
} from "@vehicle-monitoring/voc-core";
import { Lock, LockOpen, X } from "lucide-react";
import dynamic from "next/dynamic";
import { useState } from "react";

import { PART_LABELS, partStatus } from "@/components/twin/parts";
import { formatCount, formatSlot, formatUsd } from "@/lib/format";
import type { RolloutState, VehicleDetail, VehicleState } from "@/simulation/protocol";
import { simulation, useSim, useVehicle } from "@/simulation/store";
import { useTRPC } from "@/utils/trpc";

import { BlackBoxTab } from "./black-box-tab";
import { DiagnosticTerminal } from "./diagnostic-terminal";
import { ForecastTab } from "./forecast-tab";
import { currentRequest, usePartRequests } from "./part-requests";
import { ServiceBooking } from "./service-booking";
import { TelemetrySource } from "./telemetry-source";
import { useVoc } from "./voc-provider";
import { WavePanel } from "./wave-panel";

const VehicleTwin = dynamic(() => import("@/components/twin/vehicle-twin"), {
  ssr: false,
  loading: () => <p className="grid h-full place-items-center text-sm text-muted-foreground">Loading 3D model…</p>,
});

const TABS = [
  { id: "signals", label: "Signals" },
  { id: "frames", label: "CAN frames" },
  { id: "uds", label: "Terminal" },
  { id: "forecast", label: "Forecast" },
  { id: "recorder", label: "Black box" },
  { id: "vss", label: "VSS" },
  { id: "history", label: "History" },
] as const;
type TabId = (typeof TABS)[number]["id"];

/** Read by the 3D model on every frame, so it must not cause React renders. */
const watchedDrive = () => simulation.getState().snapshot?.detail?.drive ?? null;

export function VehicleInspector({ vehicleId }: { vehicleId: string }) {
  const spec = getHeroVehicle(vehicleId);
  const vehicle = useVehicle(vehicleId);
  const detail = useSim((s) => (s.snapshot?.detail?.id === vehicleId ? s.snapshot.detail : null));
  const { select } = useVoc();
  const [part, setPart] = useState<TwinPart | null>(null);
  const [tab, setTab] = useState<TabId>("signals");
  if (!spec || !vehicle) return null;

  const status = partStatus(vehicle.dtcs, vehicle.batteryTempC);
  return (
    <aside
      aria-label={`Vehicle ${vehicleId}`}
      className="flex min-h-0 flex-col border-l bg-card max-lg:border-t max-lg:border-l-0"
    >
      <header className="flex items-start justify-between gap-3 px-4 pt-3.5 pb-3">
        <div className="min-w-0">
          <h2 className="text-lg leading-tight font-semibold">{vehicleId}</h2>
          <p className="truncate text-xs text-muted-foreground">
            {spec.model}, {spec.powertrain === "EV" ? "electric" : "combustion"}, firmware{" "}
            {vehicle.firmware}
          </p>
          <p className="mt-0.5 font-mono text-[11px] text-muted-foreground">VIN {spec.vin}</p>
        </div>
        <Button variant="ghost" size="icon-sm" aria-label="Close vehicle" onClick={() => select(null)}>
          <X />
        </Button>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="h-52 border-y bg-background">
          <VehicleTwin
            powertrain={spec.powertrain}
            status={status}
            selectedPart={part}
            onSelectPart={setPart}
            motion={watchedDrive}
          />
        </div>
        <PartPicker spec={spec} vehicle={vehicle} detail={detail} part={part} onPick={setPart} />
        <FactStrip vehicle={vehicle} detail={detail} />

        {vehicle.dtcs.length > 0 && (
          <ul className="space-y-2 border-b px-4 py-3">
            {vehicle.dtcs.map((code) => (
              <li key={code} className="text-sm">
                <span
                  className={cn(
                    "font-mono font-semibold",
                    DTC_CATALOG[code].severity === "critical" ? "text-critical" : "text-warning",
                  )}
                >
                  {code}
                </span>{" "}
                {DTC_CATALOG[code].title}
              </li>
            ))}
          </ul>
        )}

        <div role="tablist" aria-label="Diagnostics" className="flex gap-4 overflow-x-auto overflow-y-hidden border-b px-4">
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              id={`tab-${t.id}`}
              aria-selected={tab === t.id}
              aria-controls="inspector-panel"
              onClick={() => setTab(t.id)}
              className="-mb-px border-b-2 border-transparent py-2 text-xs whitespace-nowrap text-muted-foreground hover:text-foreground aria-selected:border-foreground aria-selected:text-foreground"
            >
              {t.label}
            </button>
          ))}
        </div>
        <div id="inspector-panel" role="tabpanel" aria-labelledby={`tab-${tab}`} className="px-4 py-3">
          {tab === "history" ? (
            <History vehicleId={vehicleId} />
          ) : tab === "recorder" ? (
            <BlackBoxTab vehicleId={vehicleId} />
          ) : tab === "forecast" ? (
            <ForecastTab spec={spec} vehicle={vehicle} />
          ) : !detail ? (
            <p className="text-sm text-muted-foreground">Opening the high-resolution stream…</p>
          ) : tab === "signals" ? (
            <>
              <TelemetrySource vehicle={vehicle} mode={detail.telemetryMode} />
              <WavePanel wave={detail.wave} />
            </>
          ) : tab === "frames" ? (
            <FrameTable detail={detail} />
          ) : tab === "uds" ? (
            <DiagnosticTerminal
              detail={detail}
              powertrain={spec.powertrain}
              online={vehicle.cloudLink}
            />
          ) : (
            <VssTable detail={detail} />
          )}
        </div>
      </div>

      <Remediation vehicle={vehicle} />
    </aside>
  );
}

function PartPicker({
  spec,
  vehicle,
  detail,
  part,
  onPick,
}: {
  spec: HeroVehicle;
  vehicle: VehicleState;
  detail: VehicleDetail | null;
  part: TwinPart | null;
  onPick: (part: TwinPart | null) => void;
}) {
  const status = partStatus(vehicle.dtcs, vehicle.batteryTempC);
  const parts = TWIN_PARTS.filter((p) => p !== "hv_battery" || spec.powertrain === "EV");
  return (
    <div className="border-b px-4 py-3">
      <div className="flex flex-wrap gap-1.5">
        {parts.map((p) => {
          const s = status[p] ?? "ok";
          return (
            <button
              key={p}
              type="button"
              aria-pressed={part === p}
              onClick={() => onPick(part === p ? null : p)}
              className={cn(
                "border px-2 py-1 text-xs hover:bg-secondary aria-pressed:bg-secondary",
                s === "critical" && "border-critical text-critical",
                s === "warning" && "border-warning text-warning",
              )}
            >
              {PART_LABELS[p]}
            </button>
          );
        })}
      </div>
      {part && detail && (
        <p className="mt-2.5 text-xs leading-relaxed text-muted-foreground" aria-live="polite">
          {describePart(part, vehicle, detail)}
        </p>
      )}
    </div>
  );
}

function describePart(part: TwinPart, v: VehicleState, d: VehicleDetail) {
  const coolant =
    d.vss["Vehicle.Powertrain.CombustionEngine.ECT"] ??
    d.vss["Vehicle.Powertrain.ElectricMotor.CoolantTemperature"];
  const motor = d.vss["Vehicle.Powertrain.ElectricMotor.Temperature"];
  const ecu = (id: string) => d.ecus.find((e) => e.id === id)?.state ?? "ok";
  switch (part) {
    case "gateway_ecu":
      return d.blockedFramesPerSec > 0
        ? `Blocking ${formatCount(d.blockedFramesPerSec)} injected frames a second. Nothing forged is crossing to other domains.`
        : `Routing ${formatCount(d.framesPerSec)} frames a second. No frames rejected.`;
    case "engine_ecm":
      return `${ECU_NAMES.ECM} is ${ecu("ECM")}. Coolant is at ${Math.round(coolant ?? 0)} °C.${
        motor === undefined ? "" : ` Inverter is at ${Math.round(motor)} °C.`
      }`;
    case "hv_battery":
      return `Battery is at ${Math.round(v.batteryTempC)} °C with ${Math.round(d.vss["Vehicle.Powertrain.Battery.StateOfCharge"] ?? 0)}% charge.${
        v.charging
          ? ` ISO 15118 session ${v.charging.kw < 0 ? `exporting ${Math.round(-v.charging.kw)} kW to the grid` : `drawing ${Math.round(v.charging.kw)} kW`}, limit ${Math.round(v.charging.limitKw)} kW.`
          : ""
      }`;
    case "cooling_valve":
      return `Valve wear is ${Math.round(d.wear.coolingValve * 100)}%. Coolant is at ${Math.round(coolant ?? 0)} °C.`;
    case "esc_brakes":
      return `${ECU_NAMES.ESC} is ${ecu("ESC")}. Pad wear is ${Math.round(d.wear.brakePads * 100)}%, ABS ${d.vss["Vehicle.ADAS.ABS.IsEnabled"] ? "ready" : "disabled"}.`;
    case "front_left_tyre":
      return `Pressure is ${Math.round(d.vss["Vehicle.Chassis.Axle.Row1.Wheel.Left.Tire.Pressure"] ?? 0)} kPa, normal is 230. Tyre wear is ${Math.round(d.wear.tyres * 100)}%.`;
    case "airbag_module":
      return v.crashed
        ? "The airbags have gone off and need replacing. The car called for help on its own."
        : `${ECU_NAMES.ACU} is ${ecu("ACU")}. It places an emergency call on its own after a collision.`;
    case "front_radar":
      return `Radar is clear. ${d.v2vPeers} ${d.v2vPeers === 1 ? "car is" : "cars are"} within the 800 m V2V range.`;
  }
}

function FactStrip({ vehicle, detail }: { vehicle: VehicleState; detail: VehicleDetail | null }) {
  const facts: [string, string, boolean?][] = [
    ["Speed", `${Math.round(vehicle.speedKph)} km/h`],
    ["Gear", vehicle.gear],
    ["Bus load", `${Math.round(vehicle.busLoadPct)}%`, vehicle.busLoadPct > 80],
    ["Frames/s", detail ? formatCount(detail.framesPerSec) : "–"],
    ["V2V peers", detail ? String(detail.v2vPeers) : "–"],
    vehicle.cloudLink
      ? ["Cloud", "Online"]
      : ["Buffered", formatCount(vehicle.bufferedRecords), true],
  ];
  return (
    <dl className="grid grid-cols-[1.35fr_0.7fr_1.1fr_1.1fr_1.2fr_1fr] gap-x-2 border-b px-4 py-2.5">
      {facts.map(([label, value, alert]) => (
        <div key={label}>
          <dt className="text-[11px] text-muted-foreground">{label}</dt>
          <dd className={cn("text-sm font-semibold whitespace-nowrap tabular-nums", alert && "text-critical")}>
            {value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function FrameTable({ detail }: { detail: VehicleDetail }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-[11px]">
        <thead className="text-muted-foreground">
          <tr>
            <th className="pr-3 pb-1.5 font-medium">ID</th>
            <th className="pr-3 pb-1.5 font-medium">Data</th>
            <th className="pb-1.5 font-medium">Decoded</th>
          </tr>
        </thead>
        <tbody>
          {detail.frames.map((f, i) => (
            <tr key={i} className={cn("align-top", f.spoofed && "text-critical")}>
              <td className="py-0.5 pr-3 font-mono whitespace-nowrap">{formatCanId(f.id)}</td>
              <td className="py-0.5 pr-3 font-mono whitespace-nowrap">{formatBytes(f.data)}</td>
              <td className="py-0.5">
                {f.spoofed ? "" : `${getCanMessage(f.id)?.name}: `}
                {describeFrame(f)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function VssTable({ detail }: { detail: VehicleDetail }) {
  return (
    <dl className="space-y-1 text-[11px]">
      {Object.entries(detail.vss).map(([path, value]) => (
        <div key={path} className="flex justify-between gap-3">
          <dt className="min-w-0 font-mono break-all text-muted-foreground">{path}</dt>
          <dd className="shrink-0 font-semibold tabular-nums">
            {typeof value === "number"
              ? `${value.toFixed(1)} ${VSS_UNITS[path as VssPath]}`
              : String(value)}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function History({ vehicleId }: { vehicleId: string }) {
  const trpc = useTRPC();
  const { demoSessionId } = useVoc();
  const { data, isPending, isError, refetch } = useQuery({
    ...trpc.vehicle.inspect.queryOptions({ demoSessionId, vehicleId }),
    meta: { silent: true },
    retry: 1,
  });
  if (isPending) return <p className="text-sm text-muted-foreground">Loading saved records…</p>;
  if (isError)
    return (
      <div className="flex items-center justify-between gap-3 text-sm text-muted-foreground">
        Saved records are unavailable.
        <Button variant="outline" size="sm" onClick={() => refetch()}>
          Try again
        </Button>
      </div>
    );
  const rows = [
    ...data.incidents.map((i) => ({
      id: i.id,
      at: new Date(i.createdAt),
      text: `${i.dtc} ${i.status}`,
      note: `Seen at ${Math.round(i.speedKph)} km/h, bus load ${Math.round(i.busLoadPct)}%`,
    })),
    ...data.rollouts.map((r) => ({
      id: r.id,
      at: new Date(r.createdAt),
      text: `Update to ${r.toVersion} ${r.stage.replace("_", " ")}`,
      note: r.nrc ? `NRC ${r.nrc}: ${r.reason}` : `${formatCount(r.zoneFleet)} vehicles in zone`,
    })),
    ...data.orders.map((o) => ({
      id: o.id,
      at: new Date(o.createdAt),
      text: `${o.partName} ${o.status}`,
      note: `${o.sku}, ${formatUsd(o.quoteUsd)}, ${formatSlot(new Date(o.slot))}`,
    })),
  ].sort((a, b) => b.at.getTime() - a.at.getTime());
  if (rows.length === 0)
    return <p className="text-sm text-muted-foreground">Nothing has been saved for this vehicle.</p>;
  return (
    <ol className="space-y-2.5 text-xs">
      {rows.map((r) => (
        <li key={r.id} className="flex justify-between gap-3">
          <span>
            <span className="font-medium">{r.text}</span>
            <span className="block text-muted-foreground">{r.note}</span>
          </span>
          <time className="shrink-0 text-muted-foreground tabular-nums" dateTime={r.at.toISOString()}>
            {r.at.toLocaleTimeString("en-GB")}
          </time>
        </li>
      ))}
    </ol>
  );
}

function Remediation({ vehicle }: { vehicle: VehicleState }) {
  const { deployCanary, deploying, bookings, completeService, released, approvals, setPanel } =
    useVoc();
  const rollout = useSim((s) => s.snapshot?.rollout ?? null);
  const [bookingOpen, setBookingOpen] = useState(false);

  const check = checkFlashPreconditions({
    gear: vehicle.gear,
    speedKph: vehicle.speedKph,
    powertrain: getHeroVehicle(vehicle.id)!.powertrain,
    socPct: vehicle.socPct,
  });
  const rolloutBusy =
    rollout !== null && ["canary", "verifying", "promoted"].includes(rollout.stage);
  const current = vehicle.firmware === OTA_TARGET_VERSION;
  const serviceDtc = vehicle.dtcs.find((d) => DTC_CATALOG[d].remedy === "service");
  const booking = bookings.find((b) => b.vehicleId === vehicle.id);
  const stopping = vehicle.parkRequested && vehicle.gear !== "P";

  return (
    <footer className="max-h-[55%] shrink-0 space-y-3 overflow-y-auto border-t px-4 py-3">
      {rollout?.vehicleId === vehicle.id && <RolloutProgress rollout={rollout} />}

      <div className="flex items-center justify-between gap-3">
        <p className="flex items-center gap-2 text-xs">
          {check.safe ? (
            <LockOpen aria-hidden className="size-4 shrink-0 text-signal" />
          ) : (
            <Lock aria-hidden className="size-4 shrink-0 text-warning" />
          )}
          <span>
            <span className="font-medium">
              {check.safe ? "Safe to flash: in Park (P)" : "Flashing locked"}
            </span>
            {!check.safe && (
              <span className="block text-muted-foreground">
                {stopping ? "Pulling over…" : `NRC 0x22 while ${check.reason}`}
              </span>
            )}
          </span>
        </p>
        {!vehicle.charging && (
          <Button
            variant="outline"
            size="sm"
            disabled={stopping || vehicle.crashed || (vehicle.live && !vehicle.parkRequested)}
            title={
              vehicle.crashed
                ? "It cannot drive until the airbags are replaced"
                : vehicle.live
                  ? "A real car cannot be stopped from here"
                  : undefined
            }
            onClick={() =>
              simulation.send({
                type: vehicle.parkRequested ? "resume" : "safe_stop",
                vehicleId: vehicle.id,
              })
            }
          >
            {vehicle.parkRequested ? "Release to Drive" : "Bring to Park"}
          </Button>
        )}
      </div>

      {!released && !current && (
        <p className="flex items-center justify-between gap-3 text-xs">
          <span className="text-muted-foreground">
            Release {OTA_TARGET_VERSION} has {approvals.length} of {ALL_APPROVAL_ROLES.length}{" "}
            sign-offs.
          </span>
          <Button variant="outline" size="sm" onClick={() => setPanel("releases")}>
            Review release
          </Button>
        </p>
      )}

      <div className="grid grid-cols-2 gap-2">
        <Button
          disabled={deploying || rolloutBusy || current || !vehicle.cloudLink}
          onClick={() => void deployCanary(vehicle.id)}
          title={OTA_RELEASE_NOTE}
        >
          {current ? `On ${OTA_TARGET_VERSION}` : "Deploy canary OTA"}
        </Button>
        <Button
          variant="secondary"
          disabled={!serviceDtc || booking !== undefined}
          aria-expanded={bookingOpen}
          onClick={() => setBookingOpen((o) => !o)}
        >
          Dispatch garage order
        </Button>
      </div>

      {booking ? (
        <div className="flex items-center justify-between gap-3 text-xs">
          <p>
            <span className="font-medium">{booking.garageName}</span>
            <span className="block text-muted-foreground">
              {formatSlot(booking.slot)}, {booking.sku}
            </span>
          </p>
          <Button variant="outline" size="sm" onClick={() => void completeService(booking)}>
            Complete visit
          </Button>
        </div>
      ) : (
        bookingOpen &&
        serviceDtc && (
          <InspectorBooking
            key={serviceDtc}
            vehicleId={vehicle.id}
            dtc={serviceDtc}
            onBooked={() => setBookingOpen(false)}
          />
        )
      )}
    </footer>
  );
}

const STAGE_LABEL: Record<RolloutState["stage"], string> = {
  canary: "Canary group, 5% of zone",
  verifying: "Checking canary health",
  promoted: "Promoting to 100% of zone",
  complete: "Zone fully patched",
  rolled_back: "Rolled back",
};

export function RolloutProgress({ rollout }: { rollout: RolloutState }) {
  const percent = (rollout.updated / rollout.zoneFleet) * 100;
  return (
    <div className="text-xs">
      <div className="flex justify-between gap-3">
        <span className="font-medium">{STAGE_LABEL[rollout.stage]}</span>
        <span className="text-muted-foreground tabular-nums">
          {formatCount(rollout.updated)} of {formatCount(rollout.zoneFleet)}
        </span>
      </div>
      <div
        role="progressbar"
        aria-label={`Rollout in zone ${shortCell(rollout.district)}`}
        aria-valuenow={Math.round(percent)}
        aria-valuemin={0}
        aria-valuemax={100}
        className="relative mt-1.5 h-1.5 bg-muted"
      >
        <div
          className={cn("h-full", rollout.stage === "rolled_back" ? "bg-critical" : "bg-signal")}
          style={{ width: `${percent}%` }}
        />
        {/* The 5% gate. */}
        <span className="absolute inset-y-[-2px] left-[5%] w-px bg-foreground" aria-hidden />
      </div>
    </div>
  );
}

/** An operator's booking. A part the workflow already sent somewhere decides the garage. */
function InspectorBooking({
  vehicleId,
  dtc,
  onBooked,
}: {
  vehicleId: string;
  dtc: DtcCode;
  onBooked: () => void;
}) {
  const request = currentRequest(usePartRequests(vehicleId).data, vehicleId, dtc);
  if (request?.state === "on_order" || request?.state === "in_transit")
    return (
      <p className="text-xs text-muted-foreground">
        {PART_REQUEST_STATE_LABEL[request.state]}
        {request.garageName && `, for ${request.garageName}`}. Book once it arrives.
      </p>
    );
  return (
    <ServiceBooking
      vehicleId={vehicleId}
      dtc={dtc}
      heldAt={request?.state === "reserved" ? (request.garageId ?? undefined) : undefined}
      confirmLabel="Reserve part and dispatch"
      onBooked={onBooked}
    />
  );
}
