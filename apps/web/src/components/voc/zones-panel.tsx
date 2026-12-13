"use client";

import { Button } from "@vehicle-monitoring/ui/components/button";
import { Input } from "@vehicle-monitoring/ui/components/input";
import {
  CITY_GEOFENCES,
  type Geofence,
  GEOFENCE_LABEL,
  type GeofenceKind,
  H3_RES,
  MAX_GEOFENCE_RINGS,
  pointToCell,
} from "@vehicle-monitoring/voc-core";
import { Trash2 } from "lucide-react";

import { ZONE_COLOR } from "@/components/map/layers";
import { formatAgo } from "@/lib/format";
import { getNetwork } from "@/simulation/network";
import type { CorridorState, GeofenceState } from "@/simulation/protocol";
import { simulation, useSim, useVehicle } from "@/simulation/store";

import { Section } from "./operations-panel";
import { useVoc } from "./voc-provider";

export type ZoneDraft = {
  id: string;
  name: string;
  kind: GeofenceKind;
  limitKph: number;
  rings: number;
  center: string | null;
};

export const draftToZone = ({ center, limitKph, ...d }: ZoneDraft): Geofence | null =>
  center === null
    ? null
    : {
        ...d,
        name: d.name.trim() || "New zone",
        center,
        limitKph: d.kind === "speed_limit" ? limitKph : null,
      };

const SPEED_LIMITS = [20, 30, 40, 50];

type Props = { draft: ZoneDraft | null; setDraft: (draft: ZoneDraft | null) => void };

export function ZonesPanel({ draft, setDraft }: Props) {
  const zones = useSim((s) => s.snapshot?.geofences);
  const violations = useSim((s) => s.snapshot?.violations);
  const corridors = useSim((s) => s.snapshot?.corridors);
  const redLights = useSim((s) => s.snapshot?.redLights);
  const now = useSim((s) => Math.floor(s.snapshot?.timeS ?? 0));
  const { select } = useVoc();
  if (!zones || !violations || !corridors || !redLights) return null;

  return (
    <>
      <Section title="V2X corridors">
        {corridors.map((c) => (
          <CorridorRow key={c.id} corridor={c} />
        ))}
      </Section>

      <Section title="Geofences" aside={String(zones.length)}>
        <ul className="space-y-2.5">
          {zones.map((z) => (
            <ZoneRow key={z.id} zone={z} violators={violations.filter((v) => v.geofenceId === z.id).length} />
          ))}
        </ul>
        {draft ? (
          <ZoneEditor draft={draft} setDraft={setDraft} />
        ) : (
          <Button
            variant="outline"
            size="sm"
            onClick={() =>
              setDraft({
                id: crypto.randomUUID(),
                name: "",
                kind: "speed_limit",
                limitKph: 30,
                rings: 1,
                center: null,
              })
            }
          >
            New zone
          </Button>
        )}
      </Section>

      <Section title="Red lights" aside={String(redLights.length)}>
        {redLights.length === 0 ? (
          <p className="text-sm text-muted-foreground">No car has crossed a red light.</p>
        ) : (
          <ul className="space-y-2 text-xs">
            {redLights.map((r) => (
              <li key={r.id}>
                <button
                  type="button"
                  onClick={() => select(r.vehicleId)}
                  className="w-full text-left hover:underline"
                >
                  <span className="flex justify-between gap-2">
                    <span className="font-semibold">{r.vehicleId}</span>
                    <span className="text-muted-foreground tabular-nums">{formatAgo(now - r.timeS)}</span>
                  </span>
                  <span className="text-muted-foreground">
                    Crossed on red at {Math.round(r.speedKph)} km/h{r.road && `, ${r.road}`}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="Violations" aside={String(violations.length)}>
        {violations.length === 0 ? (
          <p className="text-sm text-muted-foreground">Every car in a zone is following its rule.</p>
        ) : (
          <ul className="space-y-2 text-xs">
            {violations.map((v) => (
              <li key={v.id}>
                <button
                  type="button"
                  onClick={() => select(v.vehicleId)}
                  className="w-full text-left hover:underline"
                >
                  <span className="flex justify-between gap-2">
                    <span className="font-semibold">{v.vehicleId}</span>
                    <span className="text-muted-foreground tabular-nums">
                      {v.count > 1 && `${v.count} visits, `}
                      {formatAgo(now - v.timeS)}
                    </span>
                  </span>
                  <span className="text-muted-foreground">
                    {zones.find((z) => z.id === v.geofenceId)?.name}: {v.detail}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </>
  );
}

function CorridorRow({ corridor }: { corridor: CorridorState }) {
  const { id, priority, meanKph, baselineKph } = corridor;
  const name = getNetwork().corridors.find((c) => c.id === id)?.name ?? id;
  return (
    <div className="text-xs">
      <label className="flex items-center justify-between gap-3">
        <span className="text-sm font-medium">{name}</span>
        <span className="flex items-center gap-1.5 text-muted-foreground">
          Signal priority
          <input
            type="checkbox"
            checked={priority}
            onChange={(e) =>
              simulation.send({ type: "corridor_priority", corridorId: id, enabled: e.target.checked })
            }
            className="size-3.5 accent-[#7f8ff5]"
          />
        </span>
      </label>
      <p className="mt-1 text-muted-foreground">
        <span className="font-semibold text-foreground tabular-nums">
          {meanKph === null ? "–" : `${Math.round(meanKph)} km/h`}
        </span>{" "}
        average
        {baselineKph !== null && `, ${Math.round(baselineKph)} km/h before priority`}
      </p>
      <p className="text-muted-foreground tabular-nums">
        {corridor.vehicles} {corridor.vehicles === 1 ? "car" : "cars"}, {corridor.waiting} waiting at red, {corridor.hazards}{" "}
        {corridor.hazards === 1 ? "hazard" : "hazards"}
      </p>
    </div>
  );
}

function ZoneRow({ zone, violators }: { zone: GeofenceState; violators: number }) {
  const { removeZone } = useVoc();
  const builtIn = CITY_GEOFENCES.some((z) => z.id === zone.id);
  return (
    <li className="flex items-start gap-2.5 text-xs">
      <span
        aria-hidden
        className="mt-1 size-2.5 shrink-0 border"
        style={{ borderColor: ZONE_COLOR[zone.kind], background: `${ZONE_COLOR[zone.kind]}40` }}
      />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm leading-tight font-medium">{zone.name}</span>
        <span className="text-muted-foreground tabular-nums">
          {GEOFENCE_LABEL[zone.kind]}
          {zone.limitKph !== null && ` ${zone.limitKph} km/h`}, {zone.inside} inside, {violators}{" "}
          flagged
        </span>
      </span>
      {!builtIn && (
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={`Remove ${zone.name}`}
          onClick={() => void removeZone(zone.id)}
        >
          <Trash2 />
        </Button>
      )}
    </li>
  );
}

const FIELD =
  "h-8 w-full border bg-background px-2 text-xs outline-none focus-visible:border-ring";

function ZoneEditor({ draft, setDraft }: { draft: ZoneDraft; setDraft: Props["setDraft"] }) {
  const { addZone, selectedId } = useVoc();
  const vehicle = useVehicle(selectedId);
  const zone = draftToZone(draft);
  const set = (patch: Partial<ZoneDraft>) => setDraft({ ...draft, ...patch });
  return (
    <form
      className="space-y-2.5 border p-3 text-xs"
      onSubmit={(e) => {
        e.preventDefault();
        if (!zone) return;
        void addZone(zone);
        setDraft(null);
      }}
    >
      <p aria-live="polite" className={draft.center ? "text-muted-foreground" : "font-medium"}>
        {draft.center ? "Click the map again to move the zone." : "Click the map to place the zone."}
      </p>
      {vehicle && (
        <Button
          variant="outline"
          size="sm"
          onClick={() => set({ center: pointToCell(vehicle, H3_RES.street) })}
        >
          Place at {vehicle.id}
        </Button>
      )}
      <label className="block space-y-1">
        <span className="text-muted-foreground">Name</span>
        <Input
          value={draft.name}
          maxLength={40}
          placeholder="New zone"
          onChange={(e) => set({ name: e.target.value })}
        />
      </label>
      <div className="grid grid-cols-2 gap-2">
        <label className="space-y-1">
          <span className="text-muted-foreground">Rule</span>
          <select
            value={draft.kind}
            onChange={(e) => set({ kind: e.target.value as GeofenceKind })}
            className={FIELD}
          >
            {Object.entries(GEOFENCE_LABEL).map(([kind, label]) => (
              <option key={kind} value={kind}>
                {label}
              </option>
            ))}
          </select>
        </label>
        {draft.kind === "speed_limit" && (
          <label className="space-y-1">
            <span className="text-muted-foreground">Limit</span>
            <select
              value={draft.limitKph}
              onChange={(e) => set({ limitKph: Number(e.target.value) })}
              className={FIELD}
            >
              {SPEED_LIMITS.map((l) => (
                <option key={l} value={l}>
                  {l} km/h
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      <label className="block space-y-1">
        <span className="text-muted-foreground">
          Size: {1 + 3 * draft.rings * (draft.rings + 1)} street cells
        </span>
        <input
          type="range"
          min={0}
          max={MAX_GEOFENCE_RINGS}
          value={draft.rings}
          onChange={(e) => set({ rings: Number(e.target.value) })}
          className="block w-full accent-foreground"
        />
      </label>
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={!zone}>
          Add zone
        </Button>
        <Button variant="ghost" size="sm" onClick={() => setDraft(null)}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
