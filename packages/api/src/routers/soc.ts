import { TRPCError } from "@trpc/server";
import { user } from "@vehicle-monitoring/db/schema/auth";
import { socActions, socAlerts, socEvents, socMembers } from "@vehicle-monitoring/db/schema/soc";
import { incidents, otaRollouts } from "@vehicle-monitoring/db/schema/voc";
import {
  ATTACK_KINDS,
  attackKindSchema,
  CASE_STATUSES,
  getHeroVehicle,
  PLAYBOOKS,
  RESOLUTION_LABEL,
  RESOLUTIONS,
  RISK_WINDOW_DAYS,
  similarAlerts,
  SOC_ACTION_LABEL,
  SOC_ACTION_TIMEOUT_MS,
  SOC_ACTIONS,
  SOC_LINK_TIMEOUT_MS,
  SOC_ROLE_INFO,
  SOC_SEVERITIES,
  socActionBlocker,
  socCan,
  socRoleSchema,
  vehicleIdSchema,
  vehicleRisk,
} from "@vehicle-monitoring/voc-core";
import {
  and,
  asc,
  avg,
  count,
  desc,
  eq,
  gte,
  ilike,
  isNotNull,
  isNull,
  lt,
  ne,
  or,
  sql,
} from "drizzle-orm";
import { z } from "zod";

import type { Context } from "../context";
import { protectedProcedure, router } from "../index";
import { isUniqueViolation } from "../scope";
import {
  alertWithAssignee,
  isFixedAdmin,
  isLive,
  loadRole,
  logEvent,
  socProcedure,
  toAlert,
} from "../soc";

const PAGE_SIZE = 25;
const DAY_MS = 86_400_000;
const alertInput = z.object({ id: z.uuid() });
const pageInput = z.number().int().min(0).max(1000).default(0);
const writtenText = (max: number) =>
  z.string().trim().min(3, "Write at least 3 characters").max(max);

type Reader = Pick<Context["db"], "select">;

const missingAlert = () =>
  new TRPCError({ code: "NOT_FOUND", message: "This alert does not exist." });

/** Locks the row, so two analysts acting at once are handled one after the other. */
async function lockAlert(tx: Reader, id: string) {
  const [alert] = await tx.select().from(socAlerts).where(eq(socAlerts.id, id)).for("update");
  if (!alert) throw missingAlert();
  return alert;
}

async function lockUnresolved(tx: Reader, id: string) {
  const alert = await lockAlert(tx, id);
  if (alert.caseStatus === "resolved")
    throw new TRPCError({ code: "CONFLICT", message: "This alert is resolved. Reopen it first." });
  return alert;
}

const unresolved = ne(socAlerts.caseStatus, "resolved");
/** Reporting right now and not yet isolated. */
const exposed = () =>
  sql`(${socAlerts.vehicleState} = 'open' and ${socAlerts.lastSeenAt} > now() - ${`${SOC_LINK_TIMEOUT_MS} milliseconds`}::interval)`;
// Postgres sorts enums in declaration order, which is most severe first.
const byUrgency = () => [
  desc(sql`${exposed()}`),
  asc(socAlerts.severity),
  desc(socAlerts.detectedAt),
  asc(socAlerts.id),
];

/** Highest risk first. With a vehicle id, only that vehicle is read. */
async function riskByVehicle(db: Reader, only?: string) {
  const now = new Date();
  const rows = await db
    .select({
      vehicleId: socAlerts.vehicleId,
      severity: socAlerts.severity,
      vehicleState: socAlerts.vehicleState,
      caseStatus: socAlerts.caseStatus,
      resolution: socAlerts.resolution,
      detectedAt: socAlerts.detectedAt,
      lastSeenAt: socAlerts.lastSeenAt,
    })
    .from(socAlerts)
    .where(
      and(
        gte(socAlerts.detectedAt, new Date(now.getTime() - RISK_WINDOW_DAYS * DAY_MS)),
        only ? eq(socAlerts.vehicleId, only) : undefined,
      ),
    );
  const groups = new Map<string, typeof rows>();
  for (const row of rows) {
    const list = groups.get(row.vehicleId);
    if (list) list.push(row);
    else groups.set(row.vehicleId, [row]);
  }
  return [...groups]
    .map(([vehicleId, alerts]) => ({
      vehicleId,
      model: getHeroVehicle(vehicleId)?.model ?? "Unknown model",
      risk: vehicleRisk(alerts, now),
      alerts: alerts.length,
      unresolved: alerts.filter((a) => a.caseStatus !== "resolved").length,
      exposed: alerts.filter(
        (a) =>
          a.caseStatus !== "resolved" &&
          a.vehicleState === "open" &&
          now.getTime() - a.lastSeenAt.getTime() < SOC_LINK_TIMEOUT_MS,
      ).length,
      lastAlertAt: new Date(Math.max(...alerts.map((a) => a.detectedAt.getTime()))),
    }))
    .sort((a, b) => b.risk - a.risk || b.lastAlertAt.getTime() - a.lastAlertAt.getTime());
}

export const socRouter = router({
  /** Works for any signed-in account, so the app can explain that access is still missing. */
  me: protectedProcedure.query(async ({ ctx }) => {
    const { id, name, email } = ctx.session.user;
    const role = await loadRole(ctx.db, ctx, { id, email });
    return { id, name, email, role };
  }),

  overview: socProcedure("read")
    .input(
      z.object({
        /** Start of the first bar, aligned to the reader's own clock. */
        from: z.iso.datetime(),
        /** End of the window. Defaults to now; a zoomed chart passes the brushed end. */
        to: z.iso.datetime().optional(),
        bucketHours: z.union([z.literal(1), z.literal(6), z.literal(24)]),
      }),
    )
    .query(async ({ ctx, input }) => {
      const now = Date.now();
      const from = new Date(Math.max(Date.parse(input.from), now - 31 * DAY_MS));
      const to = new Date(Math.min(input.to ? Date.parse(input.to) : now, now));
      const spanMs = Math.max(1, to.getTime() - from.getTime());
      const prevFrom = new Date(from.getTime() - spanMs);
      const inRange = and(gte(socAlerts.detectedAt, from), lt(socAlerts.detectedAt, to));
      const inPrevious = and(gte(socAlerts.detectedAt, prevFrom), lt(socAlerts.detectedAt, from));
      const seconds = sql.raw(String(input.bucketHours * 3600));
      const bucket =
        sql<number>`floor(extract(epoch from (${socAlerts.detectedAt} - ${from.toISOString()}::timestamptz)) / ${seconds})::int`.as(
          "bucket",
        );
      const heatFrom = new Date(now - 7 * DAY_MS);
      const [[open], [speed], [resolved], [previous], series, severityMix, resolutionMix, heatmap, queue, risk, activity] =
        await Promise.all([
          ctx.db
            .select({
              total: count(),
              exposed: sql<number>`(count(*) filter (where ${exposed()}))::int`,
              unassigned: sql<number>`(count(*) filter (where ${isNull(socAlerts.assigneeId)}))::int`,
            })
            .from(socAlerts)
            .where(unresolved),
          ctx.db
            .select({
              alerts: count(),
              detectS: avg(socAlerts.detectedInS).mapWith(Number),
              containS: avg(socAlerts.containedInS).mapWith(Number),
            })
            .from(socAlerts)
            .where(inRange),
          ctx.db
            .select({ total: count() })
            .from(socAlerts)
            .where(and(gte(socAlerts.resolvedAt, from), lt(socAlerts.resolvedAt, to))),
          ctx.db.select({ total: count() }).from(socAlerts).where(inPrevious),
          ctx.db
            .select({ bucket, kind: socAlerts.kind, total: count() })
            .from(socAlerts)
            .where(inRange)
            .groupBy(sql`bucket`, socAlerts.kind),
          ctx.db
            .select({ severity: socAlerts.severity, total: count() })
            .from(socAlerts)
            .where(inRange)
            .groupBy(socAlerts.severity),
          ctx.db
            .select({ resolution: socAlerts.resolution, total: count() })
            .from(socAlerts)
            .where(inRange)
            .groupBy(socAlerts.resolution),
          ctx.db
            .select({
              dow: sql<number>`extract(dow from ${socAlerts.detectedAt})::int`,
              hour: sql<number>`extract(hour from ${socAlerts.detectedAt})::int`,
              total: count(),
            })
            .from(socAlerts)
            .where(gte(socAlerts.detectedAt, heatFrom))
            .groupBy(
              sql`extract(dow from ${socAlerts.detectedAt})`,
              sql`extract(hour from ${socAlerts.detectedAt})`,
            ),
          ctx.db
            .select(alertWithAssignee)
            .from(socAlerts)
            .leftJoin(user, eq(user.id, socAlerts.assigneeId))
            .where(unresolved)
            .orderBy(...byUrgency())
            .limit(8),
          riskByVehicle(ctx.db),
          ctx.db
            .select({
              id: socEvents.id,
              alertId: socEvents.alertId,
              vehicleId: socAlerts.vehicleId,
              actorName: socEvents.actorName,
              type: socEvents.type,
              detail: socEvents.detail,
              createdAt: socEvents.createdAt,
            })
            .from(socEvents)
            .leftJoin(socAlerts, eq(socAlerts.id, socEvents.alertId))
            .where(isNotNull(socEvents.alertId))
            .orderBy(desc(socEvents.createdAt))
            .limit(12),
        ]);
      return {
        open: open!,
        speed: { ...speed!, resolved: resolved?.total ?? 0, previous: previous?.total ?? 0 },
        series,
        severityMix,
        resolutionMix,
        heatmap,
        activity,
        queue: queue.map((r) => toAlert(r.alert, r.assigneeName)),
        risk: risk.filter((v) => v.risk > 0).slice(0, 5),
      };
    }),

  alerts: socProcedure("read")
    .input(
      z.object({
        status: z.enum(["unresolved", ...CASE_STATUSES, "all"]).default("unresolved"),
        severity: z.enum(SOC_SEVERITIES).optional(),
        kind: attackKindSchema.optional(),
        owner: z.enum(["me", "none"]).optional(),
        vehicle: z.string().trim().max(20).optional(),
        sort: z
          .enum(["urgency", "newest", "oldest", "severity", "vehicle", "case"])
          .default("urgency"),
        dir: z.enum(["asc", "desc"]).default("asc"),
        cursor: pageInput,
      }),
    )
    .query(async ({ ctx, input }) => {
      const { status, severity, kind, owner, vehicle, sort, dir } = input;
      const order =
        sort === "newest"
          ? [desc(socAlerts.detectedAt), asc(socAlerts.id)]
          : sort === "oldest"
            ? [asc(socAlerts.detectedAt), asc(socAlerts.id)]
            : sort === "severity"
              ? [
                  dir === "desc" ? desc(socAlerts.severity) : asc(socAlerts.severity),
                  desc(socAlerts.detectedAt),
                  asc(socAlerts.id),
                ]
              : sort === "vehicle"
                ? [
                    dir === "desc" ? desc(socAlerts.vehicleId) : asc(socAlerts.vehicleId),
                    desc(socAlerts.detectedAt),
                    asc(socAlerts.id),
                  ]
                : sort === "case"
                  ? [
                      dir === "desc" ? desc(socAlerts.caseStatus) : asc(socAlerts.caseStatus),
                      desc(socAlerts.detectedAt),
                      asc(socAlerts.id),
                    ]
                  : byUrgency();
      const where = and(
        status === "unresolved"
          ? unresolved
          : status === "all"
            ? undefined
            : eq(socAlerts.caseStatus, status),
        severity && eq(socAlerts.severity, severity),
        kind && eq(socAlerts.kind, kind),
        owner === "me" ? eq(socAlerts.assigneeId, ctx.actor.id) : undefined,
        owner === "none" ? isNull(socAlerts.assigneeId) : undefined,
        vehicle ? ilike(socAlerts.vehicleId, `%${vehicle.replace(/[\\%_]/g, "\\$&")}%`) : undefined,
      );
      const [rows, [found]] = await Promise.all([
        ctx.db
          .select(alertWithAssignee)
          .from(socAlerts)
          .leftJoin(user, eq(user.id, socAlerts.assigneeId))
          .where(where)
          .orderBy(...order)
          .limit(PAGE_SIZE)
          .offset(input.cursor * PAGE_SIZE),
        ctx.db.select({ total: count() }).from(socAlerts).where(where),
      ]);
      return {
        alerts: rows.map((r) => toAlert(r.alert, r.assigneeName)),
        total: found?.total ?? 0,
        pageSize: PAGE_SIZE,
      };
    }),

  alert: socProcedure("read")
    .input(alertInput)
    .query(async ({ ctx, input }) => {
      const [found] = await ctx.db
        .select(alertWithAssignee)
        .from(socAlerts)
        .leftJoin(user, eq(user.id, socAlerts.assigneeId))
        .where(eq(socAlerts.id, input.id));
      if (!found) throw missingAlert();
      const { alert, assigneeName } = found;
      const [events, actions, recent, risk] = await Promise.all([
        ctx.db
          .select({
            id: socEvents.id,
            actorName: socEvents.actorName,
            type: socEvents.type,
            detail: socEvents.detail,
            createdAt: socEvents.createdAt,
          })
          .from(socEvents)
          .where(eq(socEvents.alertId, alert.id))
          .orderBy(desc(socEvents.createdAt))
          .limit(200),
        ctx.db
          .select({
            id: socActions.id,
            type: socActions.type,
            status: socActions.status,
            reason: socActions.reason,
            requestedAt: socActions.requestedAt,
          })
          .from(socActions)
          .where(eq(socActions.alertId, alert.id))
          .orderBy(desc(socActions.requestedAt)),
        ctx.db
          .select()
          .from(socAlerts)
          .where(
            and(
              ne(socAlerts.id, alert.id),
              or(eq(socAlerts.kind, alert.kind), eq(socAlerts.vehicleId, alert.vehicleId)),
            ),
          )
          .orderBy(desc(socAlerts.detectedAt))
          .limit(200),
        riskByVehicle(ctx.db, alert.vehicleId),
      ]);
      const stale = Date.now() - SOC_ACTION_TIMEOUT_MS;
      return {
        alert: toAlert(alert, assigneeName),
        events,
        actions: actions.map((a) =>
          a.status === "pending" && a.requestedAt.getTime() < stale
            ? { ...a, status: "expired" as const }
            : a,
        ),
        similar: similarAlerts(alert, recent).map((m) => ({
          alert: toAlert(m.alert, null),
          reasons: m.reasons,
        })),
        risk: risk[0]?.risk ?? 0,
      };
    }),

  assign: socProcedure("investigate")
    .input(alertInput.extend({ userId: z.string().max(100).nullable() }))
    .mutation(({ ctx, input }) =>
      ctx.db.transaction(async (tx) => {
        const alert = await lockUnresolved(tx, input.id);
        if (alert.assigneeId === input.userId) return { ok: true };
        const me = ctx.actor.id;
        // Taking free work or handing back your own is fine; moving other people's needs a lead.
        const own =
          (input.userId === me && alert.assigneeId === null) ||
          (input.userId === null && alert.assigneeId === me);
        if (!own && !socCan(ctx.role, "assign"))
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "Only a lead can assign alerts to other people.",
          });
        let detail = "Returned to the queue";
        if (input.userId) {
          const [target] = await tx
            .select({ id: user.id, name: user.name, email: user.email })
            .from(user)
            .where(eq(user.id, input.userId));
          if (!target || !socCan(await loadRole(tx, ctx, target), "investigate"))
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: "That person cannot investigate alerts.",
            });
          detail = target.id === me ? "Took this alert" : `Assigned to ${target.name}`;
        }
        await tx
          .update(socAlerts)
          .set({
            assigneeId: input.userId,
            caseStatus: input.userId ? "investigating" : alert.caseStatus,
          })
          .where(eq(socAlerts.id, alert.id));
        await logEvent(tx, { alertId: alert.id, actor: ctx.actor, type: "assigned", detail });
        return { ok: true };
      }),
    ),

  /** People an alert can be assigned to. */
  assignees: socProcedure("assign").query(async ({ ctx }) => {
    const rows = await ctx.db
      .select({ id: user.id, name: user.name, email: user.email, role: socMembers.role })
      .from(user)
      .leftJoin(socMembers, eq(socMembers.userId, user.id))
      .where(
        or(
          isNotNull(socMembers.role),
          ctx.socAdminEmail ? eq(user.email, ctx.socAdminEmail.trim().toLowerCase()) : undefined,
        ),
      )
      .orderBy(asc(user.name));
    return rows
      .filter((r) => isFixedAdmin(ctx, r.email) || socCan(r.role, "investigate"))
      .map(({ id, name }) => ({ id, name }));
  }),

  addNote: socProcedure("investigate")
    .input(alertInput.extend({ text: writtenText(2000) }))
    .mutation(({ ctx, input }) =>
      ctx.db.transaction(async (tx) => {
        const alert = await lockAlert(tx, input.id);
        await logEvent(tx, {
          alertId: alert.id,
          actor: ctx.actor,
          type: "note",
          detail: input.text,
        });
        return { ok: true };
      }),
    ),

  setPlaybookStep: socProcedure("investigate")
    .input(alertInput.extend({ stepId: z.string().max(40), done: z.boolean() }))
    .mutation(({ ctx, input }) =>
      ctx.db.transaction(async (tx) => {
        const alert = await lockUnresolved(tx, input.id);
        const step = PLAYBOOKS[alert.kind].find((s) => s.id === input.stepId);
        if (!step) throw new TRPCError({ code: "BAD_REQUEST", message: "Unknown playbook step." });
        if (alert.playbookDone.includes(step.id) === input.done) return { ok: true };
        await tx
          .update(socAlerts)
          .set({
            playbookDone: input.done
              ? [...alert.playbookDone, step.id]
              : alert.playbookDone.filter((s) => s !== step.id),
          })
          .where(eq(socAlerts.id, alert.id));
        await logEvent(tx, {
          alertId: alert.id,
          actor: ctx.actor,
          type: "playbook",
          detail: `${input.done ? "Completed" : "Reopened"} step: ${step.title}`,
        });
        return { ok: true };
      }),
    ),

  /** Queues a command. The vehicle app collects it and the car confirms by changing state. */
  respond: socProcedure("respond")
    .input(alertInput.extend({ action: z.enum(SOC_ACTIONS), reason: writtenText(500) }))
    .mutation(async ({ ctx, input }) => {
      try {
        return await ctx.db.transaction(async (tx) => {
          const alert = await lockUnresolved(tx, input.id);
          const blocker = socActionBlocker(input.action, { ...alert, live: isLive(alert) });
          if (blocker) throw new TRPCError({ code: "CONFLICT", message: blocker });
          const now = new Date();
          await tx
            .update(socActions)
            .set({ status: "expired", finishedAt: now })
            .where(
              and(
                eq(socActions.alertId, alert.id),
                eq(socActions.status, "pending"),
                lt(socActions.requestedAt, new Date(now.getTime() - SOC_ACTION_TIMEOUT_MS)),
              ),
            );
          await tx.insert(socActions).values({
            alertId: alert.id,
            type: input.action,
            reason: input.reason,
            requestedBy: ctx.actor.id,
          });
          await tx
            .update(socAlerts)
            .set({ caseStatus: "investigating", assigneeId: alert.assigneeId ?? ctx.actor.id })
            .where(eq(socAlerts.id, alert.id));
          await logEvent(tx, {
            alertId: alert.id,
            actor: ctx.actor,
            type: "action",
            detail: `Requested: ${SOC_ACTION_LABEL[input.action].toLowerCase()}. Reason: ${input.reason}`,
          });
          return { ok: true };
        });
      } catch (error) {
        if (isUniqueViolation(error))
          throw new TRPCError({
            code: "CONFLICT",
            message: "A command is already waiting for this vehicle.",
          });
        throw error;
      }
    }),

  resolve: socProcedure("resolve")
    .input(alertInput.extend({ resolution: z.enum(RESOLUTIONS), summary: writtenText(2000) }))
    .mutation(({ ctx, input }) =>
      ctx.db.transaction(async (tx) => {
        const alert = await lockUnresolved(tx, input.id);
        if (alert.vehicleState === "open" && isLive(alert))
          throw new TRPCError({
            code: "CONFLICT",
            message: "This vehicle is still exposed. Isolate it before resolving the alert.",
          });
        await tx
          .update(socAlerts)
          .set({ caseStatus: "resolved", resolution: input.resolution, resolvedAt: new Date() })
          .where(eq(socAlerts.id, alert.id));
        await logEvent(tx, {
          alertId: alert.id,
          actor: ctx.actor,
          type: "resolved",
          detail: `Resolved as ${RESOLUTION_LABEL[input.resolution].toLowerCase()}. ${input.summary}`,
        });
        return { ok: true };
      }),
    ),

  reopen: socProcedure("resolve")
    .input(alertInput.extend({ reason: writtenText(500) }))
    .mutation(({ ctx, input }) =>
      ctx.db.transaction(async (tx) => {
        const alert = await lockAlert(tx, input.id);
        if (alert.caseStatus !== "resolved")
          throw new TRPCError({ code: "CONFLICT", message: "This alert is not resolved." });
        await tx
          .update(socAlerts)
          .set({
            caseStatus: alert.assigneeId ? "investigating" : "new",
            resolution: null,
            resolvedAt: null,
          })
          .where(eq(socAlerts.id, alert.id));
        await logEvent(tx, {
          alertId: alert.id,
          actor: ctx.actor,
          type: "reopened",
          detail: `Reopened. Reason: ${input.reason}`,
        });
        return { ok: true };
      }),
    ),

  /** The report itself is built in the browser; this records that the data left the SOC. */
  logExport: socProcedure("investigate")
    .input(alertInput)
    .mutation(({ ctx, input }) =>
      ctx.db.transaction(async (tx) => {
        const alert = await lockAlert(tx, input.id);
        await logEvent(tx, {
          alertId: alert.id,
          actor: ctx.actor,
          type: "export",
          detail: "Exported the incident report",
        });
        return { ok: true };
      }),
    ),

  vehicles: socProcedure("read").query(({ ctx }) => riskByVehicle(ctx.db)),

  vehicle: socProcedure("read")
    .input(z.object({ vehicleId: vehicleIdSchema }))
    .query(async ({ ctx, input }) => {
      const spec = getHeroVehicle(input.vehicleId);
      if (!spec) throw new TRPCError({ code: "NOT_FOUND", message: "This vehicle does not exist." });
      const [alerts, faults, updates, risk] = await Promise.all([
        ctx.db
          .select(alertWithAssignee)
          .from(socAlerts)
          .leftJoin(user, eq(user.id, socAlerts.assigneeId))
          .where(eq(socAlerts.vehicleId, spec.id))
          .orderBy(desc(socAlerts.detectedAt))
          .limit(50),
        ctx.db
          .select({
            id: incidents.id,
            dtc: incidents.dtc,
            severity: incidents.severity,
            status: incidents.status,
            createdAt: incidents.createdAt,
          })
          .from(incidents)
          .where(eq(incidents.vehicleId, spec.id))
          .orderBy(desc(incidents.createdAt))
          .limit(20),
        ctx.db
          .select({
            id: otaRollouts.id,
            fromVersion: otaRollouts.fromVersion,
            toVersion: otaRollouts.toVersion,
            stage: otaRollouts.stage,
            createdAt: otaRollouts.createdAt,
          })
          .from(otaRollouts)
          .where(eq(otaRollouts.vehicleId, spec.id))
          .orderBy(desc(otaRollouts.createdAt))
          .limit(20),
        riskByVehicle(ctx.db, spec.id),
      ]);
      return {
        spec,
        risk: risk[0]?.risk ?? 0,
        alerts: alerts.map((r) => toAlert(r.alert, r.assigneeName)),
        faults,
        updates,
      };
    }),

  /** Alerts per attack type in the last 30 days; the matrix maps them to techniques. */
  attackCounts: socProcedure("read").query(async ({ ctx }) => {
    const rows = await ctx.db
      .select({ kind: socAlerts.kind, total: count() })
      .from(socAlerts)
      .where(gte(socAlerts.detectedAt, new Date(Date.now() - 30 * DAY_MS)))
      .groupBy(socAlerts.kind);
    return ATTACK_KINDS.map((kind) => ({
      kind,
      total: rows.find((r) => r.kind === kind)?.total ?? 0,
    }));
  }),

  /** Everything a person did. What vehicles reported stays on each alert's timeline. */
  audit: socProcedure("audit")
    .input(
      z.object({
        cursor: pageInput,
        q: z.string().trim().max(80).optional(),
        type: z.string().trim().max(20).optional(),
        order: z.enum(["newest", "oldest"]).default("newest"),
      }),
    )
    .query(async ({ ctx, input }) => {
      const like = input.q ? `%${input.q.replace(/[\\%_]/g, "\\$&")}%` : undefined;
      const order =
        input.order === "oldest"
          ? [asc(socEvents.createdAt), asc(socEvents.id)]
          : [desc(socEvents.createdAt), asc(socEvents.id)];
      const where = and(
        isNotNull(socEvents.actorName),
        input.type ? eq(socEvents.type, input.type) : undefined,
        like
          ? or(
              ilike(socEvents.detail, like),
              ilike(socEvents.actorName, like),
              ilike(socAlerts.vehicleId, like),
            )
          : undefined,
      );
      const [events, [found]] = await Promise.all([
        ctx.db
          .select({
            id: socEvents.id,
            alertId: socEvents.alertId,
            vehicleId: socAlerts.vehicleId,
            actorName: socEvents.actorName,
            type: socEvents.type,
            detail: socEvents.detail,
            createdAt: socEvents.createdAt,
          })
          .from(socEvents)
          .leftJoin(socAlerts, eq(socAlerts.id, socEvents.alertId))
          .where(where)
          .orderBy(...order)
          .limit(PAGE_SIZE)
          .offset(input.cursor * PAGE_SIZE),
        ctx.db
          .select({ total: count() })
          .from(socEvents)
          .leftJoin(socAlerts, eq(socAlerts.id, socEvents.alertId))
          .where(where),
      ]);
      return { events, total: found?.total ?? 0, pageSize: PAGE_SIZE };
    }),

  team: socProcedure("manage").query(async ({ ctx }) => {
    const rows = await ctx.db
      .select({
        id: user.id,
        name: user.name,
        email: user.email,
        role: socMembers.role,
        createdAt: user.createdAt,
      })
      .from(user)
      .leftJoin(socMembers, eq(socMembers.userId, user.id))
      // People waiting for access come first.
      .orderBy(desc(isNull(socMembers.role)), desc(user.createdAt))
      .limit(500);
    return rows.map((r) => {
      const fixed = isFixedAdmin(ctx, r.email);
      return { ...r, role: fixed ? ("admin" as const) : r.role, fixed };
    });
  }),

  setRole: socProcedure("manage")
    .input(z.object({ userId: z.string().max(100), role: socRoleSchema.nullable() }))
    .mutation(({ ctx, input }) =>
      ctx.db.transaction(async (tx) => {
        if (input.userId === ctx.actor.id)
          throw new TRPCError({ code: "CONFLICT", message: "You cannot change your own role." });
        const [target] = await tx
          .select({ id: user.id, name: user.name, email: user.email })
          .from(user)
          .where(eq(user.id, input.userId));
        if (!target)
          throw new TRPCError({ code: "NOT_FOUND", message: "This account does not exist." });
        if (isFixedAdmin(ctx, target.email))
          throw new TRPCError({
            code: "CONFLICT",
            message: "This admin is set in the server settings and cannot be changed here.",
          });
        if (input.role)
          await tx
            .insert(socMembers)
            .values({ userId: target.id, role: input.role })
            .onConflictDoUpdate({
              target: socMembers.userId,
              set: { role: input.role, updatedAt: new Date() },
            });
        else await tx.delete(socMembers).where(eq(socMembers.userId, target.id));
        // Work must not stay with someone who can no longer do it.
        if (!socCan(input.role, "investigate"))
          await tx
            .update(socAlerts)
            .set({ assigneeId: null })
            .where(and(eq(socAlerts.assigneeId, target.id), unresolved));
        await logEvent(tx, {
          actor: ctx.actor,
          type: "role",
          detail: input.role
            ? `Set ${target.name} (${target.email}) to ${SOC_ROLE_INFO[input.role].label}`
            : `Removed access from ${target.name} (${target.email})`,
        });
        return { ok: true };
      }),
    ),
});
