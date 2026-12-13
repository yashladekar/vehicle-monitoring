import type { LatLng, RoadIncident, RoadIncidentKind } from "@vehicle-monitoring/voc-core";
import { z } from "zod";

/** Half the side of the area asked for: about what the map loads around the user. */
const REACH_KM = 5;
const CACHE_MS = 2 * 60_000;
const TIMEOUT_MS = 5000;
/**
 * Anyone can call the query, and each area costs one request from the key's allowance. This caps
 * what one server instance spends.
 */
const MAX_REQUESTS_PER_MINUTE = 20;
const MAX_AREAS = 200;
const MAX_INCIDENTS = 40;

/** TomTom's iconCategory numbers. Weather that is not on the road itself is left out. */
const KIND: Partial<Record<number, RoadIncidentKind>> = {
  1: "accident",
  3: "hazard",
  5: "hazard",
  6: "jam",
  7: "lane_closure",
  8: "closure",
  9: "roadworks",
  11: "flooding",
  14: "breakdown",
};

const position = z.tuple([z.number().min(-180).max(180), z.number().min(-90).max(90)]).rest(z.number());
const incidentSchema = z.object({
  geometry: z.discriminatedUnion("type", [
    z.object({ type: z.literal("Point"), coordinates: position }),
    z.object({ type: z.literal("LineString"), coordinates: z.array(position).min(1) }),
  ]),
  properties: z.object({
    id: z.string(),
    iconCategory: z.number(),
    events: z.array(z.object({ description: z.string() })).nullish(),
    from: z.string().nullish(),
    to: z.string().nullish(),
    delay: z.number().nullish(),
    roadNumbers: z.array(z.string()).nullish(),
  }),
});
const responseSchema = z.object({ incidents: z.array(z.unknown()) });

const FIELDS =
  "{incidents{geometry{type,coordinates},properties{id,iconCategory,events{description},from,to,delay,roadNumbers}}}";

function toIncident(raw: unknown): RoadIncident[] {
  const parsed = incidentSchema.safeParse(raw);
  if (!parsed.success) return [];
  const { geometry, properties: p } = parsed.data;
  const kind = KIND[p.iconCategory];
  if (!kind) return [];
  const [lng, lat] =
    geometry.type === "Point"
      ? geometry.coordinates
      : geometry.coordinates[Math.floor(geometry.coordinates.length / 2)]!;
  const where = p.from && p.to && p.from !== p.to ? `${p.from} to ${p.to}` : (p.from ?? null);
  return [
    {
      id: p.id.slice(0, 120),
      kind,
      description: [p.events?.[0]?.description, where].filter(Boolean).join(", ").slice(0, 160),
      road: p.roadNumbers?.[0] ?? null,
      delayMin: p.delay ? Math.round(p.delay / 60) : null,
      lat,
      lng,
      source: "tomtom",
    },
  ];
}

const cache = new Map<string, { at: number; incidents: Promise<RoadIncident[]> }>();
let recent: number[] = [];

async function askTomTom(key: string, { lat, lng }: LatLng, request: typeof fetch) {
  const dLat = REACH_KM / 111.195;
  const dLng = dLat / Math.max(0.1, Math.cos((lat * Math.PI) / 180));
  const url = new URL("https://api.tomtom.com/traffic/services/5/incidentDetails");
  url.search = new URLSearchParams({
    key,
    bbox: [lng - dLng, lat - dLat, lng + dLng, lat + dLat].map((v) => v.toFixed(4)).join(","),
    fields: FIELDS,
    language: "en-GB",
    timeValidityFilter: "present",
  }).toString();
  const response = await request(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  // The address holds the key, so it must never end up in an error or a log.
  if (!response.ok) throw new Error(`TomTom answered ${response.status}`);
  const { incidents } = responseSchema.parse(await response.json());
  return incidents.flatMap(toIncident).slice(0, MAX_INCIDENTS);
}

/** Real incidents around a point, rounded to about a kilometre. Throws when there are none to be had. */
export function liveIncidents(
  key: string,
  centre: LatLng,
  { now = Date.now(), request = fetch }: { now?: number; request?: typeof fetch } = {},
): Promise<RoadIncident[]> {
  const area = { lat: Number(centre.lat.toFixed(2)), lng: Number(centre.lng.toFixed(2)) };
  const id = `${area.lat},${area.lng}`;
  const known = cache.get(id);
  if (known && now - known.at < CACHE_MS) return known.incidents;

  recent = recent.filter((t) => now - t < 60_000);
  if (recent.length >= MAX_REQUESTS_PER_MINUTE)
    return Promise.reject(new Error("Too many traffic requests this minute"));
  recent.push(now);
  if (cache.size >= MAX_AREAS) cache.clear();
  // A failure is kept as well, so a broken key is not retried on every page view.
  const incidents = askTomTom(key, area, request);
  cache.set(id, { at: now, incidents });
  return incidents;
}
