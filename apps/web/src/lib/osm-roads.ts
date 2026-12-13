import { type LatLng, projectFrom } from "@vehicle-monitoring/voc-core";

import type { RoadNetwork } from "@/simulation/network";
import { buildOsmNetwork, type OsmElement } from "@/simulation/osm-network";

/** Public Overpass instances, tried in order. They are free, slow at times and need no key. */
const ENDPOINTS = [
  "https://overpass-api.de/api/interpreter",
  "https://overpass.private.coffee/api/interpreter",
];
const HEDGE_MS = 8000;
const RETRY_MS = 4000;
const CACHE = "voc-osm-roads-v1";
const CACHE_DAYS = 14;

/** Main roads are enough in a city. Quiet areas need a wider search and every street. */
const SEARCHES = [
  { halfSizeM: 3000, roads: "motorway|trunk|primary|secondary|tertiary" },
  { halfSizeM: 5000, roads: "motorway|trunk|primary|secondary|tertiary|unclassified|residential" },
];

const LEFT_HAND =
  /^(Asia\/(Kolkata|Calcutta|Colombo|Dhaka|Karachi|Kathmandu|Katmandu|Thimphu|Tokyo|Bangkok|Singapore|Kuala_Lumpur|Jakarta|Makassar|Hong_Kong|Macau|Brunei|Nicosia)|Europe\/(London|Dublin|Malta|Jersey|Guernsey|Isle_of_Man)|Australia\/|Pacific\/(Auckland|Chatham|Fiji)|Indian\/(Mauritius|Maldives)|Africa\/(Johannesburg|Nairobi|Kampala|Dar_es_Salaam|Harare|Lusaka|Gaborone|Maputo|Windhoek|Blantyre|Mbabane|Maseru)|America\/(Jamaica|Barbados|Port_of_Spain|Guyana))/;
const driveOnLeft = () => LEFT_HAND.test(Intl.DateTimeFormat().resolvedOptions().timeZone);

/** About a kilometre. Only this rounded point is ever sent out, never where the user is. */
const GRID_DEG = 0.01;
export const anchorFor = ({ lat, lng }: LatLng): LatLng => ({
  lat: Math.round(lat / GRID_DEG) * GRID_DEG,
  lng: Math.round(lng / GRID_DEG) * GRID_DEG,
});

function overpassQuery({ lat, lng }: LatLng, { halfSizeM, roads }: (typeof SEARCHES)[number]) {
  const dLat = halfSizeM / 111_195;
  const dLng = dLat / Math.cos((lat * Math.PI) / 180);
  const box = [lat - dLat, lng - dLng, lat + dLat, lng + dLng].map((v) => v.toFixed(4)).join(",");
  return `[out:json][timeout:40];way[highway~"^(${roads})(_link)?$"](${box})->.r;.r out body geom;node(w.r)[highway=traffic_signals];out skel;`;
}

/** The first server that answers wins. The next one is only asked when the one before is slow. */
async function askOverpass(query: string): Promise<string> {
  const finished = new AbortController();
  const signal = AbortSignal.any([finished.signal, AbortSignal.timeout(60_000)]);
  const ask = async (endpoint: string, i: number) => {
    await new Promise((resolve) => setTimeout(resolve, i * HEDGE_MS));
    let response: Response;
    for (let attempt = 1; ; attempt++) {
      response = await fetch(endpoint, {
        method: "POST",
        body: new URLSearchParams({ data: query }),
        signal,
      });
      // Busy servers answer 429, 502 or 504 for a moment, then recover.
      if (attempt === 3 || ![429, 502, 503, 504].includes(response.status)) break;
      await new Promise((resolve) => setTimeout(resolve, attempt * RETRY_MS));
    }
    if (!response.ok) throw new Error(`Overpass answered ${response.status}`);
    const text = await response.text();
    // Overpass also answers 200 with an error page, or with part of the roads and a remark.
    const { remark } = JSON.parse(text) as { remark?: string };
    if (remark?.includes("error")) throw new Error(remark);
    return text;
  };
  try {
    return await Promise.any(ENDPOINTS.map(ask));
  } finally {
    finished.abort();
  }
}

/** The browser cache holds each area for two weeks, so a reload does not ask again. */
async function fetchRoads(query: string): Promise<OsmElement[]> {
  const cache = await globalThis.caches?.open(CACHE).catch(() => undefined);
  const key = `/osm-roads?${new URLSearchParams({ query })}`;
  const hit = await cache?.match(key);
  if (hit && Date.now() - Number(hit.headers.get("x-saved-at")) < CACHE_DAYS * 86_400_000)
    return ((await hit.json()) as { elements: OsmElement[] }).elements;

  const text = await askOverpass(query);
  await cache
    ?.put(key, new Response(text, { headers: { "x-saved-at": String(Date.now()) } }))
    .catch(() => undefined);
  return (JSON.parse(text) as { elements: OsmElement[] }).elements;
}

/** Null when there are too few roads around here to run the fleet on. */
export async function loadRoads(anchor: LatLng, user: LatLng): Promise<RoadNetwork | null> {
  for (const search of SEARCHES) {
    const elements = await fetchRoads(overpassQuery(anchor, search));
    const project = projectFrom(anchor);
    const network = buildOsmNetwork(elements, {
      project,
      halfSizeM: search.halfSizeM,
      focus: project(user.lat, user.lng),
      driveOnLeft: driveOnLeft(),
    });
    if (network) return network;
  }
  return null;
}
