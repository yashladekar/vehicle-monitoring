import { type LatLng, projectFrom } from "@vehicle-monitoring/voc-core";

import type { RoadNetwork } from "@/simulation/network";
import { buildOsmNetwork, type OsmElement } from "@/simulation/osm-network";

/**
 * Overpass servers that allow apps to use them. They are free, need no key and can be slow.
 * Do not add overpass-api.de: it is meant for OpenStreetMap mappers and has banned this app.
 *
 * This one has a separate database per continent and answers with nothing outside of it. The boxes
 * ([south, west, north, east]) are generous, so places near a border are in more than one.
 */
const REGIONAL = "https://ovp.dresel.systems";
const REGIONS: { path: string; boxes: [number, number, number, number][] }[] = [
  { path: "api", boxes: [[34, -32, 82, 70]] },
  { path: "api-na", boxes: [[14, -180, 84, -12]] },
  { path: "api-ca", boxes: [[7, -93, 28, -59]] },
  { path: "api-sa", boxes: [[-57, -93, 14, -33]] },
  { path: "api-af", boxes: [[-36, -26, 38, 64]] },
  { path: "api-as", boxes: [[-11, 25, 82, 180]] },
  { path: "api-oc", boxes: [[-56, 110, 29, 180], [-56, -180, 29, -105]] },
];
const WORLDWIDE = "https://overpass.private.coffee/api/interpreter";

export const serversFor = ({ lat, lng }: LatLng): string[] => [
  ...REGIONS.filter(({ boxes }) =>
    boxes.some(([s, w, n, e]) => lat >= s && lat <= n && lng >= w && lng <= e),
  ).map(({ path }) => `${REGIONAL}/${path}/interpreter`),
  WORLDWIDE,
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

class NoRoads extends Error {}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function ask(server: string, query: string, signal: AbortSignal): Promise<OsmElement[]> {
  let response: Response;
  for (let attempt = 1; ; attempt++) {
    response = await fetch(server, {
      method: "POST",
      body: new URLSearchParams({ data: query }),
      signal,
    });
    // Busy servers answer 429, 502 or 504 for a moment, then recover.
    if (attempt === 3 || ![429, 502, 503, 504].includes(response.status)) break;
    await wait(attempt * RETRY_MS);
  }
  if (!response.ok) throw new Error(`${server} answered ${response.status}`);
  // Servers also answer 200 with an error page, or with part of the roads and a remark.
  const answer = (await response.json()) as { elements?: OsmElement[]; remark?: string };
  if (answer.remark?.includes("error")) throw new Error(answer.remark);
  if (!answer.elements) throw new Error(`${server} answered without roads`);
  if (!answer.elements.length) throw new NoRoads(`${server} has no roads here`);
  return answer.elements;
}

/**
 * The first server with roads wins. The next one is asked when the one before has failed, has
 * nothing here or is slow.
 */
async function askServers(servers: string[], query: string): Promise<OsmElement[]> {
  const finished = new AbortController();
  const signal = AbortSignal.any([finished.signal, AbortSignal.timeout(60_000)]);
  let ready = Promise.resolve();
  const answers = servers.map((server) => {
    const answer = ready.then(() => ask(server, query, signal));
    const failed = answer.then(
      () => new Promise<void>(() => undefined),
      () => undefined,
    );
    ready = ready.then(() => Promise.race([wait(HEDGE_MS), failed]));
    return answer;
  });
  try {
    return await Promise.any(answers);
  } catch (error) {
    // A server that did answer knows that there is nothing here, even if the others are down.
    if (error instanceof AggregateError && error.errors.some((e) => e instanceof NoRoads)) return [];
    throw error;
  } finally {
    finished.abort();
  }
}

/** The browser cache holds each area for two weeks, so a reload does not ask again. */
async function fetchRoads(anchor: LatLng, query: string): Promise<OsmElement[]> {
  const cache = await globalThis.caches?.open(CACHE).catch(() => undefined);
  const key = `/osm-roads?${new URLSearchParams({ query })}`;
  const hit = await cache?.match(key);
  if (hit && Date.now() - Number(hit.headers.get("x-saved-at")) < CACHE_DAYS * 86_400_000)
    return ((await hit.json()) as { elements: OsmElement[] }).elements;

  const elements = await askServers(serversFor(anchor), query);
  // An empty answer may only mean that a server was down, so it is not kept.
  if (elements.length)
    await cache
      ?.put(key, Response.json({ elements }, { headers: { "x-saved-at": String(Date.now()) } }))
      .catch(() => undefined);
  return elements;
}

/** Null when there are too few roads around here to run the fleet on. */
export async function loadRoads(anchor: LatLng, user: LatLng): Promise<RoadNetwork | null> {
  for (const search of SEARCHES) {
    const elements = await fetchRoads(anchor, overpassQuery(anchor, search));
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
