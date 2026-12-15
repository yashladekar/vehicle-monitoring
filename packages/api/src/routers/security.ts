import { socActions, socAlerts } from "@vehicle-monitoring/db/schema/soc";
import { workspaces } from "@vehicle-monitoring/db/schema/workspace";
import {
  type AlertReport,
  alertReportSchema,
  ATTACK_SEVERITY,
  ATTACKS,
  SOC_ACTION_LABEL,
  SOC_ACTION_TIMEOUT_MS,
  type SocAction,
  type VehicleThreatState,
} from "@vehicle-monitoring/voc-core";
import { and, asc, count, desc, eq, gt, gte, inArray, ne, notExists, notInArray, or } from "drizzle-orm";
import { z } from "zod";

import { record } from "../events";
import { router } from "../index";
import { requireVehicle, scopedProcedure } from "../scope";
import { logEvent } from "../soc";

/** The reporting side is anonymous, so one browser cannot fill the queue without limit. */
export const MAX_ALERTS_PER_SESSION = 200;
/**
 * New demo ids cost nothing, so all demos together get this many new alerts per window. Workspace
 * members are signed in and do not count against it.
 */
export const MAX_DEMO_ALERTS_PER_WINDOW = 100;
export const DEMO_ALERT_WINDOW_MS = 10 * 60_000;
const ORDER: Record<VehicleThreatState, number> = { open: 0, contained: 1, closed: 2 };
/** The vehicle state that proves each command worked. */
const CONFIRMED_AT: Record<SocAction, number> = {
  isolate: ORDER.contained,
  evict_node: ORDER.closed,
};

/**
 * Pages sharing a workspace each simulate the same attack. After one of them reports its end, the
 * others may still mention it until they hear about that.
 */
const ECHO_MS = 30_000;

const stateDetail = ({ state, containedInS }: AlertReport) =>
  state === "closed"
    ? "Attack ended"
    : containedInS === null
      ? "Vehicle isolated"
      : `Vehicle isolated ${containedInS.toFixed(1)} s after detection`;

export const securityRouter = router({
  /**
   * The vehicle app's link to the SOC: it reports its alerts and gets back any commands for them.
   * A command counts as done only when the car itself reports the resulting state.
   */
  sync: scopedProcedure
    .input(z.object({ alerts: z.array(alertReportSchema).min(1).max(30) }))
    .mutation(({ ctx, input: { demoSessionId, alerts } }) =>
      ctx.db.transaction(async (tx) => {
        const sourceIds = alerts.map((a) => a.sourceId);
        const mine = eq(socAlerts.demoSessionId, demoSessionId);
        const known = await tx
          .select()
          .from(socAlerts)
          .where(and(mine, inArray(socAlerts.sourceId, sourceIds)));
        const [stored] = await tx.select({ total: count() }).from(socAlerts).where(mine);
        let room = MAX_ALERTS_PER_SESSION - (stored?.total ?? 0);
        if (ctx.scope.kind === "demo" && room > 0) {
          // shortcut: syncs running at the same moment can each see the same count, so the limit can
          // be passed by up to 30 per concurrent sync; take a lock here if that ever matters.
          const [recent] = await tx
            .select({ total: count() })
            .from(socAlerts)
            .where(
              and(
                gte(socAlerts.detectedAt, new Date(Date.now() - DEMO_ALERT_WINDOW_MS)),
                notExists(
                  tx.select().from(workspaces).where(eq(workspaces.id, socAlerts.demoSessionId)),
                ),
              ),
            );
          room = Math.min(room, MAX_DEMO_ALERTS_PER_WINDOW - (recent?.total ?? 0));
        }
        const now = new Date();
        const ids: string[] = [];
        const changes: Parameters<typeof record>[2][] = [];
        const changed = (row: { id: string }, report: AlertReport, state: VehicleThreatState) =>
          changes.push({
            type: "security.alert",
            data: {
              alertId: row.id,
              vehicleId: report.vehicleId,
              kind: report.kind,
              severity: ATTACK_SEVERITY[report.kind].severity,
              state,
            },
          });

        for (const report of alerts) {
          const { severity } = ATTACK_SEVERITY[report.kind];
          let row = known.find((k) => k.sourceId === report.sourceId);
          if (!row && report.detectedInS === null) {
            // A flood survives a page reload and gets a new id there, but it is the same attack. The
            // first id is kept, because the page that found it may still be reporting.
            [row] = await tx
              .select()
              .from(socAlerts)
              .where(
                and(
                  mine,
                  eq(socAlerts.vehicleId, report.vehicleId),
                  eq(socAlerts.kind, report.kind),
                  or(
                    ne(socAlerts.vehicleState, "closed"),
                    gt(socAlerts.lastSeenAt, new Date(now.getTime() - ECHO_MS)),
                  ),
                  notInArray(socAlerts.sourceId, sourceIds),
                ),
              )
              // Postgres sorts enums in declaration order, so one still going on comes first.
              .orderBy(asc(socAlerts.vehicleState), desc(socAlerts.detectedAt))
              .limit(1);
            if (row?.vehicleState === "closed") continue;
          }

          let state: VehicleThreatState = report.state;
          if (!row) {
            if (room <= 0) continue;
            await requireVehicle(tx, report.vehicleId);
            const { state: vehicleState, ...fields } = report;
            [row] = await tx
              .insert(socAlerts)
              .values({ ...fields, demoSessionId, vehicleState, severity })
              .onConflictDoNothing()
              .returning();
            if (!row) continue;
            room--;
            changed(row, report, state);
            await logEvent(tx, {
              alertId: row.id,
              type: "detected",
              detail:
                report.detectedInS === null
                  ? `${ATTACKS[report.kind].label} detected. It was already running, so its start time is unknown.`
                  : `${ATTACKS[report.kind].label} detected ${report.detectedInS.toFixed(1)} s after it began`,
            });
            if (state !== "open")
              await logEvent(tx, { alertId: row.id, type: state, detail: stateDetail(report) });
          } else {
            // Late or repeated reports never move an alert backwards.
            if (ORDER[state] < ORDER[row.vehicleState]) state = row.vehicleState;
            if (state !== row.vehicleState) {
              changed(row, report, state);
              await logEvent(tx, { alertId: row.id, type: state, detail: stateDetail(report) });
            }
            await tx
              .update(socAlerts)
              .set({
                kind: report.kind,
                severity,
                vehicleState: state,
                findings: report.findings.length > 0 ? report.findings : row.findings,
                context: report.context,
                containedInS: row.containedInS ?? report.containedInS,
                blockedFrames: Math.max(row.blockedFrames, report.blockedFrames),
                lastSeenAt: now,
              })
              .where(eq(socAlerts.id, row.id));
          }
          ids.push(row.id);

          const pending = await tx
            .select({ id: socActions.id, type: socActions.type })
            .from(socActions)
            .where(and(eq(socActions.alertId, row.id), eq(socActions.status, "pending")));
          for (const action of pending) {
            if (ORDER[state] < CONFIRMED_AT[action.type]) continue;
            await tx
              .update(socActions)
              .set({ status: "done", finishedAt: now })
              .where(eq(socActions.id, action.id));
            await logEvent(tx, {
              alertId: row.id,
              type: "confirmed",
              detail: `Vehicle confirmed: ${SOC_ACTION_LABEL[action.type].toLowerCase()}`,
            });
          }
        }

        await record(tx, ctx.scope, ...changes);
        if (ids.length === 0) return { commands: [] };
        const commands = await tx
          .select({ id: socActions.id, type: socActions.type, vehicleId: socAlerts.vehicleId })
          .from(socActions)
          .innerJoin(socAlerts, eq(socAlerts.id, socActions.alertId))
          .where(
            and(
              inArray(socActions.alertId, ids),
              eq(socActions.status, "pending"),
              gt(socActions.requestedAt, new Date(now.getTime() - SOC_ACTION_TIMEOUT_MS)),
            ),
          );
        return { commands };
      }),
    ),
});
