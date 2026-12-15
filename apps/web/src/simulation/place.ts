"use client";

import { fromLatLng, type LatLng, projectFrom, setOrigin } from "@vehicle-monitoring/voc-core";
import { useSyncExternalStore } from "react";

import { anchorFor, loadRoads } from "@/lib/osm-roads";

import { setNetwork } from "./network";
import type { Place } from "./protocol";
import { simulation } from "./store";

export type Fix = LatLng & { accuracyM: number };
export type PlaceStatus =
  | "locating"
  /** Roads around the user are on their way. */
  | "loading"
  | "live"
  | "denied"
  | "unavailable"
  | "failed"
  /** Too few roads nearby to run the fleet. */
  | "sparse";
type State = {
  status: PlaceStatus;
  place: Place | null;
  fix: Fix | null;
  /** Set by a workspace: its fleet stays here, wherever the people looking at it are. */
  home: LatLng | null;
};

/** Further than this from the middle, the user has left the loaded roads. */
const REACH_M = 3000;

const INITIAL: State = { status: "locating", place: null, fix: null, home: null };
let state = INITIAL;
let watch: number | null = null;
const listeners = new Set<() => void>();
const set = (patch: Partial<State>) => {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
};

export const getPlace = () => state;
export const usePlace = <T>(selector: (state: State) => T): T =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => selector(state),
    () => selector(INITIAL),
  );

/** Where the user is in local metres, once the map is on their area. */
export const userPoint = () =>
  state.place && state.fix ? fromLatLng(state.fix.lat, state.fix.lng) : null;

export const hasLeftArea = ({ place, fix, home }: State) => {
  if (!place || !fix || home) return false;
  const p = projectFrom(place)(fix.lat, fix.lng);
  return Math.max(Math.abs(p.x), Math.abs(p.y)) > REACH_M;
};

async function moveTo(user: LatLng) {
  set({ status: "loading" });
  const anchor = anchorFor(user);
  try {
    const network = await loadRoads(anchor, user);
    if (!network) {
      set({ status: state.place ? "live" : "sparse" });
      return;
    }
    const id = `${anchor.lat.toFixed(2)},${anchor.lng.toFixed(2)}`;
    // The old worker stops first, so nothing it reports can land on the new streets.
    simulation.clear();
    setOrigin(anchor);
    setNetwork(network);
    set({ status: "live", place: { ...anchor, id, network } });
  } catch (error) {
    console.warn("Roads around the user could not be loaded", error);
    set({ status: "failed" });
  }
}

/** Keeps the fleet in one place instead of following the user. */
export function stayAt(home: LatLng) {
  if (state.home?.lat === home.lat && state.home.lng === home.lng) return;
  set({ home });
  void moveTo(home);
}

/** Follows the user's position. The first fix moves the simulation to their streets. */
export function startLocating() {
  if (watch !== null) return;
  if (!("geolocation" in navigator)) {
    if (!state.home) set({ status: "unavailable" });
    return;
  }
  if (!state.place && !state.home) set({ status: "locating" });
  watch = navigator.geolocation.watchPosition(
    ({ coords }) => {
      const fix = { lat: coords.latitude, lng: coords.longitude, accuracyM: coords.accuracy };
      const first = state.status === "locating" || state.status === "unavailable";
      set({ fix });
      if (first && !state.place && !state.home) void moveTo(fix);
    },
    (error) => {
      if (error.code === error.PERMISSION_DENIED) {
        stopLocating();
        if (!state.place && !state.home) set({ status: "denied" });
      } else if (!state.fix && !state.home) set({ status: "unavailable" });
    },
    { enableHighAccuracy: true, maximumAge: 10_000, timeout: 20_000 },
  );
}

export function stopLocating() {
  if (watch !== null) navigator.geolocation.clearWatch(watch);
  watch = null;
}

/** Tries again after a refusal or failure, or moves on when the user has left the area. */
export function retryLocation() {
  if (state.status === "loading") return;
  if (state.home) {
    if (!state.place) void moveTo(state.home);
    return;
  }
  if (state.fix && (!state.place || hasLeftArea(state))) {
    void moveTo(state.fix);
    return;
  }
  stopLocating();
  startLocating();
}
