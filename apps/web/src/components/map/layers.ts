import {
  cellCenter,
  cellPolygon,
  childClusters,
  fromLatLng,
  type Geofence,
  type GeofenceKind,
  geofenceOutline,
  H3_RES,
  type H3Cluster,
  coverageMetros,
  type Hazard,
  HAZARD_RADIUS_M,
  metroClusters,
  parentCell,
  type Point,
  ROAD_INCIDENT_LABEL,
  type RoadIncident,
} from "@vehicle-monitoring/voc-core";
import { hashString } from "@vehicle-monitoring/voc-core/random";

import {
  facesSignal,
  getNetwork,
  pointOnEdge,
  type RoadNetwork,
  type RoadPoint,
  stopLineM,
} from "@/simulation/network";
import type { V2xLink, VehicleState } from "@/simulation/protocol";
import { type SignalColor, signalFor, type SignalPriority } from "@/simulation/signals";

export type View = { x: number; y: number; k: number };
export type ClusterLevel = "metro" | "district" | "street";

export const levelFor = (k: number): ClusterLevel =>
  k < 0.014 ? "metro" : k < 0.15 ? "district" : "street";
export const LEVEL_ZOOM: Record<ClusterLevel, number> = { metro: 0.0052, district: 0.06, street: 0.22 };

export const COLOR = {
  ground: "#0b1013",
  river: "#10212c",
  street: "#25323b",
  secondary: "#34454f",
  primary: "#435763",
  arterial: "#566d7b",
  v2v: "#1fa58f",
  v2i: "#7f8ff5",
  vehicle: "#d5e0e5",
  warning: "#f5a524",
  critical: "#ff5c61",
  text: "#e6edf0",
  muted: "#93a4ad",
};

/** Checked for colour-blind separation on the map ground; every zone is also named on the map. */
export const ZONE_COLOR: Record<GeofenceKind, string> = {
  speed_limit: "#c77dd6",
  low_emission: "#8fa83a",
};

/** Single-hue ramp, dark to light, for represented vehicles per hexagon. */
export const DENSITY_RAMP = ["#14222f", "#193045", "#1f3f5c", "#265075", "#2f6390", "#3b78ac"];

const path = (points: Point[], close = false) => {
  const p = new Path2D();
  points.forEach((q, i) => (i === 0 ? p.moveTo(q.x, q.y) : p.lineTo(q.x, q.y)));
  if (close) p.closePath();
  return p;
};

type HexLayer = {
  clusters: Map<string, H3Cluster>;
  buckets: { color: string; path: Path2D }[];
  outline: Path2D;
  polygons: Map<string, Path2D>;
  shapes: Map<string, Point[]>;
  colors: Map<string, string>;
  /** Cells of this layer by the district they belong to. Empty at metro level. */
  districts: Map<string, string[]>;
};
export type HexMarks = {
  alerts: Map<string, "warning" | "critical">;
  patched: Set<string>;
  hovered: string | null;
};

function hexLayer(level: ClusterLevel, clusters: H3Cluster[]): HexLayer {
  // Square root keeps the long tail of quiet cells distinguishable from each other.
  const max = Math.sqrt(Math.max(1, ...clusters.map((c) => c.vehicles)));
  const buckets = DENSITY_RAMP.map((color) => ({ color, path: new Path2D() }));
  const outline = new Path2D();
  const polygons = new Map<string, Path2D>();
  const shapes = new Map<string, Point[]>();
  const colors = new Map<string, string>();
  const districts = new Map<string, string[]>();
  for (const c of clusters) {
    const shape = cellPolygon(c.cell);
    const hex = path(shape, true);
    const i = Math.min(
      DENSITY_RAMP.length - 1,
      Math.floor((Math.sqrt(c.vehicles) / max) * DENSITY_RAMP.length),
    );
    buckets[i]!.path.addPath(hex);
    outline.addPath(hex);
    polygons.set(c.cell, hex);
    shapes.set(c.cell, shape);
    colors.set(c.cell, DENSITY_RAMP[i]!);
    if (level === "metro") continue;
    const district = level === "street" ? parentCell(c.cell, H3_RES.district) : c.cell;
    districts.set(district, [...(districts.get(district) ?? []), c.cell]);
  }
  const byCell = new Map(clusters.map((c) => [c.cell, c]));
  return { clusters: byCell, buckets, outline, polygons, shapes, colors, districts };
}

const hexCache = new Map<ClusterLevel, HexLayer>();
const zoneShapes = new Map<string, { points: Point[]; path: Path2D }>();
let baseMap: BaseMap | undefined;
let drawnNetwork: RoadNetwork | undefined;
/** Everything kept here is in local metres, so it is stale once the simulation moves. */
function dropStale() {
  const net = getNetwork();
  if (drawnNetwork === net) return net;
  drawnNetwork = net;
  hexCache.clear();
  zoneShapes.clear();
  baseMap = undefined;
  return net;
}

export function getHexLayer(level: ClusterLevel): HexLayer {
  dropStale();
  let layer = hexCache.get(level);
  if (!layer) {
    if (level === "metro") layer = hexLayer(level, metroClusters());
    else if (level === "district") layer = hexLayer(level, coverageMetros().flatMap((m) => childClusters(m)));
    else {
      // Street cells only for the districts in and around the city.
      const districts = coverageMetros().flatMap((m) => childClusters(m)).filter((d) => {
        const c = cellCenter(d.cell);
        return Math.hypot(c.x / 1.25, c.y) < 8500;
      });
      layer = hexLayer(level, districts.flatMap((d) => childClusters(d.cell)));
    }
    hexCache.set(level, layer);
  }
  return layer;
}

type BaseMap = {
  river: Path2D;
  streets: Path2D;
  roads: { color: string; width: number; path: Path2D }[];
  tunnel: Path2D;
  signals: { x: number; y: number; z: number; id: number; heading: number }[];
};
function getBaseMap(): BaseMap {
  const net = dropStale();
  if (baseMap) return baseMap;
  const streets = new Path2D();
  for (const s of net.streets) streets.addPath(path(s));
  const byClass = (cls: string) => {
    const p = new Path2D();
    for (const e of net.edges) if (e.class === cls && !e.tunnel && !e.overlay) p.addPath(path(e.points));
    return p;
  };
  baseMap = {
    river: path(net.river),
    streets,
    roads: [
      { color: COLOR.secondary, width: 16, path: byClass("secondary") },
      { color: COLOR.primary, width: 22, path: byClass("primary") },
      { color: COLOR.arterial, width: 30, path: byClass("arterial") },
    ],
    tunnel: path(net.edges[net.tunnelEdge]!.points),
    signals: net.nodes.flatMap((n) =>
      n.signal
        ? n.edges.flatMap((id) => {
            const e = net.edges[id]!;
            const dir = e.b === n.id ? 1 : -1;
            if (!facesSignal(net, e, dir)) return [];
            // Demo roads are far wider than real ones, so their stop lines sit further back.
            const p = pointOnEdge(e, e.length - (stopLineM(n) || 26), dir);
            return [{ x: p.x, y: p.y, z: p.z, id: n.id, heading: pointOnEdge(e, e.length, dir).heading }];
          })
        : [],
    ),
  };
  return baseMap;
}

/** Road widths are drawn in metres but never thinner than a visible hairline. */
const strokeWidth = (metres: number, minPx: number, k: number) => Math.max(metres, minPx / k);

export function drawWater(ctx: CanvasRenderingContext2D) {
  const map = getBaseMap();
  const net = getNetwork();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.strokeStyle = COLOR.river;
  ctx.lineWidth = net.riverWidth;
  ctx.stroke(map.river);
}

export function drawRoads(ctx: CanvasRenderingContext2D, k: number) {
  const map = getBaseMap();
  if (k > 0.03) {
    ctx.globalAlpha = Math.min(1, (k - 0.03) / 0.04);
    ctx.strokeStyle = COLOR.street;
    ctx.lineWidth = strokeWidth(8, 0.9, k);
    ctx.stroke(map.streets);
    ctx.globalAlpha = 1;
  }
  ctx.globalAlpha = k < 0.014 ? 0.35 : 1;
  for (const road of map.roads) {
    ctx.strokeStyle = road.color;
    ctx.lineWidth = strokeWidth(road.width, k < 0.014 ? 0.4 : 1.1, k);
    ctx.stroke(road.path);
  }
  if (k > 0.014) {
    ctx.strokeStyle = COLOR.arterial;
    ctx.lineWidth = strokeWidth(30, 2, k);
    ctx.lineCap = "butt";
    ctx.setLineDash([strokeWidth(40, 5, k), strokeWidth(26, 4, k)]);
    ctx.stroke(map.tunnel);
    ctx.setLineDash([]);
  }
  ctx.globalAlpha = 1;
}

export function drawHexes(
  ctx: CanvasRenderingContext2D,
  level: ClusterLevel,
  k: number,
  marks: HexMarks,
  pulse: number,
) {
  const layer = getHexLayer(level);
  ctx.globalAlpha = level === "street" ? 0.34 : 0.62;
  for (const b of layer.buckets) {
    ctx.fillStyle = b.color;
    ctx.fill(b.path);
  }
  // Two passes, a wide faint one under a thin one, read as a glow without canvas shadows.
  ctx.strokeStyle = "#4f93c9";
  ctx.globalAlpha = level === "street" ? 0.05 : 0.1;
  ctx.lineWidth = 6 / k;
  ctx.stroke(layer.outline);
  ctx.globalAlpha = level === "street" ? 0.22 : 0.42;
  ctx.lineWidth = 1 / k;
  ctx.stroke(layer.outline);

  for (const cell of marks.patched) {
    const hexes =
      level === "street"
        ? [...layer.polygons].filter(([c]) => parentCell(c, 7) === cell).map(([, p]) => p)
        : level === "district"
          ? [layer.polygons.get(cell)]
          : [];
    for (const hex of hexes) {
      if (!hex) continue;
      ctx.globalAlpha = 0.2;
      ctx.fillStyle = COLOR.v2v;
      ctx.fill(hex);
      ctx.globalAlpha = 0.9;
      ctx.strokeStyle = COLOR.v2v;
      ctx.lineWidth = (level === "street" ? 1 : 2) / k;
      ctx.stroke(hex);
    }
  }
  for (const [cell, severity] of marks.alerts) {
    const hex = layer.polygons.get(cell);
    if (!hex) continue;
    ctx.fillStyle = ctx.strokeStyle = COLOR[severity];
    ctx.globalAlpha = 0.05 + pulse * 0.07;
    ctx.fill(hex);
    ctx.globalAlpha = 0.85;
    ctx.lineWidth = 1.6 / k;
    ctx.stroke(hex);
  }
  if (marks.hovered) {
    const hex = layer.polygons.get(marks.hovered);
    if (hex) {
      ctx.globalAlpha = 1;
      ctx.strokeStyle = COLOR.text;
      ctx.lineWidth = 1.5 / k;
      ctx.stroke(hex);
    }
  }
  ctx.globalAlpha = 1;
}

const zoneShape = (zone: Geofence) => {
  dropStale();
  const key = `${zone.center}:${zone.rings}`;
  let shape = zoneShapes.get(key);
  if (!shape) {
    const points = geofenceOutline(zone);
    shape = { points, path: path(points, true) };
    zoneShapes.set(key, shape);
  }
  return shape;
};
export const zoneOutline = (zone: Geofence) => zoneShape(zone).points;

export function drawZones(ctx: CanvasRenderingContext2D, zones: readonly Geofence[], k: number) {
  for (const zone of zones) {
    const outline = zoneShape(zone).path;
    ctx.fillStyle = ctx.strokeStyle = ZONE_COLOR[zone.kind];
    ctx.globalAlpha = 0.14;
    ctx.fill(outline);
    ctx.globalAlpha = 0.95;
    ctx.lineWidth = 1.6 / k;
    ctx.setLineDash([7 / k, 4 / k]);
    ctx.stroke(outline);
  }
  ctx.setLineDash([]);
  ctx.globalAlpha = 1;
}

export function drawZoneLabels(
  ctx: CanvasRenderingContext2D,
  zones: readonly Geofence[],
  project: Project,
  k: number,
) {
  if (k < 0.045) return;
  for (const zone of zones) {
    const top = zoneOutline(zone).reduce((a, b) => (a.y > b.y ? a : b));
    const p = project(top);
    const text = zone.limitKph === null ? zone.name : `${zone.name} ${zone.limitKph}`;
    label(ctx, text, p.x - 30, p.y - 12, ZONE_COLOR[zone.kind]);
  }
}

/** Marks the corridors whose signals currently favour them. */
export function drawPriorityCorridors(
  ctx: CanvasRenderingContext2D,
  active: (corridorId: string) => boolean,
  k: number,
) {
  const net = getNetwork();
  ctx.strokeStyle = COLOR.v2i;
  ctx.globalAlpha = 0.55;
  ctx.lineWidth = strokeWidth(46, 3.5, k);
  for (const corridor of net.corridors) {
    if (!active(corridor.id)) continue;
    for (const id of corridor.edges) {
      const edge = net.edges[id]!;
      if (!edge.tunnel) ctx.stroke(path(edge.points));
    }
  }
  ctx.globalAlpha = 1;
}

const SIGNAL_COLOR: Record<SignalColor, string> = {
  green: "#3fae7a",
  yellow: COLOR.warning,
  red: "#b4494d",
};
const SIGNAL_COLORS = ["green", "yellow", "red"] as const;

export function drawSignals(
  ctx: CanvasRenderingContext2D,
  k: number,
  timeS: number,
  priority: SignalPriority,
) {
  if (k < 0.1) return;
  const net = getNetwork();
  const r = Math.max(5, 2.4 / k);
  for (const color of SIGNAL_COLORS) {
    ctx.fillStyle = SIGNAL_COLOR[color];
    ctx.beginPath();
    for (const s of getBaseMap().signals) {
      if (signalFor(net, s.id, s.heading, timeS, priority).color !== color) continue;
      ctx.moveTo(s.x + r, s.y);
      ctx.arc(s.x, s.y, r, 0, Math.PI * 2);
    }
    ctx.fill();
  }
}

export type Project = (p: RoadPoint) => Point;

/** The same lights over the 3D map, where circles have to be placed in screen space. */
export function drawSignalDots(
  ctx: CanvasRenderingContext2D,
  k: number,
  project: Project,
  timeS: number,
  priority: SignalPriority,
) {
  if (k < 0.1) return;
  const net = getNetwork();
  const r = Math.max(2.6, Math.min(6, 5 * k));
  ctx.lineWidth = 1.4;
  ctx.strokeStyle = COLOR.ground;
  for (const s of getBaseMap().signals) {
    const p = project(s);
    ctx.fillStyle = SIGNAL_COLOR[signalFor(net, s.id, s.heading, timeS, priority).color];
    ctx.globalAlpha = 0.22;
    ctx.beginPath();
    ctx.arc(p.x, p.y, r * 2.3, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.beginPath();
    ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }
}

/** Where the person looking at the map really is. */
export function drawUser(ctx: CanvasRenderingContext2D, p: Point, accuracyPx: number, pulse: number) {
  ctx.fillStyle = ctx.strokeStyle = COLOR.v2v;
  if (accuracyPx > 12) {
    ctx.globalAlpha = 0.1;
    ctx.beginPath();
    ctx.arc(p.x, p.y, accuracyPx, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 0.8 * (1 - pulse);
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.arc(p.x, p.y, 8 + pulse * 12, 0, Math.PI * 2);
  ctx.stroke();
  ctx.globalAlpha = 1;
  ctx.strokeStyle = COLOR.text;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(p.x, p.y, 6, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  label(ctx, "You", p.x + 14, p.y);
}

/** `heading` is in the world, `screenHeading` is how it looks once the map is tilted. */
export type Placed = VehicleState & { px: number; py: number; screenHeading: number };

const LINK_STYLE: Record<V2xLink["kind"], { color: string; dash: number[]; width: number; alpha: number }> = {
  v2v: { color: COLOR.v2v, dash: [], width: 1, alpha: 0.5 },
  v2v_alert: { color: COLOR.warning, dash: [7, 5], width: 1.8, alpha: 0.95 },
  v2v_quarantine: { color: COLOR.critical, dash: [3, 5], width: 1.6, alpha: 0.9 },
  v2i: { color: COLOR.v2i, dash: [2, 4], width: 1.4, alpha: 0.85 },
};

/** Arcs are drawn in screen space, bowed sideways so overlapping pairs stay readable. */
export function drawLinks(
  ctx: CanvasRenderingContext2D,
  links: V2xLink[],
  positions: Map<string, Placed>,
  project: Project,
  now: number,
) {
  for (const link of links) {
    const style = LINK_STYLE[link.kind];
    const from = positions.get(link.fromId);
    const to = link.toId ? positions.get(link.toId) : undefined;
    const a = from ? { x: from.px, y: from.py } : project(link.from);
    const b = to ? { x: to.px, y: to.py } : project(link.to);
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    if (Math.hypot(dx, dy) < 5) continue;
    ctx.strokeStyle = style.color;
    ctx.globalAlpha = style.alpha;
    ctx.lineWidth = style.width;
    ctx.setLineDash(style.dash);
    ctx.lineDashOffset = -now / 40;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.quadraticCurveTo((a.x + b.x) / 2 - dy * 0.16, (a.y + b.y) / 2 + dx * 0.16, b.x, b.y);
    ctx.stroke();
  }
  ctx.setLineDash([]);
  ctx.globalAlpha = 1;
}

const label = (
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  color: string = COLOR.text,
) => {
  ctx.font = "600 11px ui-monospace, 'Cascadia Mono', Consolas, monospace";
  const w = ctx.measureText(text).width;
  ctx.fillStyle = "rgba(11,16,19,0.88)";
  ctx.fillRect(x - 4, y - 9, w + 8, 17);
  ctx.fillStyle = color;
  ctx.textBaseline = "middle";
  ctx.fillText(text, x, y);
};

/** Outline of the area a hazard message covers. Uneven, but the same every time for one cell. */
export function hazardOutline({ kind, cell, lat, lng }: Hazard): Point[] {
  const centre = fromLatLng(lat, lng);
  const turn = (hashString(cell) % 628) / 100;
  return Array.from({ length: 16 }, (_, i) => {
    const a = (i / 16) * Math.PI * 2;
    const r = HAZARD_RADIUS_M[kind] * (1 + 0.14 * Math.sin(a * 3 + turn) + 0.08 * Math.cos(a * 2 - turn));
    return { x: centre.x + Math.cos(a) * r, y: centre.y + Math.sin(a) * r };
  });
}

/** Accidents, roadworks and the like: diamonds, so they never look like a car's hazard report. */
export function drawRoadIncidents(
  ctx: CanvasRenderingContext2D,
  incidents: RoadIncident[],
  project: Project,
  k: number,
) {
  for (const incident of incidents) {
    const p = project(fromLatLng(incident.lat, incident.lng));
    const color =
      incident.kind === "accident" || incident.kind === "closure" ? COLOR.critical : COLOR.warning;
    const size = k > 0.05 ? 9 : 6;
    ctx.fillStyle = COLOR.ground;
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.moveTo(p.x, p.y - size);
    ctx.lineTo(p.x + size, p.y);
    ctx.lineTo(p.x, p.y + size);
    ctx.lineTo(p.x - size, p.y);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = color;
    ctx.fillRect(p.x - size * 0.35, p.y - 1, size * 0.7, 2);
    if (k > 0.13) label(ctx, ROAD_INCIDENT_LABEL[incident.kind], p.x + 15, p.y, color);
  }
}

export function drawHazards(
  ctx: CanvasRenderingContext2D,
  hazards: Hazard[],
  project: Project,
  names: Record<Hazard["kind"], string>,
  k: number,
) {
  for (const h of hazards) {
    const p = project(fromLatLng(h.lat, h.lng));
    if (HAZARD_RADIUS_M[h.kind] * k > 5) {
      ctx.beginPath();
      for (const corner of hazardOutline(h)) {
        const at = project(corner);
        ctx.lineTo(at.x, at.y);
      }
      ctx.closePath();
      ctx.fillStyle = COLOR.warning;
      ctx.globalAlpha = 0.16;
      ctx.fill();
      ctx.globalAlpha = 0.8;
      ctx.strokeStyle = COLOR.warning;
      ctx.lineWidth = 1.2;
      ctx.setLineDash([5, 4]);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;
    }
    ctx.fillStyle = COLOR.ground;
    ctx.strokeStyle = COLOR.warning;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(p.x, p.y - 8);
    ctx.lineTo(p.x + 8, p.y + 6);
    ctx.lineTo(p.x - 8, p.y + 6);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = COLOR.warning;
    ctx.fillRect(p.x - 0.9, p.y - 3.5, 1.8, 5);
    ctx.fillRect(p.x - 0.9, p.y + 2.6, 1.8, 1.8);
    if (k > 0.13) label(ctx, names[h.kind], p.x + 13, p.y, COLOR.warning);
  }
}

export function drawVehicles(
  ctx: CanvasRenderingContext2D,
  vehicles: Placed[],
  selectedId: string | null,
  k: number,
  pulse: number,
) {
  const size = k < 0.014 ? 2 : Math.max(4.2, Math.min(9, 24 * k + 2.6));
  for (const v of vehicles) {
    const selected = v.id === selectedId;
    const color = v.status === "healthy" ? COLOR.vehicle : COLOR[v.status];
    if (v.status !== "healthy" && k > 0.014) {
      ctx.strokeStyle = color;
      ctx.globalAlpha = 0.75 * (1 - pulse);
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(v.px, v.py, size + 3 + pulse * 13, 0, Math.PI * 2);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
    if (v.charging) {
      ctx.fillStyle = COLOR.ground;
      ctx.strokeStyle = v.charging.limitKw < 150 && v.charging.kw > 0 ? COLOR.warning : COLOR.vehicle;
      ctx.lineWidth = 1.4;
      ctx.strokeRect(v.px - size + 1, v.py - size + 1, 2 * size - 2, 2 * size - 2);
      ctx.fillRect(v.px - size + 1, v.py - size + 1, 2 * size - 2, 2 * size - 2);
      ctx.fillStyle = ctx.strokeStyle;
      ctx.beginPath();
      ctx.moveTo(v.px + 1, v.py - size * 0.6);
      ctx.lineTo(v.px - size * 0.45, v.py + 0.8);
      ctx.lineTo(v.px + size * 0.45, v.py - 0.4);
      ctx.lineTo(v.px - 1, v.py + size * 0.6);
      ctx.stroke();
    } else {
      ctx.save();
      ctx.translate(v.px, v.py);
      ctx.rotate(-v.screenHeading);
      ctx.beginPath();
      ctx.moveTo(size, 0);
      ctx.lineTo(-size * 0.75, size * 0.68);
      ctx.lineTo(-size * 0.4, 0);
      ctx.lineTo(-size * 0.75, -size * 0.68);
      ctx.closePath();
      ctx.lineWidth = 2;
      ctx.strokeStyle = COLOR.ground;
      ctx.stroke();
      ctx.globalAlpha = v.inTunnel ? 0.6 : 1;
      ctx.fillStyle = color;
      ctx.fill();
      ctx.restore();
      ctx.globalAlpha = 1;
    }
    if (selected) {
      ctx.strokeStyle = COLOR.text;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(v.px, v.py, size + 5, 0, Math.PI * 2);
      ctx.stroke();
    }
  }
  if (k > 0.014)
    for (const v of vehicles) {
      const selected = v.id === selectedId;
      if (!selected && v.status === "healthy") continue;
      const text = v.inTunnel ? `${v.id} offline, ${v.bufferedRecords} buffered` : v.id;
      label(ctx, text, v.px + size + 10, v.py, selected ? COLOR.text : COLOR[v.status as "warning"]);
    }
}
