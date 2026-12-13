import { fromLatLng, type Geofence, type Point, toLatLng } from "@vehicle-monitoring/voc-core";
import type { FeatureCollection, Feature as GeoFeature, GeoJsonProperties, Geometry } from "geojson";
import {
  type DataDrivenPropertyValueSpecification,
  type ExpressionSpecification,
  type GeoJSONSource,
  type LayerSpecification,
  Map as MapLibre,
  setWorkerUrl,
  type StyleSpecification,
} from "maplibre-gl";

import { getNetwork, type RoadPoint } from "@/simulation/network";

import {
  type ClusterLevel,
  COLOR,
  getHexLayer,
  type HexMarks,
  type View,
  ZONE_COLOR,
  zoneOutline,
} from "./layers";

const TILES = "https://tiles.openfreemap.org";
const LEVELS: ClusterLevel[] = ["metro", "district", "street"];
const FONT = ["Noto Sans Regular"];
const EARTH_M = 40_075_016.7;

type Feature = GeoFeature<Geometry>;
const collection = (features: Feature[]): FeatureCollection => ({
  type: "FeatureCollection",
  features,
});
const lngLat = (p: Point): [number, number] => {
  const [lat, lng] = toLatLng(p);
  return [lng, lat];
};
const polygon = (points: Point[], properties: GeoJsonProperties): Feature => ({
  type: "Feature",
  properties,
  geometry: { type: "Polygon", coordinates: [[...points, points[0]!].map(lngLat)] },
});
const line = (points: Point[], properties: GeoJsonProperties = {}): Feature => ({
  type: "Feature",
  properties,
  geometry: { type: "LineString", coordinates: points.map(lngLat) },
});

/** Widths in metres, but never thinner than a visible hairline when zoomed out. */
const width = (metres: number, minPx: number): DataDrivenPropertyValueSpecification<number> => [
  "interpolate",
  ["exponential", 2],
  ["zoom"],
  12,
  minPx,
  14,
  Math.max(minPx, metres * 0.2),
  19,
  metres * 6.5,
];

const ROADS = [
  { id: "minor", classes: ["minor", "service", "track"], color: COLOR.street, metres: 6, minPx: 0.5 },
  { id: "tertiary", classes: ["tertiary"], color: COLOR.secondary, metres: 8, minPx: 0.9 },
  { id: "primary", classes: ["primary", "secondary"], color: COLOR.primary, metres: 10, minPx: 1.1 },
  { id: "motorway", classes: ["motorway", "trunk"], color: COLOR.arterial, metres: 13, minPx: 1.4 },
];

const NAME: ExpressionSpecification = [
  "coalesce",
  ["get", "name:en"],
  ["get", "name:latin"],
  ["get", "name"],
];

/** Drivable area, where raised roads are drawn as solid decks up close. */
const REACH_M = 3000;
const DECK_ZOOM = 14;
const DECK_COLOR = { arterial: COLOR.arterial, primary: COLOR.primary, secondary: COLOR.secondary };
const DECK_WIDTH_M = { arterial: 13, primary: 10, secondary: 8 };

/** Raised roads as slabs, cut short enough that ramps look smooth. */
function deckFeatures(): Feature[] {
  return (getNetwork().decks ?? []).flatMap((deck) => {
    const half = DECK_WIDTH_M[deck.class] / 2;
    return deck.points.slice(1).flatMap((q, i) => {
      const p = deck.points[i]!;
      const from = p.z ?? 0;
      const to = q.z ?? 0;
      const length = Math.hypot(q.x - p.x, q.y - p.y);
      if (length < 0.1 || Math.max(from, to) < 0.3) return [];
      const steps = Math.max(1, Math.ceil(Math.abs(to - from) / 0.4));
      const ux = (q.x - p.x) / length;
      const uy = (q.y - p.y) / length;
      // Slabs overlap a little, which closes the gaps on the outside of curves.
      const along = (s: number, side: number): Point => ({
        x: p.x + ux * s - uy * side,
        y: p.y + uy * s + ux * side,
      });
      return Array.from({ length: steps }, (_, n) => {
        const start = (length * n) / steps - 0.6;
        const end = (length * (n + 1)) / steps + 0.6;
        const z = from + ((to - from) * (n + 0.5)) / steps;
        return polygon([along(start, half), along(end, half), along(end, -half), along(start, -half)], {
          color: DECK_COLOR[deck.class],
          top: z,
          base: Math.max(0, z - 1.2),
        });
      });
    });
  });
}

function roadLayers(): LayerSpecification[] {
  const base = { type: "line", source: "osm", "source-layer": "transportation" } as const;
  const isClass = (classes: string[]): ExpressionSpecification => [
    "match",
    ["get", "class"],
    classes,
    true,
    false,
  ];
  const brunnel = (value: string): ExpressionSpecification => ["==", ["get", "brunnel"], value];
  const round = { "line-cap": "round", "line-join": "round" } as const;
  const surface = ROADS.map(
    ({ id, classes, color, metres, minPx }): LayerSpecification => ({
      ...base,
      id: `road-${id}`,
      minzoom: id === "minor" ? 12 : 4,
      filter: ["all", isClass(classes), ["!", ["has", "brunnel"]]],
      layout: round,
      paint: { "line-color": color, "line-width": width(metres, minPx) },
    }),
  );
  const tunnels: LayerSpecification = {
    ...base,
    id: "road-tunnel",
    filter: ["all", isClass(ROADS.flatMap((r) => r.classes)), brunnel("tunnel")],
    paint: {
      "line-color": COLOR.secondary,
      "line-width": width(8, 0.9),
      "line-dasharray": [2, 1.4],
    },
  };
  const corner = (x: number, y: number) => ({ x: x * REACH_M, y: y * REACH_M });
  const area = polygon([corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)], {}).geometry;
  // Up close the solid decks take over, except on minor roads and outside the drivable area.
  const flatDeck = [
    "any",
    ["<", ["zoom"], DECK_ZOOM],
    ["!", ["within", area]],
  ] as unknown as ExpressionSpecification;
  // Every deck casts its shadow before any deck is drawn, so stacked ramps stay readable.
  const part = (
    name: string,
    paint: (road: (typeof ROADS)[number]) => Record<string, unknown>,
  ): LayerSpecification[] =>
    ROADS.map(
      (road) =>
        ({
          ...base,
          id: `bridge-${name}-${road.id}`,
          minzoom: 11,
          filter:
            name === "shadow" || road.id === "minor"
              ? ["all", isClass(road.classes), brunnel("bridge")]
              : ["all", isClass(road.classes), brunnel("bridge"), flatDeck],
          layout: { "line-cap": "butt", "line-join": "round", "line-sort-key": ["coalesce", ["get", "layer"], 1] },
          paint: paint(road),
        }) as LayerSpecification,
    );
  return [
    tunnels,
    ...surface,
    ...part("shadow", ({ metres, minPx }) => ({
      "line-color": "#000000",
      "line-opacity": 0.55,
      "line-blur": ["interpolate", ["linear"], ["zoom"], 12, 1, 17, 8],
      "line-translate": ["interpolate", ["linear"], ["zoom"], 12, ["literal", [1, 2]], 17, ["literal", [7, 12]]],
      "line-width": width(metres + 8, minPx + 3),
    })),
    ...part("casing", ({ metres, minPx }) => ({
      "line-color": COLOR.muted,
      "line-width": width(metres + 3.5, minPx + 1.4),
    })),
    ...part("deck", ({ metres, minPx, color }) => ({
      "line-color": color,
      "line-width": width(metres, minPx),
    })),
  ];
}

function mapStyle(): StyleSpecification {
  const net = getNetwork();
  const empty = { type: "geojson", data: collection([]) } as const;
  const hexes = Object.fromEntries(
    LEVELS.map((level) => {
      const layer = getHexLayer(level);
      const features = [...layer.shapes].map(([cell, points]) =>
        polygon(points, { color: layer.colors.get(cell) }),
      );
      return [`hex-${level}`, { type: "geojson", data: collection(features) } as const];
    }),
  );
  const overlay = net.edges[net.tunnelEdge]!;
  return {
    version: 8,
    glyphs: `${TILES}/fonts/{fontstack}/{range}.pbf`,
    sources: {
      osm: { type: "vector", url: `${TILES}/planet` },
      ...hexes,
      marks: empty,
      zones: empty,
      corridors: empty,
      decks: { type: "geojson", data: collection(deckFeatures()) },
      "dead-zone": { type: "geojson", data: collection([line(overlay.points)]) },
    },
    layers: [
      { id: "ground", type: "background", paint: { "background-color": COLOR.ground } },
      {
        id: "water",
        type: "fill",
        source: "osm",
        "source-layer": "water",
        filter: ["!=", ["get", "brunnel"], "tunnel"],
        paint: { "fill-color": COLOR.river },
      },
      {
        id: "waterway",
        type: "line",
        source: "osm",
        "source-layer": "waterway",
        paint: { "line-color": COLOR.river, "line-width": width(10, 1) },
      },
      ...LEVELS.map(
        (level): LayerSpecification => ({
          id: `hex-fill-${level}`,
          type: "fill",
          source: `hex-${level}`,
          layout: { visibility: "none" },
          paint: {
            "fill-color": ["get", "color"],
            "fill-opacity": level === "street" ? 0.3 : 0.55,
            "fill-antialias": false,
          },
        }),
      ),
      {
        id: "marks-fill",
        type: "fill",
        source: "marks",
        filter: ["!=", ["get", "kind"], "hovered"],
        paint: {
          "fill-color": ["get", "color"],
          "fill-opacity": ["match", ["get", "kind"], "patched", 0.2, 0.1],
        },
      },
      {
        id: "zones-fill",
        type: "fill",
        source: "zones",
        paint: { "fill-color": ["get", "color"], "fill-opacity": 0.14 },
      },
      {
        id: "corridors",
        type: "line",
        source: "corridors",
        layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": COLOR.v2i, "line-opacity": 0.55, "line-width": width(26, 4) },
      },
      ...roadLayers(),
      {
        id: "dead-zone",
        type: "line",
        source: "dead-zone",
        minzoom: 11,
        paint: {
          "line-color": COLOR.ground,
          "line-width": width(5, 1.2),
          "line-dasharray": [3, 2],
        },
      },
      {
        id: "decks",
        type: "fill-extrusion",
        source: "decks",
        minzoom: DECK_ZOOM,
        paint: {
          "fill-extrusion-color": ["get", "color"],
          "fill-extrusion-height": ["get", "top"],
          "fill-extrusion-base": ["get", "base"],
        },
      },
      {
        id: "buildings",
        type: "fill-extrusion",
        source: "osm",
        "source-layer": "building",
        minzoom: 13.5,
        filter: ["!=", ["get", "hide_3d"], true],
        paint: {
          "fill-extrusion-color": [
            "interpolate",
            ["linear"],
            ["coalesce", ["get", "render_height"], 6],
            0,
            "#18242c",
            40,
            "#22323c",
            120,
            COLOR.secondary,
          ],
          "fill-extrusion-height": ["coalesce", ["get", "render_height"], 6],
          "fill-extrusion-base": ["coalesce", ["get", "render_min_height"], 0],
          "fill-extrusion-opacity": 0.7,
        },
      },
      // Outlines go over the buildings, so clusters, faults and zones are never hidden by them.
      ...LEVELS.map(
        (level): LayerSpecification => ({
          id: `hex-line-${level}`,
          type: "line",
          source: `hex-${level}`,
          layout: { visibility: "none" },
          paint: {
            "line-color": "#4f93c9",
            "line-opacity": level === "street" ? 0.16 : 0.38,
            "line-width": 1,
          },
        }),
      ),
      {
        id: "marks-line",
        type: "line",
        source: "marks",
        paint: { "line-color": ["get", "color"], "line-opacity": 0.85, "line-width": 1.6 },
      },
      {
        id: "zones-line",
        type: "line",
        source: "zones",
        paint: {
          "line-color": ["get", "color"],
          "line-opacity": 0.95,
          "line-width": 1.6,
          "line-dasharray": [4.4, 2.5],
        },
      },
      {
        id: "road-names",
        type: "symbol",
        source: "osm",
        "source-layer": "transportation_name",
        minzoom: 13.5,
        layout: {
          "symbol-placement": "line",
          "symbol-spacing": 380,
          "text-field": NAME,
          "text-font": FONT,
          "text-size": 11,
        },
        paint: {
          "text-color": COLOR.muted,
          "text-opacity": 0.75,
          "text-halo-color": COLOR.ground,
          "text-halo-width": 1.4,
        },
      },
      {
        id: "place-names",
        type: "symbol",
        source: "osm",
        "source-layer": "place",
        filter: [
          "match",
          ["get", "class"],
          ["city", "town", "suburb", "village"],
          true,
          false,
        ],
        layout: {
          "text-field": NAME,
          "text-font": FONT,
          "text-size": ["match", ["get", "class"], "city", 15, "town", 13, 12],
          "text-max-width": 8,
        },
        paint: {
          "text-color": COLOR.muted,
          "text-halo-color": COLOR.ground,
          "text-halo-width": 1.6,
        },
      },
    ],
  };
}

export type Basemap = ReturnType<typeof createBasemap>;

/**
 * Real streets and buildings in the map's own colours. The caller owns the camera and draws cars,
 * links and labels on a canvas above this, so it only ever follows. Throws without WebGL.
 */
export function createBasemap(container: HTMLElement, onReady: () => void) {
  setWorkerUrl("/maplibre/maplibre-gl-worker.mjs");
  const map = new MapLibre({
    container,
    style: mapStyle(),
    interactive: false,
    attributionControl: false,
    fadeDuration: 0,
    maxPitch: 60,
    pixelRatio: Math.min(2, devicePixelRatio),
    renderWorldCopies: false,
  });
  map.once("load", onReady);

  const sent = new Map<string, string>();
  /** Uploads a source only when what it shows has changed. */
  const update = (source: string, signature: string, features: () => Feature[]) => {
    if (sent.get(source) === signature) return;
    sent.set(source, signature);
    map.getSource<GeoJSONSource>(source)?.setData(collection(features()));
  };

  let camera = "";
  let moved = false;
  let tilt = { pitch: 0, view: { x: 0, y: 0, k: 1 } as View };
  let shown: ClusterLevel | null = null;

  return {
    /** Moves the camera. Nothing is drawn until `render`. */
    follow(view: View, pitch: number) {
      tilt = { pitch, view: { ...view } };
      const key = `${view.x},${view.y},${view.k},${pitch}`;
      if (key === camera) return;
      camera = key;
      moved = true;
      const center = lngLat(view);
      const scale = EARTH_M * Math.cos((center[1] * Math.PI) / 180);
      map.jumpTo({ center, zoom: Math.log2((view.k * scale) / 512), pitch });
    },
    /** Draws at once after a move, so the streets stay in step with the cars above them. */
    render() {
      if (moved) map.redraw();
      moved = false;
    },
    resize: () => {
      map.resize();
      camera = "";
    },
    project(p: RoadPoint): Point {
      // Tilted, the ground behind the camera would be mirrored back onto the screen.
      const { view, pitch } = tilt;
      const cameraDistance = 1.5 * container.clientHeight;
      const tiltRad = (pitch * Math.PI) / 180;
      const towardsCamera = (view.y - p.y) * view.k * Math.sin(tiltRad);
      if (towardsCamera > cameraDistance * 0.95) return { x: -1e4, y: 1e4 };
      const { x, y } = map.project(lngLat(p));
      if (!p.z) return { x, y };
      // MapLibre only projects the ground, so height is added with the same camera geometry.
      const height = p.z * view.k;
      const depth = cameraDistance - towardsCamera;
      const raised = depth - height * Math.cos(tiltRad);
      const cx = container.clientWidth / 2;
      const cy = container.clientHeight / 2;
      return {
        x: cx + ((x - cx) * depth) / raised,
        y: cy + ((y - cy) * depth - cameraDistance * height * Math.sin(tiltRad)) / raised,
      };
    },
    unproject(p: Point): Point {
      const { lat, lng } = map.unproject([p.x, p.y]);
      return fromLatLng(lat, lng);
    },
    showLevel(level: ClusterLevel) {
      if (shown === level) return;
      shown = level;
      for (const l of LEVELS)
        for (const layer of [`hex-fill-${l}`, `hex-line-${l}`])
          map.setLayoutProperty(layer, "visibility", l === level ? "visible" : "none");
    },
    setMarks(level: ClusterLevel, { alerts, patched, hovered }: HexMarks) {
      const signature = `${level}|${[...alerts].join()}|${[...patched].join()}|${hovered}`;
      update("marks", signature, () => {
        const { shapes, districts } = getHexLayer(level);
        const mark = (cell: string, kind: string, color: string) => {
          const points = shapes.get(cell);
          return points ? [polygon(points, { kind, color })] : [];
        };
        return [
          ...[...patched].flatMap((district) =>
            (districts.get(district) ?? []).flatMap((cell) => mark(cell, "patched", COLOR.v2v)),
          ),
          ...[...alerts].flatMap(([cell, severity]) => mark(cell, "alert", COLOR[severity])),
          ...(hovered ? mark(hovered, "hovered", COLOR.text) : []),
        ];
      });
    },
    setZones(zones: readonly Geofence[]) {
      const signature = zones.map((z) => `${z.center}:${z.rings}:${z.kind}`).join();
      update("zones", signature, () =>
        zones.map((z) => polygon(zoneOutline(z), { color: ZONE_COLOR[z.kind] })),
      );
    },
    setPriorityCorridors(active: (id: string) => boolean) {
      const { corridors, edges } = getNetwork();
      const on = corridors.filter((c) => active(c.id));
      update("corridors", on.map((c) => c.id).join(), () =>
        on.flatMap((c) => c.edges.map((id) => line(edges[id]!.points))),
      );
    },
    destroy: () => map.remove(),
  };
}
