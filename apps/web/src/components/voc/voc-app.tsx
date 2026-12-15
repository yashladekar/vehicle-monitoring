"use client";

import { useQueries } from "@tanstack/react-query";
import { cn } from "@vehicle-monitoring/ui/lib/utils";
import {
  coverageMetros,
  FLEET_TOTAL,
  H3_RES,
  HERO_COUNT,
  homeDistrict,
  type Point,
  pointToCell,
  workspaceCan,
} from "@vehicle-monitoring/voc-core";
import dynamic from "next/dynamic";
import { useCallback, useEffect, useState } from "react";

import { DriverApp } from "@/components/driver/driver-app";
import { FleetMap } from "@/components/map/fleet-map";
import { formatBytes, formatCount } from "@/lib/format";
import { useActiveWorkspaceId, type Workspace } from "@/lib/workspace";
import { startLocating, stopLocating, usePlace } from "@/simulation/place";
import { useSim } from "@/simulation/store";
import { useTRPC } from "@/utils/trpc";

import { DemoDirector } from "./demo-director";
import { OperationsPanel } from "./operations-panel";
import { Splash } from "./splash";
import { VehicleInspector } from "./vehicle-inspector";
import { type ApiStatus, type Persona, useVoc } from "./voc-provider";
import { WorkspaceGate } from "./workspace-gate";
import { WorkspaceMenu } from "./workspace-menu";
import { draftToZone, type ZoneDraft } from "./zones-panel";

// The provider owns a Web Worker and browser storage, so nothing below it can render on the server.
const VocProvider = dynamic(() => import("./voc-provider").then((m) => m.VocProvider), {
  ssr: false,
  loading: () => <Splash>Starting the simulation…</Splash>,
});

export function VocApp() {
  const workspaceId = useActiveWorkspaceId();
  if (workspaceId === undefined) return <Splash>Starting the simulation…</Splash>;
  if (workspaceId === null) return <Fleet workspace={null} />;
  return (
    <WorkspaceGate id={workspaceId}>{(workspace) => <Fleet workspace={workspace} />}</WorkspaceGate>
  );
}

function Fleet({ workspace }: { workspace: Workspace | null }) {
  // A workspace in the demo city has no real streets, so there is nothing to locate.
  const locate = !workspace || workspace.home !== null;
  const place = usePlace((s) => s.place);
  useEffect(() => {
    if (!locate) return;
    startLocating();
    return stopLocating;
  }, [locate]);
  return (
    // A new place is a new city: the worker, saved history and every panel start over with it.
    <VocProvider key={place?.id ?? "demo"} place={place} workspace={workspace}>
      <Shell />
    </VocProvider>
  );
}

function Shell() {
  const { persona } = useVoc();
  const failed = useSim((s) => s.failed);
  return (
    <div
      className={cn(
        "voc dark grid h-svh grid-cols-[minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)_auto]",
        // The driver view is a phone screen, so only Fleet Command scrolls as a page.
        persona === "fleet" && "max-lg:h-auto max-lg:min-h-svh",
      )}
    >
      <TopBar />
      {failed ? (
        <div className="grid place-items-center p-8 text-center">
          <div>
            <h1 className="text-lg font-semibold">The simulation stopped</h1>
            <p className="mt-1 text-sm text-muted-foreground">
              Its background worker could not run. Reload the page to start it again.
            </p>
          </div>
        </div>
      ) : persona === "fleet" ? (
        <FleetCommand />
      ) : (
        <DriverApp />
      )}
      <div className="max-lg:sticky max-lg:bottom-0 max-lg:z-20">
        <DemoDirector />
      </div>
    </div>
  );
}

function FleetCommand() {
  const trpc = useTRPC();
  const { demoSessionId, selectedId, select } = useVoc();
  const [draft, setDraft] = useState<ZoneDraft | null>(null);
  const pick = useCallback(
    (point: Point) =>
      setDraft((d) => d && { ...d, center: pointToCell(point, H3_RES.street) }),
    [],
  );
  const saved = useQueries({
    queries: coverageMetros().map((parent) => ({
      ...trpc.fleet.getClusters.queryOptions({
        demoSessionId,
        resolution: H3_RES.district,
        parent,
        home: homeDistrict(),
      }),
      meta: { silent: true },
      retry: 1,
    })),
  });
  // A rollout that ran without the backend still shows on the map.
  const completed = useSim((s) =>
    s.snapshot?.rollout?.stage === "complete" ? s.snapshot.rollout.district : null,
  );
  const patched = saved.flatMap((q) => q.data ?? []).filter((c) => c.patchedVersion).map((c) => c.cell);
  if (completed) patched.push(completed);

  return (
    <main
      className={cn(
        "grid min-h-0 max-lg:grid-cols-1",
        selectedId
          ? "lg:grid-cols-[18.5rem_minmax(0,1fr)_25rem] xl:grid-cols-[21rem_minmax(0,1fr)_27rem]"
          : "lg:grid-cols-[21rem_minmax(0,1fr)]",
      )}
    >
      <h1 className="sr-only">Fleet Command</h1>
      <FleetMap
        selectedId={selectedId}
        onSelect={select}
        patchedDistricts={patched}
        draftZone={draft && draftToZone(draft)}
        onPickPoint={draft ? pick : undefined}
        className="max-lg:h-[52svh] lg:order-2"
      />
      <div className="grid min-h-0 max-lg:order-3 max-lg:h-[36rem] lg:order-1">
        <OperationsPanel draft={draft} setDraft={setDraft} />
      </div>
      {selectedId && (
        <div className="grid min-h-0 max-lg:order-2 lg:order-3">
          <VehicleInspector key={selectedId} vehicleId={selectedId} />
        </div>
      )}
    </main>
  );
}

const PERSONAS: { id: Persona; label: string }[] = [
  { id: "fleet", label: "Fleet Command" },
  { id: "driver", label: "Driver Companion" },
];

function TopBar() {
  const { persona, setPersona, api, workspace } = useVoc();
  const streaming = useSim((s) => s.snapshot?.uplink.streaming ?? 0);
  // Rounded so the readout does not flicker on every snapshot.
  const uplink = useSim((s) => Math.round((s.snapshot?.uplink.bytesPerSec ?? 0) / 512) * 512);
  return (
    <header className="flex flex-wrap items-center gap-x-6 gap-y-2 border-b bg-card px-4 py-2">
      <p className="text-[15px] font-semibold whitespace-nowrap">Vehicle Operation Control</p>
      <WorkspaceMenu />
      <div role="group" aria-label="View" className="flex border">
        {PERSONAS.map((p) => (
          <button
            key={p.id}
            type="button"
            aria-pressed={persona === p.id}
            onClick={() => setPersona(p.id)}
            className="px-3 py-1.5 text-sm text-muted-foreground hover:text-foreground aria-pressed:bg-primary aria-pressed:font-medium aria-pressed:text-primary-foreground"
          >
            {p.label}
          </button>
        ))}
      </div>
      <dl className="flex flex-wrap gap-x-5 gap-y-1 text-sm max-md:hidden">
        <Stat label="fleet nodes simulated" value={formatCount(FLEET_TOTAL)} />
        <Stat label="full-physics cars" value={String(HERO_COUNT)} />
        <Stat label="streaming at 200 ms" value={String(streaming)} />
        <Stat label="uplink" value={`${formatBytes(uplink)}/s`} />
      </dl>
      <ApiBadge
        status={api}
        viewOnly={workspace !== null && !workspaceCan(workspace.role, "operate")}
      />
    </header>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline gap-1.5 whitespace-nowrap">
      <dd className="font-semibold tabular-nums">{value}</dd>
      <dt className="text-xs text-muted-foreground">{label}</dt>
    </div>
  );
}

const API_TEXT: Record<ApiStatus, string> = {
  connecting: "Connecting",
  online: "Saving history",
  offline: "Backend offline, not saving",
};

function ApiBadge({ status, viewOnly }: { status: ApiStatus; viewOnly: boolean }) {
  return (
    <p role="status" className="ml-auto flex items-center gap-2 text-xs text-muted-foreground">
      <span
        aria-hidden
        className={cn(
          "size-2 rounded-full",
          status === "online" ? "bg-signal" : status === "offline" ? "bg-warning" : "bg-muted-foreground",
        )}
      />
      {viewOnly && status === "online" ? "View only" : API_TEXT[status]}
    </p>
  );
}
