import { type AlertReport, H3_RES, pointToCell, type SocAction } from "@vehicle-monitoring/voc-core";

import type { SecurityAlert, Snapshot } from "@/simulation/protocol";

export const SYNC_MS = 3000;
export const RETRY_MS = 15_000;

type Command = { id: string; type: SocAction; vehicleId: string };

function toReport(alert: SecurityAlert, snapshot: Snapshot): AlertReport | null {
  const vehicle = snapshot.vehicles.find((v) => v.id === alert.vehicleId);
  if (!vehicle) return null;
  return {
    sourceId: alert.id,
    vehicleId: alert.vehicleId,
    kind: alert.kind,
    state: alert.status,
    findings: alert.findings,
    detectedInS: alert.detectedInS,
    containedInS: alert.containedInS,
    blockedFrames: alert.blockedFrames,
    context: {
      firmware: vehicle.firmware,
      speedKph: vehicle.speedKph,
      gear: vehicle.gear,
      busLoadPct: vehicle.busLoadPct,
      cell: pointToCell(vehicle, H3_RES.street),
      dtcs: vehicle.dtcs,
    },
  };
}

/**
 * Reports this browser's alerts to the SOC and runs the commands it sends back. Call it with every
 * snapshot: the worker keeps producing them while the tab is hidden, when page timers are throttled,
 * and the tab usually is hidden while someone works in the SOC.
 */
export function createSocLink({
  push,
  run,
  now = Date.now,
}: {
  push: (alerts: AlertReport[]) => Promise<{ commands: Command[] }>;
  run: (command: Command, first: boolean) => void;
  now?: () => number;
}) {
  /** Alerts whose end the SOC has already recorded. */
  const finished = new Set<string>();
  const received = new Set<string>();
  let busy = false;
  let nextAt = 0;

  return async (snapshot: Snapshot) => {
    if (busy || now() < nextAt) return;
    const reports = snapshot.alerts
      .filter((a) => !finished.has(a.id))
      .flatMap((a) => toReport(a, snapshot) ?? []);
    if (reports.length === 0) return;
    busy = true;
    try {
      const { commands } = await push(reports);
      for (const r of reports) if (r.state === "closed") finished.add(r.sourceId);
      // Sent again until the car confirms. Running one twice has no further effect.
      for (const command of commands) {
        run(command, !received.has(command.id));
        received.add(command.id);
      }
      nextAt = now() + SYNC_MS;
    } catch (error) {
      console.warn("The SOC could not be reached", error);
      nextAt = now() + RETRY_MS;
    } finally {
      busy = false;
    }
  };
}
