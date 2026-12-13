"use client";

import { Button } from "@vehicle-monitoring/ui/components/button";
import { cn } from "@vehicle-monitoring/ui/lib/utils";
import {
  DTC_CATALOG,
  DTC_CODES,
  type DtcCode,
  getHeroVehicle,
} from "@vehicle-monitoring/voc-core";
import {
  CloudRain,
  OctagonX,
  RotateCcw,
  ShieldAlert,
  Siren,
  Thermometer,
  TrafficCone,
  WifiOff,
} from "lucide-react";

import { SCENARIO_STEPS, type ScenarioId } from "@/simulation/protocol";
import { simulation, useSim, useVehicle } from "@/simulation/store";

import { useVoc } from "./voc-provider";

const SCENARIOS: { id: ScenarioId; label: string; icon: typeof ShieldAlert }[] = [
  { id: "can_spoof", label: "CAN spoof attack", icon: ShieldAlert },
  { id: "cooling_drift", label: "Cooling valve drift", icon: Thermometer },
  { id: "tunnel", label: "Tunnel dead zone", icon: WifiOff },
  { id: "collision", label: "Junction collision", icon: Siren },
  { id: "road_hazard", label: "Waterlogged road", icon: CloudRain },
  { id: "breakdown", label: "Flyover breakdown", icon: TrafficCone },
  { id: "red_light", label: "Red light violation", icon: OctagonX },
];

export function DemoDirector() {
  const { runScenario, resetDemo, selectedId } = useVoc();
  const scenario = useSim((s) => s.snapshot?.scenario ?? null);
  const speed = useSim((s) => s.speed);

  return (
    <section
      aria-label="Demo Director"
      className="flex items-center gap-x-5 gap-y-2 border-t bg-popover px-4 py-2.5 max-lg:flex-col max-lg:items-stretch lg:flex-wrap"
    >
      <div className="flex gap-1.5 max-lg:-mx-4 max-lg:overflow-x-auto max-lg:px-4 max-lg:[scrollbar-width:none]">
        {SCENARIOS.map(({ id, label, icon: Icon }) => (
          <Button
            key={id}
            variant={scenario?.id === id ? "default" : "outline"}
            size="lg"
            className="shrink-0"
            onClick={() => runScenario(id)}
          >
            <Icon aria-hidden />
            {label}
          </Button>
        ))}
        <Button
          variant="ghost"
          size="lg"
          className="shrink-0 lg:hidden"
          onClick={() => void resetDemo()}
        >
          <RotateCcw aria-hidden /> Reset
        </Button>
      </div>

      <ScenarioProgress />

      <div className="ml-auto flex items-center gap-2 max-lg:hidden">
        <FaultPicker vehicleId={selectedId} />
        <div role="group" aria-label="Simulation speed" className="flex border">
          {[0, 1, 2, 4].map((f) => (
            <button
              key={f}
              type="button"
              aria-pressed={speed === f}
              onClick={() => simulation.send({ type: "speed", factor: f })}
              className="h-7 px-2 text-xs text-muted-foreground tabular-nums hover:text-foreground aria-pressed:bg-secondary aria-pressed:text-foreground"
            >
              {f === 0 ? "Pause" : `${f}×`}
            </button>
          ))}
        </div>
        <Button variant="ghost" size="sm" onClick={() => void resetDemo()}>
          <RotateCcw aria-hidden /> Reset
        </Button>
      </div>
    </section>
  );
}

/** Where the story is, and a one-click way to move it on when it needs the presenter. */
function ScenarioProgress() {
  const scenario = useSim((s) => s.snapshot?.scenario ?? null);
  const rolloutStage = useSim((s) => s.snapshot?.rollout?.stage ?? null);
  const vehicle = useVehicle(scenario?.vehicleId ?? null);
  const {
    deployCanary,
    deploying,
    persona,
    setPersona,
    bookings,
    completeService,
    released,
    approveAsDemo,
  } = useVoc();

  if (!scenario)
    return (
      <p className="min-w-0 flex-1 text-sm text-muted-foreground max-lg:hidden">
        Pick a scenario to run it on the live fleet.
      </p>
    );

  const steps = SCENARIO_STEPS[scenario.id];
  const nextStep = steps.find((s) => !scenario.done.includes(s.id));
  const id = scenario.vehicleId;
  const booking = bookings.find((b) => b.vehicleId === id);

  let action: { label: string; run: () => void; disabled?: boolean } | null = null;
  if (nextStep?.id === "refused")
    action = {
      label: "Try the OTA now",
      run: () => void deployCanary(id),
      disabled: deploying || !scenario.done.includes("quarantine"),
    };
  else if (nextStep?.id === "parked")
    action = {
      label: vehicle?.parkRequested ? "Pulling over…" : "Bring to Park",
      run: () => simulation.send({ type: "safe_stop", vehicleId: id }),
      disabled: vehicle?.parkRequested,
    };
  else if (nextStep?.id === "canary" && (rolloutStage === null || rolloutStage === "rolled_back"))
    action = released
      ? {
          label: "Deploy canary OTA",
          run: () => void deployCanary(id),
          disabled: deploying || vehicle?.gear !== "P",
        }
      : { label: "Sign off the release", run: () => void approveAsDemo() };
  else if (
    persona !== "driver" &&
    ((scenario.id === "collision" && scenario.done.includes("impact")) ||
      (scenario.id === "road_hazard" && scenario.done.includes("denm")))
  )
    action = { label: "See the driver's view", run: () => setPersona("driver") };
  else if ((nextStep?.id === "booked" || nextStep?.id === "ticket") && persona !== "driver")
    action = { label: "Open driver app", run: () => setPersona("driver") };
  else if (nextStep?.id === "serviced" && booking)
    action = { label: "Complete the visit", run: () => void completeService(booking) };

  return (
    <div className="flex min-w-0 items-center gap-3 lg:flex-1 lg:basis-72">
      <div className="min-w-0 flex-1">
        <ol className="flex gap-1" aria-label="Scenario steps">
          {steps.map((s) => {
            const done = scenario.done.includes(s.id);
            return (
              <li
                key={s.id}
                title={s.label}
                className={cn(
                  "h-1 flex-1",
                  done ? "bg-signal" : s === nextStep ? "bg-muted-foreground" : "bg-muted",
                )}
              >
                <span className="sr-only">
                  {s.label}: {done ? "done" : "pending"}
                </span>
              </li>
            );
          })}
        </ol>
        <p className="mt-1.5 truncate text-sm" aria-live="polite">
          {nextStep ? (
            <>
              <span className="text-muted-foreground tabular-nums">
                {steps.indexOf(nextStep as never) + 1} of {steps.length}
              </span>{" "}
              {nextStep.label}
            </>
          ) : (
            "Scenario complete"
          )}
        </p>
      </div>
      {action && (
        <Button size="sm" onClick={action.run} disabled={action.disabled}>
          {action.label}
        </Button>
      )}
    </div>
  );
}

function FaultPicker({ vehicleId }: { vehicleId: string | null }) {
  const spec = vehicleId ? getHeroVehicle(vehicleId) : undefined;
  return (
    <label>
      <span className="sr-only">Inject a fault on the selected vehicle</span>
      <select
        value=""
        disabled={!spec}
        onChange={(e) => {
          if (vehicleId)
            simulation.send({ type: "inject", vehicleId, dtc: e.target.value as DtcCode });
        }}
        className="h-7 w-44 border bg-background px-2 text-xs outline-none focus-visible:border-ring disabled:opacity-50"
      >
        <option value="">{spec ? `Add fault to ${vehicleId}` : "Select a vehicle to add a fault"}</option>
        {spec &&
          DTC_CODES.filter((c) => DTC_CATALOG[c].powertrains.includes(spec.powertrain)).map((c) => (
            <option key={c} value={c}>
              {c}, {DTC_CATALOG[c].title}
            </option>
          ))}
      </select>
    </label>
  );
}
