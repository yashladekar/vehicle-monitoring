"use client";

import { useSyncExternalStore } from "react";

import type { BlackBoxRecording, Place, SimCommand, SimEvent, SimIncident, SimMessage, Snapshot } from "./protocol";

export type IncidentRecord = SimIncident & { status: "open" | "scheduled" | "resolved" };

type State = {
  snapshot: Snapshot | null;
  incidents: IncidentRecord[];
  events: SimEvent[];
  /** Black box captures, newest first. Kept in memory only. */
  recordings: BlackBoxRecording[];
  speed: number;
  /** Set when the browser could not start or keep the worker running. */
  failed: boolean;
};

const MAX_INCIDENTS = 60;
const MAX_EVENTS = 60;
const MAX_RECORDINGS = 20;

const INITIAL_STATE: State = {
  snapshot: null,
  incidents: [],
  events: [],
  recordings: [],
  speed: 1,
  failed: false,
};

/**
 * Owns the worker and the latest simulation state. React panels subscribe with `useSim`; the map
 * reads `frames` directly on every animation frame so it can interpolate between snapshots.
 */
export class SimulationStore {
  private state: State = INITIAL_STATE;
  private listeners = new Set<() => void>();
  private messageListeners = new Set<(message: SimMessage) => void>();
  private worker: Worker | null = null;
  frames: { previous: Snapshot | null; current: Snapshot | null; receivedAt: number } = {
    previous: null,
    current: null,
    receivedAt: 0,
  };

  /** Stops the worker and forgets its city, so the next start can run somewhere else. */
  clear() {
    this.worker?.terminate();
    this.worker = null;
    this.frames = { previous: null, current: null, receivedAt: 0 };
    this.set(INITIAL_STATE);
  }

  start(place: Place | null) {
    const worker = new Worker(new URL("../workers/simulation.worker.ts", import.meta.url), {
      type: "module",
    });
    worker.onmessage = ({ data }: MessageEvent<SimMessage>) => this.receive(data);
    worker.onerror = (event) => {
      console.error("Simulation worker failed", event.message);
      this.set({ failed: true });
    };
    this.worker = worker;
    this.send({ type: "init", place });
    return () => {
      worker.terminate();
      if (this.worker === worker) this.worker = null;
    };
  }

  send(command: SimCommand) {
    if (command.type === "speed") this.set({ speed: command.factor });
    if (command.type === "reset") this.set({ incidents: [], events: [], recordings: [] });
    this.worker?.postMessage(command);
  }

  /** Puts faults remembered by the database back into the feed after a reload. */
  restoreIncidents(records: IncidentRecord[]) {
    const known = new Set(this.state.incidents.map((i) => i.id));
    const merged = [...this.state.incidents, ...records.filter((r) => !known.has(r.id))];
    this.set({ incidents: merged.slice(0, MAX_INCIDENTS) });
  }

  updateIncident(id: string, status: IncidentRecord["status"]) {
    this.set({
      incidents: this.state.incidents.map((i) => (i.id === id ? { ...i, status } : i)),
    });
  }

  openIncident(vehicleId: string, dtc: string) {
    return this.state.incidents.find(
      (i) => i.vehicleId === vehicleId && i.dtc === dtc && i.status !== "resolved",
    );
  }

  getState = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  onMessage = (listener: (message: SimMessage) => void) => {
    this.messageListeners.add(listener);
    return () => this.messageListeners.delete(listener);
  };

  private receive(message: SimMessage) {
    switch (message.type) {
      case "snapshot":
        this.frames = {
          previous: this.frames.current,
          current: message.snapshot,
          receivedAt: performance.now(),
        };
        this.set({ snapshot: message.snapshot });
        break;
      case "event":
        this.set({ events: [message.event, ...this.state.events].slice(0, MAX_EVENTS) });
        break;
      case "recording":
        this.set({
          recordings: [message.recording, ...this.state.recordings].slice(0, MAX_RECORDINGS),
        });
        break;
      case "incident":
        this.set({
          incidents: [{ ...message.incident, status: "open" as const }, ...this.state.incidents].slice(
            0,
            MAX_INCIDENTS,
          ),
        });
        break;
    }
    // Listeners run before a resolved fault is marked, so they can still look it up.
    for (const listener of this.messageListeners) listener(message);
    if (message.type === "incident_resolved") {
      const incident = this.openIncident(message.vehicleId, message.dtc);
      if (incident) this.updateIncident(incident.id, "resolved");
    }
  }

  private set(patch: Partial<State>) {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }
}

export const simulation = new SimulationStore();

/** The selector must return a primitive or a reference already held in state. */
export function useSim<T>(selector: (state: State) => T): T {
  return useSyncExternalStore(
    simulation.subscribe,
    () => selector(simulation.getState()),
    () => selector(INITIAL_STATE),
  );
}

export const useVehicle = (id: string | null) =>
  useSim((s) => (id ? s.snapshot?.vehicles.find((v) => v.id === id) : undefined));
