"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { Button } from "@vehicle-monitoring/ui/components/button";
import { cn } from "@vehicle-monitoring/ui/lib/utils";
import {
  DRIVER_VEHICLE_ID,
  DTC_CATALOG,
  ecoScore,
  fromLatLng,
  getHeroVehicle,
  HAZARD_LABEL,
  type HeroVehicle,
  healthGrade,
  healthScore,
  monthlyFaultCost,
  OTA_TARGET_VERSION,
  ROAD_INCIDENT_LABEL,
  V2V_RANGE_M,
  type Wear,
  WEAR_COMPONENTS,
  type WearComponent,
  wearStatus,
} from "@vehicle-monitoring/voc-core";
import { Bell, CarFront, FileCheck2, ShieldCheck, Siren, TriangleAlert, Wrench } from "lucide-react";
import dynamic from "next/dynamic";
import { useEffect, useState } from "react";

import { CarSearch } from "@/components/driver/car-search";
import { PartReplacement } from "@/components/driver/part-replacement";
import { FleetMap } from "@/components/map/fleet-map";
import { useTraffic } from "@/components/map/use-traffic";
import { partStatus } from "@/components/twin/parts";
import { useVoc } from "@/components/voc/voc-provider";
import { readCarParam, writeCarParam } from "@/lib/car-param";
import { formatDistance, formatSlot, formatUsd } from "@/lib/format";
import type { EcallState, VehicleDetail, VehicleState } from "@/simulation/protocol";
import { simulation, useSim, useVehicle } from "@/simulation/store";
import { useTRPC } from "@/utils/trpc";

const VehicleTwin = dynamic(() => import("@/components/twin/vehicle-twin"), { ssr: false });

const TABS = [
  { id: "health", label: "Health", icon: CarFront },
  { id: "alerts", label: "Alerts", icon: Bell },
  { id: "service", label: "Service", icon: Wrench },
  { id: "passport", label: "Passport", icon: FileCheck2 },
] as const;
type TabId = (typeof TABS)[number]["id"];

type Live = { vehicle: VehicleState; detail: VehicleDetail; spec: HeroVehicle };

export function DriverApp() {
  const { select, selectedId } = useVoc();
  // Test aid: the companion can be pointed at any car in the full-physics fleet.
  const [carId, setCarId] = useState(() => readCarParam() ?? DRIVER_VEHICLE_ID);
  const spec = getHeroVehicle(carId)!;
  const vehicle = useVehicle(carId);
  const detail = useSim((s) => (s.snapshot?.detail?.id === carId ? s.snapshot.detail : null));
  useEffect(() => writeCarParam(carId), [carId]);
  // Wear rings and scores need the high-resolution stream for this car.
  useEffect(() => {
    if (selectedId !== carId) select(carId);
  }, [select, selectedId, carId]);

  return (
    <main className="grid min-h-0 grid-cols-[minmax(0,1fr)] lg:grid-cols-[minmax(0,1fr)_27rem]">
      <h1 className="sr-only">Driver Companion</h1>
      <FleetMap selectedId={carId} minimal className="max-lg:hidden" />
      <div className="flex min-h-0 flex-col items-center gap-3 overflow-hidden border-l bg-card p-4 max-lg:border-0 max-lg:p-0 max-lg:gap-0">
        <CarSearch value={carId} onChange={setCarId} className="w-full max-w-[24.5rem] max-lg:max-w-none max-lg:p-2" />
        <div className="driver-app relative flex min-h-0 w-full max-w-[24.5rem] flex-1 flex-col overflow-hidden rounded-[2.5rem] border-[6px] border-[#26343c] lg:max-h-[52rem] max-lg:max-w-none max-lg:rounded-none max-lg:border-0">
          {vehicle && detail ? (
            // Keyed so tabs and a scheduled update do not leak from one car to the next.
            <Phone key={carId} vehicle={vehicle} detail={detail} spec={spec} />
          ) : (
            <p className="m-auto text-sm text-muted-foreground">Connecting to your car…</p>
          )}
        </div>
      </div>
    </main>
  );
}

function Phone(live: Live) {
  const [tab, setTab] = useState<TabId>("health");
  const update = useOvernightUpdate(live.vehicle);
  const alerts = useRoadAlerts(live.vehicle);
  const ecall = useSim((s) => s.snapshot?.ecalls.find((e) => e.vehicleId === live.vehicle.id));
  // A stopped car has nothing ahead of it to be warned about.
  const urgent = live.vehicle.gear === "P" || ecall ? undefined : alerts.find((a) => a.metres < 500);
  const { spec } = live;

  return (
    <>
      <header className="flex items-baseline justify-between px-5 pt-5 pb-3">
        <div>
          <p className="text-xl leading-tight font-semibold">{spec.model}</p>
          <p className="text-sm text-muted-foreground">
            {ecall
              ? "Stopped after a collision"
              : live.vehicle.gear === "P"
              ? "Parked"
              : `Driving, ${Math.round(live.vehicle.speedKph)} km/h`}
          </p>
        </div>
        {spec.powertrain === "EV" && (
          <p className="text-sm text-muted-foreground tabular-nums">
            {Math.round(live.detail.vss["Vehicle.Powertrain.Battery.StateOfCharge"] ?? 0)}% charge
          </p>
        )}
      </header>

      {ecall && <EcallCard ecall={ecall} />}
      {urgent && tab !== "alerts" && (
        <button
          type="button"
          onClick={() => setTab("alerts")}
          className="mx-4 mb-3 flex items-center gap-3 rounded-2xl bg-[#ffe9c2] px-4 py-3 text-left text-[#3d2600]"
        >
          <TriangleAlert aria-hidden className="size-5 shrink-0" />
          <span className="text-sm">
            <span className="block font-semibold">
              {urgent.title} in {formatDistance(urgent.metres)}
            </span>
            {urgent.source}
          </span>
        </button>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-5 [scrollbar-width:none]">
        {tab === "health" && <HealthTab {...live} />}
        {tab === "alerts" && <AlertsTab alerts={alerts} />}
        {tab === "service" && <ServiceTab {...live} update={update} />}
        {tab === "passport" && <PassportTab {...live} />}
      </div>

      <nav aria-label="Companion app" className="grid grid-cols-4 border-t bg-card px-2 pt-1.5 pb-3">
        {TABS.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            type="button"
            aria-current={tab === id ? "page" : undefined}
            onClick={() => setTab(id)}
            className="flex flex-col items-center gap-0.5 rounded-xl py-1.5 text-xs text-muted-foreground aria-[current=page]:font-semibold aria-[current=page]:text-foreground"
          >
            <Icon aria-hidden className="size-5" />
            {label}
          </button>
        ))}
      </nav>
    </>
  );
}

const ECALL_STEPS: { phase: EcallState["phase"]; label: string }[] = [
  { phase: "detected", label: "Collision detected, airbags went off" },
  { phase: "sent", label: "Your position and car details were sent" },
  { phase: "answered", label: "The emergency centre is on the line" },
  { phase: "dispatched", label: "An ambulance and recovery truck are coming" },
  { phase: "cleared", label: "Your car is off the road and safe" },
];

/** Stays on every tab, because nothing else in the app matters as much after a collision. */
function EcallCard({ ecall }: { ecall: EcallState }) {
  const reached = ECALL_STEPS.findIndex((s) => s.phase === ecall.phase);
  return (
    <section
      role="alert"
      className="mx-4 mb-3 rounded-2xl bg-[#ffd9da] px-4 py-3 text-sm text-[#4a0d10]"
    >
      <h2 className="flex items-center gap-2 text-base font-semibold">
        <Siren aria-hidden className="size-5 shrink-0" />
        {reached < 3 ? "Calling for help" : reached === 3 ? "Help is on the way" : "You have been recovered"}
      </h2>
      <p className="mt-1">{ECALL_STEPS[reached]!.label}.</p>
      <div className="mt-2 flex gap-1" aria-hidden>
        {ECALL_STEPS.map((s, i) => (
          <span key={s.phase} className={cn("h-1 flex-1 rounded-full", i <= reached ? "bg-[#b3261e]" : "bg-[#b3261e]/25")} />
        ))}
      </div>
      <p className="mt-2 text-xs opacity-80">Simulation only. No emergency service is contacted.</p>
    </section>
  );
}

// --- Health ----------------------------------------------------------------

function HealthTab({ vehicle, detail, spec }: Live) {
  const input = { wear: detail.wear, dtcs: vehicle.dtcs };
  const score = healthScore(input);
  const eco = ecoScore(input);
  return (
    <div className="space-y-4">
      <section className="voc overflow-hidden rounded-3xl">
        <div className="flex items-center gap-5 px-5 pt-5">
          <ScoreRing score={score} />
          <div>
            <p className="text-lg leading-tight font-semibold">{healthGrade(score)}</p>
            <p className="text-sm text-muted-foreground">Car health</p>
            <p className="mt-2 text-sm">
              <span className="font-semibold tabular-nums">{eco}</span>{" "}
              <span className="text-muted-foreground">eco score</span>
            </p>
          </div>
        </div>
        <div className="h-44">
          <VehicleTwin
            powertrain={spec.powertrain}
            status={partStatus(vehicle.dtcs, vehicle.batteryTempC)}
            selectedPart={null}
            wear={detail.wear}
            compact
          />
        </div>
      </section>

      <Outcomes vehicle={vehicle} />
      <WearList wear={detail.wear} />
    </div>
  );
}

function ScoreRing({ score }: { score: number }) {
  const r = 40;
  const length = 2 * Math.PI * r;
  const color = score >= 70 ? "var(--signal)" : score >= 50 ? "var(--warning)" : "var(--critical)";
  return (
    <div className="relative size-24 shrink-0">
      <svg viewBox="0 0 96 96" className="-rotate-90" aria-hidden>
        <circle cx={48} cy={48} r={r} fill="none" stroke="var(--muted)" strokeWidth={7} />
        <circle
          cx={48}
          cy={48}
          r={r}
          fill="none"
          stroke={color}
          strokeWidth={7}
          strokeLinecap="round"
          strokeDasharray={length}
          strokeDashoffset={length * (1 - score / 100)}
          className="transition-[stroke-dashoffset,stroke] duration-500 motion-reduce:transition-none"
        />
      </svg>
      <p className="absolute inset-0 grid place-items-center text-3xl font-semibold">
        <span>
          {score}
          <span className="sr-only"> out of 100</span>
        </span>
      </p>
    </div>
  );
}

/** Turns stored trouble codes into what they mean for this driver. */
function Outcomes({ vehicle }: { vehicle: VehicleState }) {
  const { bookings, completeService } = useVoc();
  const cost = monthlyFaultCost(vehicle.dtcs);
  if (vehicle.dtcs.length === 0)
    return (
      <section className="flex items-center gap-3 rounded-3xl bg-card px-5 py-4">
        <ShieldCheck aria-hidden className="size-6 shrink-0 text-signal" />
        <div>
          <h2 className="font-semibold">Nothing needs your attention</h2>
          <p className="text-sm text-muted-foreground">We check your car every five seconds.</p>
        </div>
      </section>
    );
  return (
    <>
      {vehicle.dtcs.map((code) => {
        const { plain, remedy } = DTC_CATALOG[code];
        const booking = bookings.find((b) => b.vehicleId === vehicle.id && b.dtc === code);
        return (
          <section key={code} className="space-y-3 rounded-3xl bg-card px-5 py-4">
            <div>
              <h2 className="text-lg leading-snug font-semibold">{plain.headline}</h2>
              <p className="mt-1 text-sm leading-relaxed text-muted-foreground">{plain.meaning}</p>
            </div>
            {plain.monthlyCostUsd > 0 && (
              <p className="text-sm">
                Fixing it saves about{" "}
                <span className="font-semibold">{formatUsd(plain.monthlyCostUsd)} a month</span> in
                energy.
              </p>
            )}
            {booking ? (
              <div className="rounded-2xl bg-muted px-4 py-3 text-sm">
                <p className="font-semibold">Booked for {formatSlot(booking.slot)}</p>
                <p className="text-muted-foreground">
                  {booking.garageName}. Your {booking.partName.toLowerCase()} is reserved.
                </p>
                <Button
                  variant="outline"
                  className="mt-3 h-10 w-full rounded-xl"
                  onClick={() => void completeService(booking)}
                >
                  Skip ahead to after the visit
                </Button>
              </div>
            ) : remedy === "service" ? (
              <PartReplacement vehicleId={vehicle.id} dtc={code} />
            ) : (
              <p className="text-sm font-medium">{plain.advice}</p>
            )}
          </section>
        );
      })}
      {vehicle.dtcs.length > 1 && cost > 0 && (
        <p className="px-5 text-sm text-muted-foreground">
          Together these cost about {formatUsd(cost)} a month.
        </p>
      )}
    </>
  );
}

const WEAR_TEXT = { good: "Good", watch: "Keep an eye on it", replace: "Replace soon" } as const;

function WearList({ wear }: { wear: Wear }) {
  return (
    <section className="rounded-3xl bg-card px-5 py-4">
      <h2 className="font-semibold">Life remaining</h2>
      <dl className="mt-3 space-y-3">
        {(Object.keys(WEAR_COMPONENTS) as WearComponent[]).map((key) => {
          const left = Math.round((1 - wear[key]) * 100);
          const status = wearStatus(wear[key]);
          return (
            <div key={key}>
              <div className="flex justify-between text-sm">
                <dt>
                  {WEAR_COMPONENTS[key].label}
                  {status !== "good" && (
                    <span
                      className={cn(
                        "ml-2 font-medium",
                        status === "replace" ? "text-critical" : "text-warning",
                      )}
                    >
                      {WEAR_TEXT[status]}
                    </span>
                  )}
                </dt>
                <dd className="font-semibold tabular-nums">{left}%</dd>
              </div>
              <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden>
                <div
                  className={cn(
                    "h-full rounded-full",
                    status === "replace"
                      ? "bg-critical"
                      : status === "watch"
                        ? "bg-warning"
                        : "bg-signal",
                  )}
                  style={{ width: `${left}%` }}
                />
              </div>
            </div>
          );
        })}
      </dl>
    </section>
  );
}

// --- Alerts ----------------------------------------------------------------

type RoadAlert = { id: string; title: string; metres: number; source: string };

function useRoadAlerts(vehicle: VehicleState): RoadAlert[] {
  const hazards = useSim((s) => s.snapshot?.hazards);
  const vehicles = useSim((s) => s.snapshot?.vehicles);
  const accidents = useSim((s) => s.snapshot?.roadIncidents);
  const traffic = useTraffic();
  const distance = (p: { x: number; y: number }) => Math.hypot(p.x - vehicle.x, p.y - vehicle.y);
  const road = (hazards ?? []).map((h) => ({
    id: h.id,
    title: HAZARD_LABEL[h.kind],
    metres: distance(fromLatLng(h.lat, h.lng)),
    source: h.reportedBy === vehicle.id ? "Reported by your car" : "Reported by another car",
  }));
  const untrusted = (vehicles ?? [])
    .filter((v) => v.quarantined && v.id !== vehicle.id && distance(v) <= V2V_RANGE_M)
    .map((v) => ({
      id: v.id,
      title: "Compromised car",
      metres: distance(v),
      source: "Your car is ignoring its messages",
    }));
  const incidents = [
    ...(accidents ?? [])
      .filter((i) => !i.id.endsWith(vehicle.id))
      .map((i) => ({ ...i, source: "Reported by the car itself" })),
    ...traffic.incidents.map((i) => ({
      ...i,
      source: [
        i.description,
        i.delayMin && `${i.delayMin} min delay`,
        i.source === "tomtom" ? "TomTom" : "simulated report",
      ]
        .filter(Boolean)
        .join(", "),
    })),
  ].map((i) => ({
    id: i.id,
    title: ROAD_INCIDENT_LABEL[i.kind],
    metres: distance(fromLatLng(i.lat, i.lng)),
    source: i.source,
  }));
  return [...untrusted, ...road, ...incidents].sort((a, b) => a.metres - b.metres);
}

function AlertsTab({ alerts }: { alerts: RoadAlert[] }) {
  return (
    <section>
      <h2 className="px-1 text-lg font-semibold">Road alerts</h2>
      <p className="px-1 text-sm text-muted-foreground">
        Shared by other cars, directly or through the cloud, and from traffic reports.
      </p>
      <ul className="mt-3 space-y-2">
        {alerts.length === 0 && (
          <li className="rounded-2xl bg-card px-4 py-4 text-sm text-muted-foreground">
            The road is clear.
          </li>
        )}
        {alerts.map((a) => (
          <li key={a.id} className="flex items-center gap-3 rounded-2xl bg-card px-4 py-3">
            <TriangleAlert aria-hidden className="size-5 shrink-0 text-warning" />
            <span className="min-w-0 flex-1 text-sm">
              <span className="block font-semibold">{a.title}</span>
              <span className="text-muted-foreground">{a.source}</span>
            </span>
            <span className="font-semibold tabular-nums">{formatDistance(a.metres)}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

// --- Service ---------------------------------------------------------------

function ServiceTab({ vehicle, update }: Live & { update: OvernightUpdateState }) {
  const { bookings } = useVoc();
  const booking = bookings.find((b) => b.vehicleId === vehicle.id);
  const dtc = vehicle.dtcs.find((d) => DTC_CATALOG[d].remedy === "service");
  return (
    <div className="space-y-4">
      <OvernightUpdate vehicle={vehicle} update={update} />
      <section className="rounded-3xl bg-card px-5 py-4">
        <h2 className="text-lg font-semibold">Garage visit</h2>
        {booking ? (
          <p className="mt-1 text-sm">
            {formatSlot(booking.slot)} at {booking.garageName}.
            <span className="block text-muted-foreground">
              {booking.partName} {booking.sku}, {formatUsd(booking.quoteUsd)} including labour.
            </span>
          </p>
        ) : dtc ? (
          <div className="mt-3">
            <PartReplacement key={dtc} vehicleId={vehicle.id} dtc={dtc} />
          </div>
        ) : (
          <p className="mt-1 text-sm text-muted-foreground">
            Nothing to book. We will suggest a visit when a part starts wearing out.
          </p>
        )}
      </section>
    </div>
  );
}

type OvernightUpdateState = ReturnType<typeof useOvernightUpdate>;

/** Lives above the tabs, so a scheduled update survives moving around the app. */
function useOvernightUpdate(vehicle: VehicleState) {
  const { deployCanary } = useVoc();
  const [phase, setPhase] = useState<"idle" | "scheduled" | "parking" | "installing">("idle");

  // The install starts only once the car itself reports Park, as it would at night.
  useEffect(() => {
    if (phase !== "parking" || vehicle.gear !== "P") return;
    setPhase("installing");
    void deployCanary(vehicle.id).then((started) => {
      if (!started) setPhase("idle");
    });
  }, [deployCanary, phase, vehicle.gear, vehicle.id]);

  return { phase, setPhase };
}

function OvernightUpdate({
  vehicle,
  update: { phase, setPhase },
}: {
  vehicle: VehicleState;
  update: OvernightUpdateState;
}) {
  const rolloutStage = useSim((s) =>
    s.snapshot?.rollout?.vehicleId === vehicle.id ? s.snapshot.rollout.stage : null,
  );
  const { released } = useVoc();
  const current = vehicle.firmware === OTA_TARGET_VERSION;
  const inReview = !current && !released && phase === "idle";
  const failed = phase === "installing" && rolloutStage === "rolled_back";

  return (
    <section className="space-y-3 rounded-3xl bg-card px-5 py-4">
      <div>
        <h2 className="text-lg font-semibold">
          {current
            ? "Software is up to date"
            : inReview
              ? "Security update in review"
              : "Security update ready"}
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {current
            ? `Your car is running version ${vehicle.firmware}.`
            : inReview
            ? `Version ${OTA_TARGET_VERSION} is waiting for its safety and security sign-off. You can install it here once it is released.`
            : failed
              ? "The update did not finish and your car kept its previous version."
              : phase === "idle"
              ? `Version ${OTA_TARGET_VERSION} strengthens the security gateway. It installs while you sleep.`
              : phase === "scheduled"
                ? "Set for tonight at 02:00, once your car is parked."
                : phase === "parking"
                  ? "Waiting for your car to be in Park."
                  : rolloutStage === null
                    ? "Starting the update…"
                    : "Installing. Your car stays parked until it finishes."}
        </p>
      </div>
      {current ? (
        vehicle.gear === "P" && (
          <Button
            variant="outline"
            className="h-11 w-full rounded-xl"
            onClick={() => simulation.send({ type: "resume", vehicleId: vehicle.id })}
          >
            Drive again
          </Button>
        )
      ) : inReview ? null : phase === "idle" || failed ? (
        <Button
          className="h-12 w-full rounded-xl text-sm font-semibold"
          onClick={() => setPhase("scheduled")}
        >
          {failed ? "Try again tonight" : "Install tonight"}
        </Button>
      ) : phase === "scheduled" ? (
        <div className="grid grid-cols-2 gap-2">
          <Button variant="outline" className="h-11 rounded-xl" onClick={() => setPhase("idle")}>
            Cancel
          </Button>
          <Button
            className="h-11 rounded-xl"
            onClick={() => {
              simulation.send({ type: "safe_stop", vehicleId: vehicle.id });
              setPhase("parking");
            }}
          >
            Skip ahead to 02:00
          </Button>
        </div>
      ) : null}
    </section>
  );
}

// --- Passport --------------------------------------------------------------

function PassportTab({ vehicle, detail }: Live) {
  const trpc = useTRPC();
  const { demoSessionId } = useVoc();
  const history = useQuery({
    ...trpc.vehicle.inspect.queryOptions({ demoSessionId, vehicleId: vehicle.id }),
    meta: { silent: true },
    retry: 1,
  });
  const issue = useMutation(
    trpc.vehicle.issuePassport.mutationOptions({ onSuccess: () => history.refetch() }),
  );
  const passport = history.data?.passport;
  const score = healthScore({ wear: detail.wear, dtcs: vehicle.dtcs });

  return (
    <div className="space-y-4">
      <div className="px-1">
        <h2 className="text-lg font-semibold">Health passport</h2>
        <p className="text-sm text-muted-foreground">
          A dated record of condition and repairs to show a buyer.
        </p>
      </div>

      {passport && (
        <section className="rounded-3xl bg-card px-5 py-4 text-sm">
          <div className="flex items-baseline justify-between">
            <p className="text-4xl font-semibold">{passport.score}</p>
            <p className="text-muted-foreground">{formatSlot(new Date(passport.issuedAt))}</p>
          </div>
          <dl className="mt-3 space-y-1.5">
            <PassportRow label="VIN" value={passport.vin} mono />
            <PassportRow
              label="Odometer"
              value={`${passport.snapshot.odometerKm.toLocaleString("en-US")} km`}
            />
            <PassportRow label="Software" value={passport.snapshot.firmware} />
            <PassportRow
              label="Faults repaired"
              value={`${passport.snapshot.incidentsResolved} of ${passport.snapshot.incidentsTotal}`}
            />
            <PassportRow
              label="Garage visits"
              value={String(passport.snapshot.servicesCompleted)}
            />
          </dl>
          <p className="mt-3 text-muted-foreground">
            Fingerprint
            <span className="block font-mono text-xs break-all">{passport.fingerprint}</span>
          </p>
          {passport.score !== score && (
            <p className="mt-3 font-medium text-warning">
              Your car now scores {score}. Issue a new passport to update it.
            </p>
          )}
        </section>
      )}

      {history.isError && (
        <p className="rounded-2xl bg-card px-4 py-3 text-sm text-muted-foreground">
          Saved passports are unavailable right now.
        </p>
      )}
      {issue.isError && (
        <p role="alert" className="px-1 text-sm text-critical">
          The passport was not issued. Check your connection and try again.
        </p>
      )}
      <Button
        className="h-12 w-full rounded-xl text-sm font-semibold"
        disabled={issue.isPending}
        onClick={() =>
          issue.mutate({
            demoSessionId,
            vehicleId: vehicle.id,
            wear: detail.wear,
            dtcs: vehicle.dtcs,
            odometerKm: Math.round(detail.odometerKm),
            firmware: vehicle.firmware,
          })
        }
      >
        {issue.isPending ? "Issuing…" : passport ? "Issue a new passport" : "Issue passport"}
      </Button>
    </div>
  );
}

function PassportRow({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="flex justify-between gap-4">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className={cn("text-right font-medium", mono && "font-mono text-xs")}>{value}</dd>
    </div>
  );
}
