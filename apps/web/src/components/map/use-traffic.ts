import { useQuery } from "@tanstack/react-query";
import {
  demoCentre,
  fromLatLng,
  type RoadIncident,
  simulatedIncidents,
  toLatLng,
} from "@vehicle-monitoring/voc-core";
import { useMemo } from "react";

import { useVoc } from "@/components/voc/voc-provider";
import { getNetwork } from "@/simulation/network";
import { usePlace } from "@/simulation/place";
import { useTRPC } from "@/utils/trpc";

const REFRESH_MS = 2 * 60_000;

/** Simulated incidents know the area but not its roads, so each one moves to the closest. */
function ontoRoad(incident: RoadIncident): RoadIncident {
  const at = fromLatLng(incident.lat, incident.lng);
  let best = { away: Infinity, x: at.x, y: at.y, road: incident.road };
  for (const edge of getNetwork().edges) {
    if (edge.tunnel || edge.overlay) continue;
    for (const p of edge.points) {
      const away = Math.hypot(p.x - at.x, p.y - at.y);
      if (away < best.away) best = { away, x: p.x, y: p.y, road: edge.name ?? null };
    }
  }
  const [lat, lng] = toLatLng(best);
  return { ...incident, lat, lng, road: best.road };
}

/**
 * Accidents and roadworks around the active place. Without a traffic key, or without the backend,
 * they are simulated.
 */
export function useTraffic() {
  const trpc = useTRPC();
  const { demoSessionId } = useVoc();
  const place = usePlace((s) => s.place);
  const { data, isError } = useQuery({
    ...trpc.fleet.liveIncidents.queryOptions({
      demoSessionId,
      // Already rounded to about a kilometre, like the point the roads were loaded for.
      centre: place ? { lat: place.lat, lng: place.lng } : undefined,
    }),
    refetchInterval: REFRESH_MS,
    meta: { silent: true },
    retry: 1,
  });
  return useMemo(() => {
    const incidents =
      data?.incidents ?? (isError ? simulatedIncidents(place ?? demoCentre(), Date.now()) : []);
    return {
      source: data?.source ?? ("simulated" as const),
      incidents: incidents.map((i) => (i.source === "simulated" ? ontoRoad(i) : i)),
    };
  }, [data, isError, place]);
}
