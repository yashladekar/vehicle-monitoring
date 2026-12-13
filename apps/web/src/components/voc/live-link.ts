import type { LiveSample } from "@vehicle-monitoring/voc-core";

import type { SimCommand } from "@/simulation/protocol";

export const POLL_MS = 1000;
export const RETRY_MS = 5000;

export type LiveLinkStatus = "off" | "listening" | "unreachable";
type Reading = { vehicleId: string; sample: LiveSample; ageMs: number };

/**
 * Passes readings that real cars post to the server on to the simulation. Like the SOC link, it is
 * driven by snapshots, which keep arriving while the tab is hidden and page timers are throttled.
 */
export function createLiveLink({
  pull,
  send,
  onStatus,
  now = Date.now,
}: {
  pull: () => Promise<Reading[]>;
  send: (command: Extract<SimCommand, { type: "live" }>) => void;
  onStatus: (status: LiveLinkStatus) => void;
  now?: () => number;
}) {
  let enabled = false;
  let busy = false;
  let nextAt = 0;
  return {
    setEnabled(next: boolean) {
      enabled = next;
      nextAt = 0;
      onStatus(next ? "listening" : "off");
    },
    async poll() {
      if (!enabled || busy || now() < nextAt) return;
      busy = true;
      const askedAt = now();
      nextAt = askedAt + POLL_MS;
      try {
        const readings = await pull();
        if (!enabled) return;
        onStatus("listening");
        // Time spent on the way here counts towards a reading's age.
        for (const r of readings) send({ type: "live", ...r, ageMs: r.ageMs + now() - askedAt });
      } catch (error) {
        console.warn("Live car data could not be loaded", error);
        if (enabled) onStatus("unreachable");
        nextAt = now() + RETRY_MS;
      } finally {
        busy = false;
      }
    },
  };
}
