"use client";

import { cn } from "@vehicle-monitoring/ui/lib/utils";

import { useSim } from "@/simulation/store";

import { IncidentFeed } from "./incident-feed";
import { PartsPanel } from "./parts-panel";
import { ReleasesPanel } from "./releases-panel";
import { SecurityPanel } from "./security-panel";
import { UpkeepPanel } from "./upkeep-panel";
import { type Panel, useVoc } from "./voc-provider";
import { type ZoneDraft, ZonesPanel } from "./zones-panel";

const PANELS: { id: Panel; label: string }[] = [
  { id: "faults", label: "Faults" },
  { id: "security", label: "Security" },
  { id: "zones", label: "Zones" },
  { id: "upkeep", label: "Upkeep" },
  { id: "parts", label: "Parts" },
  { id: "releases", label: "Releases" },
];

export function OperationsPanel({
  draft,
  setDraft,
}: {
  draft: ZoneDraft | null;
  setDraft: (draft: ZoneDraft | null) => void;
}) {
  const { panel, setPanel } = useVoc();
  const openAlerts = useSim(
    (s) => s.snapshot?.alerts.filter((a) => a.status === "open").length ?? 0,
  );
  return (
    <aside
      aria-label="Fleet operations"
      className="grid min-h-0 grid-rows-[auto_minmax(0,1fr)] border-r bg-card max-lg:border-t max-lg:border-r-0"
    >
      <div role="tablist" aria-label="Operations" className="flex justify-between gap-2 border-b px-4">
        {PANELS.map((p) => (
          <button
            key={p.id}
            type="button"
            role="tab"
            id={`panel-${p.id}`}
            aria-selected={panel === p.id}
            aria-controls="operations-panel"
            onClick={() => {
              // Leaving the zone editor must not leave the map in picking mode.
              if (p.id !== "zones") setDraft(null);
              setPanel(p.id);
            }}
            className="-mb-px border-b-2 border-transparent py-2.5 text-xs whitespace-nowrap text-muted-foreground hover:text-foreground aria-selected:border-foreground aria-selected:text-foreground"
          >
            {p.label}
            {p.id === "security" && openAlerts > 0 && (
              <span className="ml-1 font-semibold text-critical tabular-nums">
                {openAlerts}
                <span className="sr-only"> open alerts</span>
              </span>
            )}
          </button>
        ))}
      </div>
      <div
        id="operations-panel"
        role="tabpanel"
        aria-labelledby={`panel-${panel}`}
        className={cn("min-h-0", panel === "faults" ? "grid" : "overflow-y-auto")}
      >
        {panel === "faults" ? (
          <IncidentFeed />
        ) : panel === "security" ? (
          <SecurityPanel />
        ) : panel === "zones" ? (
          <ZonesPanel draft={draft} setDraft={setDraft} />
        ) : panel === "upkeep" ? (
          <UpkeepPanel />
        ) : panel === "parts" ? (
          <PartsPanel />
        ) : (
          <ReleasesPanel />
        )}
      </div>
    </aside>
  );
}

export function Section({
  title,
  aside,
  children,
}: {
  title: string;
  aside?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className="space-y-2.5 border-b px-4 py-3.5 last:border-b-0">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="text-sm font-semibold">{title}</h2>
        {aside && <span className="text-xs text-muted-foreground tabular-nums">{aside}</span>}
      </div>
      {children}
    </section>
  );
}
