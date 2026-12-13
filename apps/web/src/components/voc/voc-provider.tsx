"use client";

import { useQueryClient } from "@tanstack/react-query";
import { TRPCClientError } from "@trpc/client";
import {
  ALL_APPROVAL_ROLES,
  APPROVAL_ROLES,
  type ApprovalRole,
  checkFlashPreconditions,
  districtFleet,
  DRIVER_VEHICLE_ID,
  DTC_CATALOG,
  type DtcCode,
  dtcCodeSchema,
  evaluateCanary,
  type Geofence,
  getHeroVehicle,
  H3_RES,
  homeDistrict,
  missingApprovals,
  OTA_TARGET_VERSION,
  pointToCell,
} from "@vehicle-monitoring/voc-core";
import { createContext, useContext, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";

import type { Place, ScenarioId, SimMessage } from "@/simulation/protocol";
import { simulation } from "@/simulation/store";
import { useTRPC, useTRPCClient } from "@/utils/trpc";

import { createLiveLink, type LiveLinkStatus } from "./live-link";
import { createSocLink } from "./soc-link";

export type Persona = "fleet" | "driver";
/** The left-hand workspace in Fleet Command. */
export type Panel = "faults" | "security" | "zones" | "upkeep" | "releases";
export type Approval = { role: ApprovalRole; approver: string; createdAt: Date };
export type ApiStatus = "connecting" | "online" | "offline";

export type Booking = {
  id: string;
  vehicleId: string;
  dtc: DtcCode;
  garageName: string;
  partName: string;
  sku: string;
  slot: Date;
  quoteUsd: number;
};

type VocContextValue = {
  demoSessionId: string;
  persona: Persona;
  setPersona: (persona: Persona) => void;
  selectedId: string | null;
  select: (id: string | null) => void;
  panel: Panel;
  setPanel: (panel: Panel) => void;
  approvals: Approval[];
  /** Digest of the release content, known once the backend has answered. */
  manifestSha256: string | null;
  /** Both roles have signed the current release. */
  released: boolean;
  approve: (role: ApprovalRole, approver: string) => Promise<void>;
  /** Signs every open role with its stand-in demo name. */
  approveAsDemo: () => Promise<void>;
  addZone: (zone: Geofence) => Promise<void>;
  removeZone: (id: string) => Promise<void>;
  api: ApiStatus;
  /** Whether this page is collecting readings posted by real cars. */
  liveLink: LiveLinkStatus;
  setLiveLink: (enabled: boolean) => void;
  runScenario: (id: ScenarioId) => void;
  /** Resolves to whether a rollout started. */
  deployCanary: (vehicleId: string) => Promise<boolean>;
  deploying: boolean;
  bookService: (input: {
    vehicleId: string;
    dtc: DtcCode;
    garageId: string;
    slot: string;
  }) => Promise<void>;
  completeService: (booking: Booking) => Promise<void>;
  bookings: Booking[];
  resetDemo: () => Promise<void>;
};

const VocContext = createContext<VocContextValue | null>(null);

export function useVoc() {
  const value = useContext(VocContext);
  if (!value) throw new Error("useVoc must be used inside VocProvider");
  return value;
}

const SESSION_KEY = "voc-demo-session";

/** Each place keeps its own history, so faults saved in one city never appear in another. */
function loadDemoSession(place: Place | null) {
  const key = place ? `${SESSION_KEY}:${place.id}` : SESSION_KEY;
  try {
    const stored = localStorage.getItem(key);
    if (stored) return stored;
    const id = crypto.randomUUID();
    localStorage.setItem(key, id);
    return id;
  } catch {
    // Storage can be blocked; the demo then simply forgets its history on reload.
    return crypto.randomUUID();
  }
}

/** True when the API answered and rejected the request, rather than being down or broken. */
const isRejection = (error: unknown): error is TRPCClientError<never> =>
  error instanceof TRPCClientError &&
  typeof (error.data as { httpStatus?: number } | undefined)?.httpStatus === "number" &&
  (error.data as unknown as { httpStatus: number }).httpStatus < 500;

/** Rendered only in the browser, because it owns the worker and the stored demo session. */
export function VocProvider({ place, children }: { place: Place | null; children: React.ReactNode }) {
  const trpc = useTRPC();
  const client = useTRPCClient();
  const queryClient = useQueryClient();
  const [demoSessionId] = useState(() => loadDemoSession(place));
  const [persona, setPersonaState] = useState<Persona>("fleet");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [api, setApi] = useState<ApiStatus>("connecting");
  const [liveLink, setLiveLink] = useState<LiveLinkStatus>("off");
  const [deploying, setDeploying] = useState(false);
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [panel, setPanel] = useState<Panel>("faults");
  const [approvals, setApprovals] = useState<Approval[]>([]);
  const [manifestSha256, setManifestSha256] = useState<string | null>(null);

  const actions = useMemo(() => {
    /** Incident writes still in flight, so a rollout or booking can wait for its parent row. */
    const pendingReports = new Map<string, Promise<unknown>>();
    let localRollout: { id: string; zoneFleet: number } | null = null;
    let signed: Approval[] = [];
    let zones: Geofence[] = [];

    const setSigned = (next: Approval[]) => {
      signed = next;
      setApprovals(next);
    };
    const setZones = (next: Geofence[]) => {
      zones = next;
      simulation.send({ type: "geofences", zones });
    };

    const refresh = () =>
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: trpc.fleet.getClusters.queryKey() }),
        queryClient.invalidateQueries({ queryKey: trpc.vehicle.inspect.queryKey() }),
        queryClient.invalidateQueries({ queryKey: trpc.service.findGarages.queryKey() }),
        queryClient.invalidateQueries({ queryKey: trpc.ota.list.queryKey() }),
      ]);

    /** Runs a write and keeps the header's connection badge honest. */
    async function save<T>(request: Promise<T>): Promise<T> {
      try {
        const result = await request;
        setApi("online");
        return result;
      } catch (error) {
        setApi(isRejection(error) ? "online" : "offline");
        throw error;
      }
    }
    /** For background writes: the badge already shows that history is not being saved. */
    const saveQuietly = (request: Promise<unknown>) =>
      save(request).then(refresh, (error: unknown) => {
        if (isRejection(error)) console.error(error);
      });

    const reportToSoc = createSocLink({
      push: (alerts) => save(client.security.sync.mutate({ demoSessionId, alerts })),
      run: ({ type, vehicleId }, first) => {
        simulation.send({ type, vehicleId });
        if (first)
          toast.info(
            type === "isolate"
              ? `${vehicleId} isolated by the security team`
              : `Rogue node on ${vehicleId} evicted by the security team`,
          );
      },
    });

    const live = createLiveLink({
      pull: () => client.vehicle.live.query({ demoSessionId }),
      send: (command) => simulation.send(command),
      onStatus: setLiveLink,
    });

    const loadGovernance = async () => {
      const governance = await client.ota.governance.query({ demoSessionId });
      setManifestSha256(governance.manifestSha256);
      setSigned(governance.approvals.map((a) => ({ ...a, createdAt: new Date(a.createdAt) })));
    };

    const approve = async (role: ApprovalRole, approver: string) => {
      try {
        const list = await save(client.ota.approveRelease.mutate({ demoSessionId, role, approver }));
        setSigned(list.map((a) => ({ ...a, createdAt: new Date(a.createdAt) })));
      } catch (error) {
        if (isRejection(error)) {
          toast.error("Sign-off not recorded", { description: error.message });
          return;
        }
        // Same two-person rule as the API, so working offline does not weaken it.
        if (signed.some((a) => a.approver.toLowerCase() === approver.toLowerCase())) {
          toast.error("Sign-off not recorded", { description: "A second person must sign." });
          return;
        }
        setSigned([...signed, { role, approver, createdAt: new Date() }]);
        toast.warning("Signed on this page only", {
          description: "The backend is unreachable, so this sign-off will not be saved.",
        });
      }
    };

    const select = (id: string | null) => {
      setSelectedId(id);
      simulation.send({ type: "watch", vehicleId: id });
    };
    const setPersona = (next: Persona) => {
      setPersonaState(next);
      if (next === "driver") select(DRIVER_VEHICLE_ID);
    };

    const finishCanary = async (message: Extract<SimMessage, { type: "canary_reported" }>) => {
      const { rolloutId, health } = message;
      if (localRollout?.id === rolloutId) {
        const verdict = evaluateCanary(health, localRollout.zoneFleet);
        simulation.send(
          verdict.healthy
            ? { type: "ota_promote", rolloutId }
            : { type: "ota_rollback", rolloutId, reason: verdict.reason },
        );
        return;
      }
      try {
        const rollout = await save(
          client.ota.completeCanary.mutate({ demoSessionId, rolloutId, health }),
        );
        simulation.send(
          rollout.stage === "promoted"
            ? { type: "ota_promote", rolloutId }
            : { type: "ota_rollback", rolloutId, reason: rollout.reason ?? "Canary unhealthy" },
        );
        refresh();
      } catch (error) {
        console.error(error);
        toast.error("Rollout stopped at 5%", {
          description: "The canary result could not be confirmed, so the zone was not updated.",
        });
        simulation.send({
          type: "ota_rollback",
          rolloutId,
          reason: "Canary result could not be confirmed",
        });
      }
    };

    const bookService = async (input: {
      vehicleId: string;
      dtc: DtcCode;
      garageId: string;
      slot: string;
    }) => {
      const incident = simulation.openIncident(input.vehicleId, input.dtc);
      if (incident) await pendingReports.get(incident.id);
      const order = await save(
        client.service.bookOrder.mutate({ demoSessionId, incidentId: incident?.id, ...input }),
      );
      setBookings((list) => [
        ...list,
        {
          id: order.id,
          vehicleId: order.vehicleId,
          dtc: input.dtc,
          garageName: order.garageName,
          partName: order.partName,
          sku: order.sku,
          slot: new Date(order.slot),
          quoteUsd: order.quoteUsd,
        },
      ]);
      if (incident) simulation.updateIncident(incident.id, "scheduled");
      simulation.send({ type: "service_booked", vehicleId: input.vehicleId, dtc: input.dtc });
      refresh();
    };

    /** Books the closest garage that has the part, without waiting for anyone to ask. */
    const openTicket = async ({ vehicleId, dtc }: { vehicleId: string; dtc: DtcCode }) => {
      const car = simulation.getState().snapshot?.vehicles.find((v) => v.id === vehicleId);
      const position = { x: Math.round(car?.x ?? 0), y: Math.round(car?.y ?? 0) };
      try {
        const { garages } = await save(
          client.service.findGarages.query({ demoSessionId, vehicleId, dtc, position }),
        );
        const garage = garages.find((g) => g.stock > 0 && g.slots.length > 0);
        if (!garage) throw new Error("No garage has the part");
        await bookService({ vehicleId, dtc, garageId: garage.id, slot: garage.slots[0]! });
        toast.info(`Service ticket opened for ${vehicleId}`, {
          description: `${garage.name}, ${DTC_CATALOG[dtc].title.toLowerCase()}.`,
        });
      } catch (error) {
        console.warn("The service ticket was not opened", error);
        toast.warning(`${vehicleId} needs a garage`, {
          description: "The visit could not be booked automatically. Book it from the vehicle.",
        });
      }
    };

    const onMessage = (message: SimMessage) => {
      switch (message.type) {
        case "snapshot":
          void reportToSoc(message.snapshot);
          void live.poll();
          break;
        case "incident": {
          const { id, vehicleId, dtc, cell, speedKph, busLoadPct } = message.incident;
          const report = saveQuietly(
            client.fleet.reportIncident.mutate({
              demoSessionId,
              id,
              vehicleId,
              dtc,
              cell,
              speedKph,
              busLoadPct,
            }),
          );
          pendingReports.set(id, report);
          void report.finally(() => pendingReports.delete(id));
          break;
        }
        case "incident_resolved": {
          // A patched car's incident closes on the server when its rollout is promoted.
          const rolloutActive = simulation.getState().snapshot?.rollout?.stage === "canary";
          const incident = simulation.openIncident(message.vehicleId, message.dtc);
          setBookings((list) =>
            list.filter((b) => b.vehicleId !== message.vehicleId || b.dtc !== message.dtc),
          );
          if (incident && !(message.dtc === "U0100" && rolloutActive && !localRollout))
            void (pendingReports.get(incident.id) ?? Promise.resolve()).then(() =>
              saveQuietly(client.fleet.closeIncident.mutate({ demoSessionId, id: incident.id })),
            );
          break;
        }
        case "hazard":
          void saveQuietly(
            client.fleet.reportHazard.mutate({ demoSessionId, hazard: message.hazard }),
          );
          break;
        case "service_ticket":
          void openTicket(message);
          break;
        case "canary_reported":
          void finishCanary(message);
          break;
        case "scenario_started":
          setPersonaState(message.scenario === "cooling_drift" ? "driver" : "fleet");
          setPanel("faults");
          select(message.vehicleId);
          break;
      }
    };

    /** Brings back open faults, hazards, patched cars and bookings saved by this session. */
    const restore = async () => {
      const scope = { demoSessionId };
      const [incidents, hazards, rollouts, orders, savedZones] = await save(
        Promise.all([
          client.fleet.listIncidents.query({ ...scope, limit: 60 }),
          client.fleet.listHazards.query(scope),
          client.ota.list.query(scope),
          client.service.listOpenOrders.query(scope),
          client.geofence.list.query(scope),
          loadGovernance(),
        ]),
      );
      setZones([...savedZones, ...zones.filter((z) => !savedZones.some((s) => s.id === z.id))]);
      const faults = incidents.flatMap((row) => {
        const dtc = dtcCodeSchema.safeParse(row.dtc);
        return dtc.success && row.status !== "resolved" ? [{ ...row, dtc: dtc.data }] : [];
      });
      simulation.send({
        type: "restore",
        hazards,
        patched: rollouts
          .filter((r) => r.stage === "promoted")
          .map((r) => ({ vehicleId: r.vehicleId, version: r.toVersion })),
        faults: faults.map((f) => ({
          vehicleId: f.vehicleId,
          dtc: f.dtc,
          scheduled: f.status === "scheduled",
        })),
      });
      simulation.restoreIncidents(
        faults.map((f) => ({
          id: f.id,
          vehicleId: f.vehicleId,
          dtc: f.dtc,
          severity: f.severity,
          cell: f.cell,
          district: f.district,
          timeS: 0,
          speedKph: f.speedKph,
          busLoadPct: f.busLoadPct,
          status: f.status,
        })),
      );
      setBookings(
        orders.flatMap((o) => {
          const dtc = dtcCodeSchema.safeParse(o.dtc);
          return dtc.success ? [{ ...o, dtc: dtc.data, slot: new Date(o.slot) }] : [];
        }),
      );
    };

    return {
      select,
      setPersona,
      onMessage,
      restore,
      approve,
      setLiveLink: live.setEnabled,

      approveAsDemo: async () => {
        for (const role of missingApprovals(signed.map((a) => a.role)))
          await approve(role, APPROVAL_ROLES[role].demoName);
      },

      addZone: async (zone: Geofence) => {
        setZones([...zones, zone]);
        try {
          await save(client.geofence.create.mutate({ demoSessionId, zone }));
        } catch (error) {
          if (isRejection(error)) {
            setZones(zones.filter((z) => z.id !== zone.id));
            toast.error("Zone not added", { description: error.message });
          } else
            toast.warning("Zone added on this page only", {
              description: "The backend is unreachable, so it will not be saved.",
            });
        }
      },

      removeZone: async (id: string) => {
        setZones(zones.filter((z) => z.id !== id));
        try {
          await save(client.geofence.remove.mutate({ demoSessionId, id }));
        } catch {
          toast.warning("Zone removed on this page only", {
            description: "It may come back when you reload.",
          });
        }
      },

      runScenario: (id: ScenarioId) => simulation.send({ type: "scenario", scenario: id }),

      deployCanary: async (vehicleId: string) => {
        const vehicle = simulation.getState().snapshot?.vehicles.find((v) => v.id === vehicleId);
        if (!vehicle) return false;
        const motion = { gear: vehicle.gear, speedKph: vehicle.speedKph };
        const district = pointToCell(vehicle, H3_RES.district);
        const zoneFleet = districtFleet(district);
        const refuse = (reason: string) => {
          simulation.send({ type: "ota_refused", vehicleId, reason });
          toast.error("Update refused: NRC 0x22", {
            description: `Conditions not correct: ${reason}.`,
          });
          return false;
        };
        const begin = (rolloutId: string) =>
          simulation.send({
            type: "ota_start",
            rolloutId,
            vehicleId,
            district,
            zoneFleet,
            version: OTA_TARGET_VERSION,
          });

        setDeploying(true);
        try {
          const incident = simulation.openIncident(vehicleId, "U0100");
          if (incident) await pendingReports.get(incident.id);
          const result = await save(
            client.ota.deployCanary.mutate({
              demoSessionId,
              vehicleId,
              district,
              home: homeDistrict(),
              motion,
              socPct: vehicle.socPct,
              incidentId: incident?.id,
            }),
          );
          refresh();
          if (!result.accepted) return refuse(result.reason);
          localRollout = null;
          begin(result.rollout.id);
          return true;
        } catch (error) {
          if (isRejection(error)) {
            toast.error("Update not started", { description: error.message });
            void loadGovernance().catch(() => undefined);
            return false;
          }
          // The rules are shared code, so the demo can continue without weakening them.
          const check = checkFlashPreconditions({
            ...motion,
            powertrain: getHeroVehicle(vehicleId)!.powertrain,
            socPct: vehicle.socPct,
          });
          if (!check.safe) return refuse(check.reason);
          if (missingApprovals(signed.map((a) => a.role)).length > 0) {
            toast.error("Update not started", { description: "The release is not signed off yet." });
            return false;
          }
          const id = crypto.randomUUID();
          localRollout = { id, zoneFleet };
          begin(id);
          toast.warning("Rollout is running locally", {
            description: "The backend is unreachable, so this rollout will not be saved.",
          });
          return true;
        } finally {
          setDeploying(false);
        }
      },

      bookService,

      completeService: async (booking: Booking) => {
        try {
          await save(client.service.completeOrder.mutate({ demoSessionId, orderId: booking.id }));
        } catch (error) {
          toast.error("Visit not completed", {
            description: isRejection(error) ? error.message : "The backend is unreachable.",
          });
          return;
        }
        setBookings((list) => list.filter((b) => b.id !== booking.id));
        simulation.send({
          type: "service_completed",
          vehicleId: booking.vehicleId,
          dtc: booking.dtc,
        });
        refresh();
      },

      resetDemo: async () => {
        simulation.send({ type: "reset" });
        zones = [];
        setSigned([]);
        setBookings([]);
        setPersonaState("fleet");
        select(null);
        await Promise.allSettled(pendingReports.values());
        try {
          await save(client.fleet.resetDemo.mutate({ demoSessionId }));
          refresh();
        } catch {
          toast.warning("Simulation reset, but saved history was not cleared", {
            description: "The backend is unreachable.",
          });
        }
      },
    };
  }, [client, demoSessionId, queryClient, trpc]);

  useEffect(() => {
    const unsubscribe = simulation.onMessage(actions.onMessage);
    const stop = simulation.start(place);
    let cancelled = false;
    void (async () => {
      for (let attempt = 1; attempt <= 3 && !cancelled; attempt++) {
        try {
          return await actions.restore();
        } catch (error) {
          if (attempt === 3) console.warn("Saved history could not be restored", error);
          else await new Promise((resolve) => setTimeout(resolve, attempt * 1500));
        }
      }
    })();
    return () => {
      cancelled = true;
      unsubscribe();
      stop();
    };
  }, [actions, place]);

  return (
    <VocContext.Provider
      value={{
        demoSessionId,
        persona,
        setPersona: actions.setPersona,
        selectedId,
        select: actions.select,
        panel,
        setPanel,
        approvals,
        manifestSha256,
        released: ALL_APPROVAL_ROLES.every((r) => approvals.some((a) => a.role === r)),
        approve: actions.approve,
        approveAsDemo: actions.approveAsDemo,
        addZone: actions.addZone,
        removeZone: actions.removeZone,
        api,
        liveLink,
        setLiveLink: actions.setLiveLink,
        runScenario: actions.runScenario,
        deployCanary: actions.deployCanary,
        deploying,
        bookService: actions.bookService,
        completeService: actions.completeService,
        bookings,
        resetDemo: actions.resetDemo,
      }}
    >
      {children}
    </VocContext.Provider>
  );
}
