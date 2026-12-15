"use client";

import {
  type Geofence,
  H3_RES,
  HAZARD_LABEL,
  parentCell,
  type Point,
  pointToCell,
  shortCell,
} from "@vehicle-monitoring/voc-core";
import { cn } from "@vehicle-monitoring/ui/lib/utils";
import { Box, Crosshair, LocateFixed, Minus, Plus } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useVoc } from "@/components/voc/voc-provider";
import { getNetwork, type RoadPoint } from "@/simulation/network";
import { getPlace, hasLeftArea, retryLocation, usePlace, userPoint } from "@/simulation/place";
import { signalPriority } from "@/simulation/signals";
import { simulation, useSim } from "@/simulation/store";

import type { Basemap } from "./basemap";
import {
  type ClusterLevel,
  COLOR,
  DENSITY_RAMP,
  drawHazards,
  drawHexes,
  drawLinks,
  drawPriorityCorridors,
  drawRoadIncidents,
  drawRoads,
  drawSignalDots,
  drawSignals,
  drawUser,
  drawVehicles,
  drawWater,
  drawZoneLabels,
  drawZones,
  getHexLayer,
  LEVEL_ZOOM,
  levelFor,
  type Placed,
  type View,
  ZONE_COLOR,
} from "./layers";
import { useTraffic } from "./use-traffic";

const MIN_K = 0.0035;
const MAX_K = 1.2;
/** Real streets have more to see up close than the demo city. */
const MAX_LIVE_K = 4;
const FOLLOW_K = 0.55;
const USER_K = 0.45;
const PITCH_3D = 55;
const clampK = (k: number) =>
  Math.max(MIN_K, Math.min(getPlace().place ? MAX_LIVE_K : MAX_K, k));

type Hover = { x: number; y: number; flip: boolean; cell: string; vehicles: number; evShare: number };

type Props = {
  selectedId: string | null;
  onSelect?: (id: string) => void;
  /** Districts already running the patched firmware. */
  patchedDistricts?: string[];
  /** A zone being drawn, shown before it is saved. */
  draftZone?: Geofence | null;
  /** While set, a click picks a place instead of a vehicle. */
  onPickPoint?: (point: Point) => void;
  /** Follow-only mode for the companion app: no controls, no selection. */
  minimal?: boolean;
  className?: string;
};

export function FleetMap({
  selectedId,
  onSelect,
  patchedDistricts,
  draftZone = null,
  onPickPoint,
  minimal,
  className,
}: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const basemapRef = useRef<HTMLDivElement>(null);
  const place = usePlace((s) => s.place);
  const traffic = useTraffic();
  const [tilted, setTilted] = useState(!minimal);
  const [streets, setStreets] = useState<"loading" | "ready" | "failed">("loading");
  const [level, setLevel] = useState<ClusterLevel>("district");
  const [hover, setHover] = useState<Hover | null>(null);
  const [following, setFollowing] = useState(true);

  // Read by the animation loop and pointer handlers without restarting them.
  const live = useRef({
    view: { x: 0, y: 0, k: LEVEL_ZOOM.district } as View,
    target: null as View | null,
    size: { w: 1, h: 1 },
    pitch: 0,
    targetPitch: minimal ? 0 : PITCH_3D,
    /** Real streets under the canvas, once they have loaded. */
    base: null as Basemap | null,
    follow: true,
    selectedId,
    onSelect,
    patched: new Set(patchedDistricts),
    draftZone,
    onPickPoint,
    traffic: traffic.incidents,
    hovered: null as string | null,
    placed: [] as Placed[],
  });

  useEffect(() => {
    live.current.onSelect = onSelect;
    live.current.patched = new Set(patchedDistricts);
    live.current.draftZone = draftZone;
    live.current.onPickPoint = onPickPoint;
    live.current.traffic = traffic.incidents;
  }, [draftZone, onPickPoint, onSelect, patchedDistricts, traffic]);

  useEffect(() => {
    live.current.selectedId = selectedId;
    live.current.follow = true;
    setFollowing(true);
  }, [selectedId]);

  useEffect(() => {
    const canvas = canvasRef.current!;
    const host = hostRef.current!;
    const ctx = canvas.getContext("2d")!;
    const state = live.current;
    const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
    let frame = 0;
    let shownLevel: ClusterLevel = "district";
    let fitted = false;
    const user = userPoint();
    if (user) {
      state.view = { ...user, k: USER_K };
      fitted = true;
    }

    const resize = new ResizeObserver(([entry]) => {
      const { width, height } = entry!.contentRect;
      const dpr = Math.min(2, devicePixelRatio);
      state.size = { w: width, h: height };
      canvas.width = Math.max(1, Math.round(width * dpr));
      canvas.height = Math.max(1, Math.round(height * dpr));
      state.base?.resize();
      if (!fitted && width > 0) {
        fitted = true;
        state.view.k = clampK(Math.min(width / 14_500, height / 11_500));
      }
    });
    resize.observe(host);

    const placeVehicles = (now: number, project: (p: RoadPoint) => Point): Placed[] => {
      const { previous, current, receivedAt } = simulation.frames;
      if (!current) return [];
      const t = previous ? Math.min(1, (now - receivedAt) / 200) : 1;
      const { laneOffset } = getNetwork();
      return current.vehicles.map((v, i) => {
        const p = previous?.vehicles[i];
        // A jump this large is a staged scenario or a reset, not driving.
        const glide = p !== undefined && Math.hypot(p.x - v.x, p.y - v.y) < 120;
        const x = glide ? p.x + (v.x - p.x) * t : v.x;
        const y = glide ? p.y + (v.y - p.y) * t : v.y;
        let heading = v.heading;
        if (glide) {
          const turn = Math.atan2(Math.sin(v.heading - p.heading), Math.cos(v.heading - p.heading));
          heading = p.heading + turn * t;
        }
        // Offset to the driving lane; parked cars sit further out on the shoulder.
        const lane = v.gear === "P" ? laneOffset.parked : laneOffset.driving;
        const lx = x + Math.sin(heading) * lane;
        const ly = y - Math.cos(heading) * lane;
        const z = glide ? p.z + (v.z - p.z) * t : v.z;
        const at = project({ x: lx, y: ly, z });
        const ahead = project({ x: lx + Math.cos(heading) * 8, y: ly + Math.sin(heading) * 8, z });
        return {
          ...v,
          x: lx,
          y: ly,
          heading,
          px: at.x,
          py: at.y,
          screenHeading: Math.atan2(at.y - ahead.y, ahead.x - at.x),
        };
      });
    };

    const draw = (now: number) => {
      frame = requestAnimationFrame(draw);
      const { view, size, base } = state;
      const current = simulation.frames.current;

      let target = state.target;
      if (state.follow && state.selectedId) {
        const v = current?.vehicles.find((x) => x.id === state.selectedId);
        if (v) target = { x: v.x, y: v.y, k: state.target?.k ?? FOLLOW_K };
      }
      if (target) {
        const ease = reducedMotion.matches ? 1 : 0.09;
        // Zoom eases in log space, so metro-to-street moves feel even.
        view.k = Math.exp(Math.log(view.k) + (Math.log(target.k) - Math.log(view.k)) * ease);
        view.x += (target.x - view.x) * ease * 1.3;
        view.y += (target.y - view.y) * ease * 1.3;
        if (!state.follow && Math.abs(Math.log(target.k / view.k)) < 0.004) state.target = null;
      }

      const nextLevel = levelFor(view.k);
      if (nextLevel !== shownLevel) {
        shownLevel = nextLevel;
        setLevel(nextLevel);
      }

      if (base) {
        const left = state.targetPitch - state.pitch;
        state.pitch =
          reducedMotion.matches || Math.abs(left) < 0.1 ? state.targetPitch : state.pitch + left * 0.12;
        base.follow(view, state.pitch);
      }
      const project = base
        ? base.project
        : (p: Point) => ({
            x: (p.x - view.x) * view.k + size.w / 2,
            y: size.h / 2 - (p.y - view.y) * view.k,
          });
      const placed = placeVehicles(now, project);
      state.placed = placed;
      const positions = new Map(placed.map((v) => [v.id, v]));
      const pulse = reducedMotion.matches ? 0.4 : (now % 1600) / 1600;

      const alerts = new Map<string, "warning" | "critical">();
      const res = H3_RES[nextLevel];
      for (const v of placed)
        if (v.status !== "healthy") {
          const cell = pointToCell(v, res);
          if (alerts.get(cell) !== "critical") alerts.set(cell, v.status);
        }

      const dpr = canvas.width / Math.max(1, size.w);
      const marks = { alerts, patched: state.patched, hovered: state.hovered };
      const zones = [...(current?.geofences ?? []), ...(state.draftZone ? [state.draftZone] : [])];
      const hasPriority = (id: string) =>
        current?.corridors.some((c) => c.id === id && c.priority) ?? false;
      const priority = signalPriority(getNetwork(), hasPriority);
      const timeS = current?.timeS ?? 0;

      ctx.setTransform(1, 0, 0, 1, 0, 0);
      if (base) {
        base.showLevel(nextLevel);
        base.setMarks(nextLevel, marks);
        base.setZones(nextLevel === "metro" ? [] : zones);
        base.setPriorityCorridors(hasPriority);
        base.render();
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        drawSignalDots(ctx, view.k, project, timeS, priority);
      } else {
        ctx.fillStyle = COLOR.ground;
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        const k = view.k * dpr;
        ctx.setTransform(
          k,
          0,
          0,
          -k,
          (size.w / 2) * dpr - view.x * k,
          (size.h / 2) * dpr + view.y * k,
        );
        drawWater(ctx);
        drawHexes(ctx, nextLevel, view.k, marks, Math.sin(pulse * Math.PI));
        if (nextLevel !== "metro") drawZones(ctx, zones, view.k);
        drawPriorityCorridors(ctx, hasPriority, view.k);
        drawRoads(ctx, view.k);
        drawSignals(ctx, view.k, timeS, priority);
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      }
      if (current) {
        if (nextLevel !== "metro") {
          drawLinks(ctx, current.links, positions, project, reducedMotion.matches ? 0 : now);
          drawRoadIncidents(ctx, state.traffic, project, view.k);
          drawHazards(ctx, current.hazards, project, HAZARD_LABEL, view.k);
          drawRoadIncidents(ctx, current.roadIncidents, project, view.k);
          drawZoneLabels(ctx, zones, project, view.k);
        }
        drawVehicles(ctx, placed, state.selectedId, view.k, pulse);
      }
      const you = userPoint();
      if (you) drawUser(ctx, project(you), getPlace().fix!.accuracyM * view.k, pulse);
    };
    frame = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
    };
  }, []);

  // Streets and buildings load on demand. Until then, and without WebGL, the canvas draws the roads.
  useEffect(() => {
    if (!place) return;
    const state = live.current;
    let cancelled = false;
    let base: Basemap | undefined;
    void import("./basemap")
      .then(({ createBasemap }) => {
        if (cancelled) return;
        const created = createBasemap(basemapRef.current!, () => {
          state.base = created;
          setStreets("ready");
        });
        base = created;
      })
      .catch((error: unknown) => {
        console.warn("The 3D map could not start", error);
        setStreets("failed");
      });
    return () => {
      cancelled = true;
      state.base = null;
      base?.destroy();
    };
  }, [place]);

  useEffect(() => {
    if (minimal) return;
    const canvas = canvasRef.current!;
    const state = live.current;
    let drag: { x: number; y: number; moved: boolean } | null = null;
    const local = (e: MouseEvent) => {
      const r = canvas.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    const world = (p: Point): Point => {
      state.base?.follow(state.view, state.pitch);
      return (
        state.base?.unproject(p) ?? {
          x: (p.x - state.size.w / 2) / state.view.k + state.view.x,
          y: (state.size.h / 2 - p.y) / state.view.k + state.view.y,
        }
      );
    };
    const nearest = (p: Point) => {
      let best: Placed | null = null;
      let distance = 16;
      for (const v of state.placed) {
        const d = Math.hypot(v.px - p.x, v.py - p.y);
        if (d < distance) {
          distance = d;
          best = v;
        }
      }
      return best;
    };
    const stopFollowing = () => {
      state.follow = false;
      state.target = null;
      setFollowing(false);
    };

    const down = (e: PointerEvent) => {
      canvas.setPointerCapture(e.pointerId);
      drag = { x: e.clientX, y: e.clientY, moved: false };
    };
    const move = (e: PointerEvent) => {
      const p = local(e);
      if (drag) {
        const dx = e.clientX - drag.x;
        const dy = e.clientY - drag.y;
        if (!drag.moved && Math.hypot(dx, dy) < 4) return;
        if (!drag.moved) stopFollowing();
        drag = { x: e.clientX, y: e.clientY, moved: true };
        // The ground under the pointer stays under it, tilted or not.
        const to = world(p);
        const from = world({ x: p.x - dx, y: p.y - dy });
        state.view.x += from.x - to.x;
        state.view.y += from.y - to.y;
        state.hovered = null;
        setHover(null);
        return;
      }
      canvas.style.cursor = state.onPickPoint ? "crosshair" : nearest(p) ? "pointer" : "grab";
      const hoverLevel = levelFor(state.view.k);
      const cell = pointToCell(world(p), H3_RES[hoverLevel]);
      const cluster = getHexLayer(hoverLevel).clusters.get(cell);
      state.hovered = cluster ? cell : null;
      setHover(
        cluster
          ? {
              ...p,
              flip: p.x > state.size.w - 210,
              cell,
              vehicles: cluster.vehicles,
              evShare: cluster.evShare,
            }
          : null,
      );
    };
    const up = (e: PointerEvent) => {
      if (drag && !drag.moved) {
        const p = local(e);
        const v = nearest(p);
        if (state.onPickPoint) state.onPickPoint(world(p));
        else if (v) state.onSelect?.(v.id);
      }
      drag = null;
    };
    const leave = () => {
      state.hovered = null;
      setHover(null);
    };
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const p = local(e);
      const before = world(p);
      const next = clampK(state.view.k * Math.exp(-e.deltaY * 0.0014));
      if (state.follow && state.selectedId) {
        state.target = { ...state.view, k: next };
        state.view.k = next;
        return;
      }
      state.target = null;
      state.view.k = next;
      const after = world(p);
      state.view.x += before.x - after.x;
      state.view.y += before.y - after.y;
    };
    canvas.addEventListener("pointerdown", down);
    canvas.addEventListener("pointermove", move);
    canvas.addEventListener("pointerup", up);
    canvas.addEventListener("pointercancel", up);
    canvas.addEventListener("pointerleave", leave);
    canvas.addEventListener("wheel", wheel, { passive: false });
    return () => {
      canvas.removeEventListener("pointerdown", down);
      canvas.removeEventListener("pointermove", move);
      canvas.removeEventListener("pointerup", up);
      canvas.removeEventListener("pointercancel", up);
      canvas.removeEventListener("pointerleave", leave);
      canvas.removeEventListener("wheel", wheel);
    };
  }, [minimal]);

  const zoomTo = (k: number) => {
    live.current.target = { ...live.current.view, k: clampK(k) };
  };
  const showLevel = (next: ClusterLevel) => {
    const { view } = live.current;
    if (next === "metro") {
      live.current.follow = false;
      setFollowing(false);
      live.current.target = { x: 0, y: 0, k: LEVEL_ZOOM.metro };
    } else live.current.target = { ...view, k: LEVEL_ZOOM[next] };
  };
  const refollow = () => {
    live.current.follow = true;
    live.current.target = null;
    setFollowing(true);
  };
  const pan = (dx: number, dy: number) => {
    const { view } = live.current;
    live.current.follow = false;
    live.current.target = null;
    setFollowing(false);
    view.x += dx / view.k;
    view.y += dy / view.k;
  };
  const toggleTilt = () => {
    live.current.targetPitch = tilted ? 0 : PITCH_3D;
    setTilted(!tilted);
  };
  const showUser = () => {
    const user = userPoint();
    if (!user) return;
    live.current.follow = false;
    setFollowing(false);
    live.current.target = { ...user, k: Math.max(USER_K, live.current.view.k) };
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    const step = 60;
    const keys: Record<string, () => void> = {
      ArrowLeft: () => pan(-step, 0),
      ArrowRight: () => pan(step, 0),
      ArrowUp: () => pan(0, step),
      ArrowDown: () => pan(0, -step),
      "+": () => zoomTo(live.current.view.k * 1.5),
      "=": () => zoomTo(live.current.view.k * 1.5),
      "-": () => zoomTo(live.current.view.k / 1.5),
    };
    const action = keys[e.key];
    if (!action) return;
    e.preventDefault();
    action();
  };

  return (
    <div ref={hostRef} className={cn("relative min-h-0 overflow-hidden bg-[#0b1013]", className)}>
      {place && <div ref={basemapRef} aria-hidden className="!absolute inset-0" />}
      <canvas
        ref={canvasRef}
        className={cn(
          "absolute inset-0 size-full outline-none focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset",
          minimal ? "pointer-events-none" : "touch-none",
        )}
        role="img"
        aria-label="Live city map with H3 fleet clusters, vehicles, V2X links, road hazards and traffic incidents. Arrow keys pan, plus and minus zoom."
        tabIndex={minimal ? -1 : 0}
        onKeyDown={minimal ? undefined : onKeyDown}
      />
      {!minimal && (
        <>
          <div className="absolute top-3 left-3 flex flex-wrap items-center gap-2">
            <div role="group" aria-label="Cluster level" className="flex border bg-card">
              {(["metro", "district", "street"] as const).map((l) => (
                <button
                  key={l}
                  type="button"
                  aria-pressed={level === l}
                  onClick={() => showLevel(l)}
                  className="px-2.5 py-1.5 text-xs text-muted-foreground capitalize hover:text-foreground aria-pressed:bg-secondary aria-pressed:text-foreground"
                >
                  {l} <span className="font-mono text-[11px] opacity-70">r{H3_RES[l]}</span>
                </button>
              ))}
            </div>
            <div className="flex border bg-card">
              <MapButton label="Zoom in" onClick={() => zoomTo(live.current.view.k * 1.6)}>
                <Plus />
              </MapButton>
              <MapButton label="Zoom out" onClick={() => zoomTo(live.current.view.k / 1.6)}>
                <Minus />
              </MapButton>
              {place && (
                <MapButton label="Show my location" onClick={showUser}>
                  <LocateFixed />
                </MapButton>
              )}
            </div>
            {streets === "ready" && (
              <button
                type="button"
                aria-pressed={tilted}
                onClick={toggleTilt}
                className="flex items-center gap-1.5 border bg-card px-2.5 py-1.5 text-xs text-muted-foreground hover:text-foreground aria-pressed:bg-secondary aria-pressed:text-foreground"
              >
                <Box className="size-3.5" /> 3D
              </button>
            )}
            {selectedId && !following && (
              <button
                type="button"
                onClick={refollow}
                className="flex items-center gap-1.5 border bg-card px-2.5 py-1.5 text-xs hover:bg-secondary"
              >
                <Crosshair className="size-3.5" /> Follow {selectedId}
              </button>
            )}
            <LocationStatus />
          </div>
          <MapLegend level={level} trafficSource={traffic.source} />
          {hover && <HexTooltip hover={hover} />}
        </>
      )}
      {place && <Attribution tomtom={traffic.source === "tomtom"} />}
    </div>
  );
}

const LOCATION_TEXT = {
  locating: "Finding your location…",
  loading: "Loading the roads around you. The first visit can take a minute.",
  denied: "Location is blocked, so this is the demo city. Allow it in your browser's site settings.",
  unavailable: "Your location could not be found, so this is the demo city.",
  failed: "The roads around you could not be loaded.",
  sparse: "There are too few roads around you, so this is the demo city.",
} as const;

function LocationStatus() {
  const status = usePlace((s) => s.status);
  const left = usePlace(hasLeftArea);
  const { workspace } = useVoc();
  // A workspace stays in its own city, wherever the people looking at it are.
  if (workspace || (status === "live" && !left)) return null;
  const busy = status === "locating" || status === "loading";
  return (
    <div className="flex max-w-96 items-center gap-2 border bg-card px-2.5 py-1.5 text-xs text-muted-foreground">
      <p role="status">{status === "live" ? "You have left this area." : LOCATION_TEXT[status]}</p>
      {!busy && (
        <button
          type="button"
          onClick={retryLocation}
          className="shrink-0 font-medium text-foreground hover:underline"
        >
          {status === "live" ? "Move here" : "Try again"}
        </button>
      )}
    </div>
  );
}

function Attribution({ tomtom }: { tomtom: boolean }) {
  const link = "hover:text-foreground hover:underline";
  return (
    <p className="absolute right-0 bottom-0 bg-card/80 px-1.5 py-0.5 text-[10px] text-muted-foreground">
      <a className={link} href="https://openfreemap.org" target="_blank" rel="noreferrer">
        OpenFreeMap
      </a>{" "}
      <a className={link} href="https://www.openmaptiles.org" target="_blank" rel="noreferrer">
        © OpenMapTiles
      </a>{" "}
      <a className={link} href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">
        © OpenStreetMap contributors
      </a>
      {tomtom && (
        <>
          {" "}
          <a className={link} href="https://www.tomtom.com" target="_blank" rel="noreferrer">
            Traffic © TomTom
          </a>
        </>
      )}
    </p>
  );
}

function MapButton({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      className="grid size-7.5 place-items-center text-muted-foreground hover:text-foreground [&_svg]:size-3.5"
    >
      {children}
    </button>
  );
}

function HexTooltip({ hover }: { hover: Hover }) {
  const alerts = useSim((s) => s.incidents);
  const open = alerts.filter(
    (i) =>
      i.status !== "resolved" &&
      (i.cell === hover.cell ||
        i.district === hover.cell ||
        parentCell(i.district, H3_RES.metro) === hover.cell),
  ).length;
  return (
    <div
      className="pointer-events-none absolute z-10 w-46 border bg-card px-3 py-2 text-xs"
      style={{ left: hover.flip ? hover.x - 198 : hover.x + 14, top: Math.max(8, hover.y + 14) }}
    >
      <p className="text-base leading-tight font-semibold tabular-nums">
        {hover.vehicles.toLocaleString("en-US")}
      </p>
      <p className="text-muted-foreground">vehicles represented</p>
      <p className="mt-1.5 text-muted-foreground">
        {Math.round(hover.evShare * 100)}% electric, {open} open {open === 1 ? "fault" : "faults"}
      </p>
      <p className="mt-0.5 font-mono text-[11px] text-muted-foreground">{shortCell(hover.cell)}</p>
    </div>
  );
}

function MapLegend({
  level,
  trafficSource,
}: {
  level: ClusterLevel;
  trafficSource: "tomtom" | "simulated";
}) {
  return (
    <div className="absolute bottom-3 left-3 hidden flex-wrap items-center gap-x-4 gap-y-1 border bg-card px-3 py-1.5 text-[11px] text-muted-foreground sm:flex">
      <span className="flex items-center gap-1.5">
        Fewer
        <span className="flex" aria-hidden>
          {DENSITY_RAMP.map((c) => (
            <span key={c} className="h-2 w-3.5" style={{ background: c }} />
          ))}
        </span>
        more vehicles
      </span>
      {level !== "metro" && (
        <>
          <LegendLine color={COLOR.v2v} label="V2V link" />
          <LegendLine color={COLOR.v2i} label="Signal advice" dashed />
          <LegendLine color={COLOR.critical} label="Quarantined" dashed />
          <LegendLine color={ZONE_COLOR.speed_limit} label="Speed zone" dashed />
          <LegendLine color={ZONE_COLOR.low_emission} label="Low emission zone" dashed />
          <span className="flex items-center gap-1.5">
            <span aria-hidden className="size-2 rotate-45 border" style={{ borderColor: COLOR.warning }} />
            {trafficSource === "tomtom" ? "Live traffic incident" : "Traffic incident (simulated)"}
          </span>
        </>
      )}
    </div>
  );
}

function LegendLine({ color, label, dashed }: { color: string; label: string; dashed?: boolean }) {
  return (
    <span className="flex items-center gap-1.5">
      <span
        aria-hidden
        className="w-4 border-t-2"
        style={{ borderColor: color, borderStyle: dashed ? "dotted" : "solid" }}
      />
      {label}
    </span>
  );
}
