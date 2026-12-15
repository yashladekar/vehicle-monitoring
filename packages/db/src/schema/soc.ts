import type { AlertReport } from "@vehicle-monitoring/voc-core/soc";
import { sql } from "drizzle-orm";
import {
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  real,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

import { user } from "./auth";
import { vehicles } from "./voc";

export const socRoleEnum = pgEnum("soc_role", ["viewer", "analyst", "lead", "admin"]);
export const attackKindEnum = pgEnum("attack_kind", ["flood", "fuzz", "replay"]);
export const socSeverityEnum = pgEnum("soc_severity", ["critical", "high", "medium"]);
export const vehicleStateEnum = pgEnum("soc_vehicle_state", ["open", "contained", "closed"]);
export const caseStatusEnum = pgEnum("soc_case_status", ["new", "investigating", "resolved"]);
export const resolutionEnum = pgEnum("soc_resolution", [
  "true_positive",
  "exercise",
  "false_positive",
]);
export const socActionEnum = pgEnum("soc_action_type", ["isolate", "evict_node"]);
export const socActionStatusEnum = pgEnum("soc_action_status", ["pending", "done", "expired"]);

const at = (name: string) => timestamp(name, { withTimezone: true });

/** Who may use the SOC. An account without a row has no access. */
export const socMembers = pgTable("soc_members", {
  userId: text("user_id")
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
  role: socRoleEnum("role").notNull(),
  updatedAt: at("updated_at").defaultNow().notNull(),
});

/**
 * Alerts from every demo session. They outlive a demo reset on purpose: the monitored side must not
 * be able to erase the security team's history.
 */
export const socAlerts = pgTable(
  "soc_alerts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** Works like a password for that browser's demo data, so SOC responses never include it. */
    demoSessionId: uuid("demo_session_id").notNull(),
    /** The alert's id in the reporting browser. */
    sourceId: uuid("source_id").notNull(),
    vehicleId: text("vehicle_id")
      .notNull()
      .references(() => vehicles.id),
    kind: attackKindEnum("kind").notNull(),
    severity: socSeverityEnum("severity").notNull(),
    vehicleState: vehicleStateEnum("vehicle_state").notNull(),
    caseStatus: caseStatusEnum("case_status").default("new").notNull(),
    resolution: resolutionEnum("resolution"),
    assigneeId: text("assignee_id").references(() => user.id, { onDelete: "set null" }),
    findings: jsonb("findings").$type<AlertReport["findings"]>().notNull(),
    context: jsonb("context").$type<AlertReport["context"]>().notNull(),
    /** Simulation seconds, so they stay right when the demo runs faster than real time. */
    detectedInS: real("detected_in_s"),
    containedInS: real("contained_in_s"),
    blockedFrames: integer("blocked_frames").default(0).notNull(),
    playbookDone: text("playbook_done").array().default([]).notNull(),
    detectedAt: at("detected_at").defaultNow().notNull(),
    lastSeenAt: at("last_seen_at").defaultNow().notNull(),
    resolvedAt: at("resolved_at"),
  },
  (t) => [
    uniqueIndex("soc_alerts_source_unique").on(t.demoSessionId, t.sourceId),
    index("soc_alerts_detected_idx").on(t.detectedAt),
    // The SOC counts and lists open alerts every few seconds; resolved ones are most of the table.
    index("soc_alerts_unresolved_idx").on(t.detectedAt).where(sql`${t.caseStatus} <> 'resolved'`),
    index("soc_alerts_vehicle_idx").on(t.vehicleId, t.detectedAt),
  ],
);

/** Commands waiting for, or confirmed by, a vehicle. */
export const socActions = pgTable(
  "soc_actions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    alertId: uuid("alert_id")
      .notNull()
      .references(() => socAlerts.id, { onDelete: "cascade" }),
    type: socActionEnum("type").notNull(),
    status: socActionStatusEnum("status").default("pending").notNull(),
    reason: text("reason").notNull(),
    requestedBy: text("requested_by").references(() => user.id, { onDelete: "set null" }),
    requestedAt: at("requested_at").defaultNow().notNull(),
    finishedAt: at("finished_at"),
  },
  (t) => [
    index("soc_actions_alert_idx").on(t.alertId),
    uniqueIndex("soc_actions_pending_unique")
      .on(t.alertId)
      .where(sql`${t.status} = 'pending'`),
  ],
);

/** Append-only. Rows with an alert form its timeline; rows with an actor form the audit log. */
export const socEvents = pgTable(
  "soc_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    alertId: uuid("alert_id").references(() => socAlerts.id, { onDelete: "set null" }),
    actorId: text("actor_id").references(() => user.id, { onDelete: "set null" }),
    /** Kept as text so the record still names the person after their account is gone. */
    actorName: text("actor_name"),
    type: text("type").notNull(),
    detail: text("detail").notNull(),
    createdAt: at("created_at").defaultNow().notNull(),
  },
  (t) => [
    index("soc_events_alert_idx").on(t.alertId, t.createdAt),
    index("soc_events_created_idx").on(t.createdAt),
  ],
);
