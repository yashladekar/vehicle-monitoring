import type {
  ApiScope,
  WebhookFormat,
  WorkspaceEventType,
} from "@vehicle-monitoring/voc-core/workspace";
import { sql } from "drizzle-orm";
import {
  bigint,
  bigserial,
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";

import { user } from "./auth";

/**
 * Tenancy. Fleet records are scoped by `demo_session_id`. When that id is also a workspace, only its
 * members and API keys may use it; otherwise it is an anonymous demo that belongs to one browser.
 */

export const workspaceRoleEnum = pgEnum("workspace_role", ["owner", "operator", "viewer"]);
export const deliveryStatusEnum = pgEnum("webhook_delivery_status", [
  "pending",
  "delivered",
  "failed",
]);

const at = (name: string) => timestamp(name, { withTimezone: true });
const createdAt = () => at("created_at").defaultNow().notNull();
const workspaceId = () =>
  uuid("workspace_id")
    .notNull()
    .references(() => workspaces.id, { onDelete: "cascade" });

export const workspaces = pgTable("workspaces", {
  /** Also the `demo_session_id` of its fleet records. */
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  /** About a kilometre coarse. Both null for the demo city. */
  homeLat: doublePrecision("home_lat"),
  homeLng: doublePrecision("home_lng"),
  createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
  createdAt: createdAt(),
  /** The row stays after deletion, so the id never turns back into an open demo session. */
  deletedAt: at("deleted_at"),
});

export const workspaceMembers = pgTable(
  "workspace_members",
  {
    workspaceId: workspaceId(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    role: workspaceRoleEnum("role").notNull(),
    joinedAt: at("joined_at").defaultNow().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.userId] }),
    index("workspace_members_user_idx").on(t.userId),
  ],
);

/** Single-use links. Only a hash is kept, so a copy of the database cannot be used to join. */
export const workspaceInvites = pgTable(
  "workspace_invites",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: workspaceId(),
    tokenHash: text("token_hash").notNull().unique(),
    role: workspaceRoleEnum("role").notNull(),
    createdAt: createdAt(),
    expiresAt: at("expires_at").notNull(),
  },
  (t) => [index("workspace_invites_workspace_idx").on(t.workspaceId)],
);

/** Lets another application act for one workspace, within its scopes. */
export const apiKeys = pgTable(
  "api_keys",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: workspaceId(),
    name: text("name").notNull(),
    /** First characters of the key, so people can tell keys apart. */
    prefix: text("prefix").notNull(),
    keyHash: text("key_hash").notNull().unique(),
    scopes: text("scopes").array().$type<ApiScope>().notNull(),
    createdAt: createdAt(),
    lastUsedAt: at("last_used_at"),
  },
  (t) => [index("api_keys_workspace_idx").on(t.workspaceId)],
);

/** Append-only log of what happened in a workspace. Connected apps read it with a cursor. */
export const workspaceEvents = pgTable(
  "workspace_events",
  {
    seq: bigserial("seq", { mode: "number" }).primaryKey(),
    id: uuid("id").notNull().unique().defaultRandom(),
    workspaceId: workspaceId(),
    type: text("type").$type<WorkspaceEventType>().notNull(),
    /** Name of the person or API key behind it. */
    actor: text("actor").notNull(),
    /** Browser tab that caused it, so that tab can skip its own events. */
    origin: text("origin"),
    data: jsonb("data").$type<Record<string, unknown>>().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index("workspace_events_workspace_idx").on(t.workspaceId, t.seq),
    index("workspace_events_created_idx").on(t.createdAt),
  ],
);

export const webhooks = pgTable(
  "webhooks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: workspaceId(),
    url: text("url").notNull(),
    format: text("format").$type<WebhookFormat>().notNull(),
    /** Kept readable because every delivery is signed with it. Shown once. */
    secret: text("secret").notNull(),
    /** Empty means every event. */
    events: text("events").array().$type<WorkspaceEventType>().notNull(),
    enabled: boolean("enabled").default(true).notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("webhooks_workspace_idx").on(t.workspaceId)],
);

/** Outbox: written together with the event, so a crash between the two cannot lose a delivery. */
export const webhookDeliveries = pgTable(
  "webhook_deliveries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    webhookId: uuid("webhook_id")
      .notNull()
      .references(() => webhooks.id, { onDelete: "cascade" }),
    eventSeq: bigint("event_seq", { mode: "number" })
      .notNull()
      .references(() => workspaceEvents.seq, { onDelete: "cascade" }),
    status: deliveryStatusEnum("status").default("pending").notNull(),
    attempts: integer("attempts").default(0).notNull(),
    nextAttemptAt: at("next_attempt_at").defaultNow().notNull(),
    /** Outcome of the latest attempt, in words for the settings page. */
    result: text("result"),
  },
  (t) => [
    index("webhook_deliveries_due_idx").on(t.nextAttemptAt).where(sql`${t.status} = 'pending'`),
    index("webhook_deliveries_webhook_idx").on(t.webhookId, t.eventSeq),
    index("webhook_deliveries_event_idx").on(t.eventSeq),
  ],
);
