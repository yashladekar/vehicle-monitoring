import {
  cellCenter,
  cellPolygon,
  childClusters,
  fromLatLng,
  type Geofence,
  type GeofenceKind,
  geofenceOutline,
  type H3Cluster,
  type Hazard,
  HOME_METRO,
  metroClusters,
  parentCell,
  type Point,
} from "@vehicle-monitoring/voc-core";

import { getNetwork, pointOnEdge } from "@/simulation/network";
import type { V2xLink, VehicleState } from "@/simulation/protocol";
import { signalFor, type SignalPriority } from "@/simulation/signals";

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
};

function hexLayer(clusters: H3Cluster[]): HexLayer {
  // Square root keeps the long tail of quiet cells distinguishable from each other.
  const max = Math.sqrt(Math.max(1, ...clusters.map((c) => c.vehicles)));
  const buckets = DENSITY_RAMP.map((color) => ({ color, path: new Path2D() }));
  const outline = new Path2D();
  const polygons = new Map<string, Path2D>();
  for (const c of clusters) {
    const hex = path(cellPolygon(c.cell), true);
    const i = Math.min(
      DENSITY_RAMP.length - 1,
      Math.floor((Math.sqrt(c.vehicles) / max) * DENSITY_RAMP.length),
    );
    buckets[i]!.path.addPath(hex);
    outline.addPath(hex);
    polygons.set(c.cell, hex);
  }
  return { clusters: new Map(clusters.map((c) => [c.cell, c])), buckets, outline, polygons };
}

const hexCache = new Map<ClusterLevel, HexLayer>();
export function getHexLayer(level: ClusterLevel): HexLayer {
  let layer = hexCache.get(level);
  if (!layer) {
    if (level === "metro") layer = hexLayer(metroClusters());
    else if (level === "district") layer = hexLayer(childClusters(HOME_METRO));
    else {
      // Street cells only for the districts in and around the city.
      const districts = childClusters(HOME_METRO).filter((d) => {
        const c = cellCenter(d.cell);
        return Math.hypot(c.x / 1.25, c.y) < 8500;
      });
      layer = hexLayer(districts.flatMap((d) => childClusters(d.cell)));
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
  signals: { x: number; y: number; id: number; heading: number }[];
};
let baseMap: BaseMap | undefined;
function getBaseMap(): BaseMap {
  if (baseMap) return baseMap;
  const net = getNetwork();
  const streets = new Path2D();
  for (const s of net.streets) streets.addPath(path(s));
  const byClass = (cls: string) => {
    const p = new Path2D();
    for (const e of net.edges) if (e.class === cls && !e.tunnel) p.addPath(path(e.points));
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
        ? n.edges.map((id) => {
            const e = net.edges[id]!;
            const dir = e.b === n.id ? 1 : -1;
            const p = pointOnEdge(e, e.length - 26, dir);
            return { x: p.x, y: p.y, id: n.id, heading: pointOnEdge(e, e.length, dir).heading };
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
  marks: { alerts: Map<string, "warning" | "critical">; patched: Set<string>; hovered: string | null },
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

const zonePaths = new Map<string, Path2D>();
const zonePath = (zone: Geofence) => {
  const key = `${zone.center}:${zone.rings}`;
  let outline = zonePaths.get(key);
  if (!outline) {
    outline = path(geofenceOutline(zone), true);
    zonePaths.set(key, outline);
  }
  return outline;
};

export function drawZones(ctx: CanvasRenderingContext2D, zones: readonly Geofence[], k: number) {
  for (const zone of zones) {
    const outline = zonePath(zone);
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
    const top = geofenceOutline(zone).reduce((a, b) => (a.y > b.y ? a : b));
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

export function drawSignals(
  ctx: CanvasRenderingContext2D,
  k: number,
  timeS: number,
  priority: SignalPriority,
) {
  if (k < 0.1) return;
  const net = getNetwork();
  const r = Math.max(5, 2.4 / k);
  for (const green of [true, false]) {
    ctx.fillStyle = green ? "#3fae7a" : "#b4494d";
    ctx.beginPath();
    for (const s of getBaseMap().signals) {
      if (signalFor(net, s.id, s.heading, timeS, priority).green !== green) continue;
      ctx.moveTo(s.x + r, s.y);
      ctx.arc(s.x, s.y, r, 0, Math.PI * 2);
    }
    ctx.fill();
  }
}

export type Placed = VehicleState & { px: number; py: number };
export type Project = (p: Point) => Point;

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

export function drawHazards(
  ctx: CanvasRenderingContext2D,
  hazards: Hazard[],
  project: Project,
  names: Record<Hazard["kind"], string>,
  k: number,
) {
  for (const h of hazards) {
    const p = project(fromLatLng(h.lat, h.lng));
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
      ctx.rotate(-v.heading);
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
