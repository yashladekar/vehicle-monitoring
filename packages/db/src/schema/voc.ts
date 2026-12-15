import type { Wear } from "@vehicle-monitoring/voc-core/health";
import type { LiveSample } from "@vehicle-monitoring/voc-core/ingest";
import type { CanaryHealth } from "@vehicle-monitoring/voc-core/ota";
import {
  OPEN_PART_REQUEST_STATES,
  PART_REQUEST_STATES,
  PART_SOURCES,
  type PartStepKind,
} from "@vehicle-monitoring/voc-core/parts";
import { inArray, sql } from "drizzle-orm";
import {
  bigserial,
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  real,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

/**
 * Every durable record except the vehicle registry belongs to a demo session: an anonymous id the
 * browser generates. Concurrent presentations share a database without seeing each other's faults.
 */

export const powertrainEnum = pgEnum("powertrain", ["ICE", "EV"]);
export const severityEnum = pgEnum("incident_severity", ["warning", "critical"]);
export const incidentStatusEnum = pgEnum("incident_status", ["open", "scheduled", "resolved"]);
export const rolloutStageEnum = pgEnum("ota_stage", [
  "blocked",
  "canary",
  "promoted",
  "rolled_back",
]);
export const orderStatusEnum = pgEnum("garage_order_status", ["booked", "completed", "cancelled"]);
export const partRequestStateEnum = pgEnum("part_request_state", PART_REQUEST_STATES);
export const partSourceEnum = pgEnum("part_source", PART_SOURCES);
export const ticketStatusEnum = pgEnum("manufacturing_ticket_status", ["open", "fulfilled", "cancelled"]);
export const approvalRoleEnum = pgEnum("approval_role", ["homologation", "cybersecurity"]);
export const geofenceKindEnum = pgEnum("geofence_kind", ["speed_limit", "low_emission"]);
export const hazardKindEnum = pgEnum("hazard_kind", [
  "pothole",
  "black_ice",
  "debris",
  "waterlogging",
]);

const createdAt = () => timestamp("created_at", { withTimezone: true }).defaultNow().notNull();

export const vehicles = pgTable("vehicles", {
  id: text("id").primaryKey(),
  vin: text("vin").notNull().unique(),
  model: text("model").notNull(),
  modelCode: text("model_code").notNull(),
  powertrain: powertrainEnum("powertrain").notNull(),
  factoryFirmware: text("factory_firmware").notNull(),
  createdAt: createdAt(),
});

export const incidents = pgTable(
  "incidents",
  {
    id: uuid("id").primaryKey(),
    demoSessionId: uuid("demo_session_id").notNull(),
    vehicleId: text("vehicle_id")
      .notNull()
      .references(() => vehicles.id),
    dtc: text("dtc").notNull(),
    severity: severityEnum("severity").notNull(),
    status: incidentStatusEnum("status").default("open").notNull(),
    /** Street-level (resolution 9) and district (resolution 7) cells. */
    cell: text("cell").notNull(),
    district: text("district").notNull(),
    speedKph: real("speed_kph").notNull(),
    busLoadPct: real("bus_load_pct").notNull(),
    createdAt: createdAt(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  },
  (t) => [
    index("incidents_session_created_idx").on(t.demoSessionId, t.createdAt),
    index("incidents_session_vehicle_idx").on(t.demoSessionId, t.vehicleId),
  ],
);

export const otaRollouts = pgTable(
  "ota_rollouts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    demoSessionId: uuid("demo_session_id").notNull(),
    vehicleId: text("vehicle_id")
      .notNull()
      .references(() => vehicles.id),
    incidentId: uuid("incident_id").references(() => incidents.id, { onDelete: "set null" }),
    district: text("district").notNull(),
    fromVersion: text("from_version").notNull(),
    toVersion: text("to_version").notNull(),
    stage: rolloutStageEnum("stage").notNull(),
    percent: integer("percent").notNull(),
    zoneFleet: integer("zone_fleet").notNull(),
    /** UDS negative response code when the safe-state check refused the flash. */
    nrc: text("nrc"),
    reason: text("reason"),
    gear: text("gear").notNull(),
    speedKph: real("speed_kph").notNull(),
    canaryHealth: jsonb("canary_health").$type<CanaryHealth>(),
    createdAt: createdAt(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (t) => [
    index("ota_rollouts_session_created_idx").on(t.demoSessionId, t.createdAt),
    index("ota_rollouts_session_vehicle_idx").on(t.demoSessionId, t.vehicleId),
  ],
);

export const garageOrders = pgTable(
  "garage_orders",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    demoSessionId: uuid("demo_session_id").notNull(),
    vehicleId: text("vehicle_id")
      .notNull()
      .references(() => vehicles.id),
    incidentId: uuid("incident_id").references(() => incidents.id, { onDelete: "set null" }),
    dtc: text("dtc").notNull(),
    vin: text("vin").notNull(),
    sku: text("sku").notNull(),
    partName: text("part_name").notNull(),
    garageId: text("garage_id").notNull(),
    slot: timestamp("slot", { withTimezone: true }).notNull(),
    quoteUsd: integer("quote_usd").notNull(),
    /** False when the part was brought in for this visit, so the garage's own stock is untouched. */
    fromStock: boolean("from_stock").default(true).notNull(),
    status: orderStatusEnum("status").default("booked").notNull(),
    createdAt: createdAt(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (t) => [
    index("garage_orders_session_vehicle_idx").on(t.demoSessionId, t.vehicleId),
    uniqueIndex("garage_orders_slot_unique")
      .on(t.demoSessionId, t.garageId, t.slot)
      .where(sql`${t.status} = 'booked'`),
    uniqueIndex("garage_orders_open_fault_unique")
      .on(t.demoSessionId, t.vehicleId, t.dtc)
      .where(sql`${t.status} = 'booked'`),
  ],
);

/** A replacement part on its way through the state machine in `voc-core/parts`. */
export const partRequests = pgTable(
  "part_requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    demoSessionId: uuid("demo_session_id").notNull(),
    vehicleId: text("vehicle_id")
      .notNull()
      .references(() => vehicles.id),
    incidentId: uuid("incident_id").references(() => incidents.id, { onDelete: "set null" }),
    dtc: text("dtc").notNull(),
    vin: text("vin").notNull(),
    sku: text("sku").notNull(),
    partName: text("part_name").notNull(),
    state: partRequestStateEnum("state").default("awaiting_approval").notNull(),
    source: partSourceEnum("source"),
    /** Where the part is held, or where it is being sent. */
    garageId: text("garage_id"),
    garageOrderId: uuid("garage_order_id").references(() => garageOrders.id, {
      onDelete: "set null",
    }),
    /** When a part on its way reaches the garage. */
    readyAt: timestamp("ready_at", { withTimezone: true }),
    /** When an unanswered request lapses. */
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("part_requests_session_created_idx").on(t.demoSessionId, t.createdAt),
    uniqueIndex("part_requests_open_fault_unique")
      .on(t.demoSessionId, t.vehicleId, t.dtc)
      .where(inArray(t.state, [...OPEN_PART_REQUEST_STATES])),
  ],
);

/** Append-only history of each request. */
export const partRequestSteps = pgTable(
  "part_request_steps",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    demoSessionId: uuid("demo_session_id").notNull(),
    partRequestId: uuid("part_request_id")
      .notNull()
      .references(() => partRequests.id, { onDelete: "cascade" }),
    kind: text("kind").$type<PartStepKind>().notNull(),
    note: text("note").notNull(),
    actor: text("actor").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .default(sql`clock_timestamp()`)
      .notNull(),
    /** Insertion order. Steps written in one transaction can share a timestamp. */
    seq: bigserial("seq", { mode: "number" }).notNull(),
  },
  (t) => [index("part_request_steps_request_idx").on(t.partRequestId, t.seq)],
);

/** Raised when neither a garage nor the warehouse has the part. */
export const manufacturingTickets = pgTable(
  "manufacturing_tickets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    demoSessionId: uuid("demo_session_id").notNull(),
    partRequestId: uuid("part_request_id")
      .notNull()
      .references(() => partRequests.id, { onDelete: "cascade" }),
    reference: text("reference").notNull(),
    vin: text("vin").notNull(),
    sku: text("sku").notNull(),
    partName: text("part_name").notNull(),
    /** Where the finished part is delivered. */
    garageId: text("garage_id").notNull(),
    status: ticketStatusEnum("status").default("open").notNull(),
    dueAt: timestamp("due_at", { withTimezone: true }).notNull(),
    createdAt: createdAt(),
    fulfilledAt: timestamp("fulfilled_at", { withTimezone: true }),
  },
  (t) => [
    index("manufacturing_tickets_session_created_idx").on(t.demoSessionId, t.createdAt),
    uniqueIndex("manufacturing_tickets_request_unique").on(t.partRequestId),
  ],
);

export type PassportSnapshot = {
  wear: Wear;
  openFaults: string[];
  odometerKm: number;
  firmware: string;
  incidentsTotal: number;
  incidentsResolved: number;
  servicesCompleted: number;
};

export const healthPassports = pgTable(
  "health_passports",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    demoSessionId: uuid("demo_session_id").notNull(),
    vehicleId: text("vehicle_id")
      .notNull()
      .references(() => vehicles.id),
    vin: text("vin").notNull(),
    score: integer("score").notNull(),
    snapshot: jsonb("snapshot").$type<PassportSnapshot>().notNull(),
    /** SHA-256 over the canonical passport content. */
    fingerprint: text("fingerprint").notNull(),
    issuedAt: timestamp("issued_at", { withTimezone: true }).notNull(),
  },
  (t) => [index("health_passports_session_vehicle_idx").on(t.demoSessionId, t.vehicleId)],
);

/**
 * Newest readings from each real car. It is a mailbox, not a history: the server has no memory
 * between requests, so this is how a reading posted by a car reaches the browser.
 */
export const liveTelemetry = pgTable(
  "live_telemetry",
  {
    demoSessionId: uuid("demo_session_id").notNull(),
    vehicleId: text("vehicle_id")
      .notNull()
      .references(() => vehicles.id),
    sample: jsonb("sample").$type<LiveSample>().notNull(),
    receivedAt: timestamp("received_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [primaryKey({ columns: [t.demoSessionId, t.vehicleId] })],
);

/** V2N cloud hazard memory. */
export const hazardZones = pgTable(
  "hazard_zones",
  {
    id: uuid("id").primaryKey(),
    demoSessionId: uuid("demo_session_id").notNull(),
    kind: hazardKindEnum("kind").notNull(),
    cell: text("cell").notNull(),
    lat: doublePrecision("lat").notNull(),
    lng: doublePrecision("lng").notNull(),
    reportedBy: text("reported_by")
      .notNull()
      .references(() => vehicles.id),
    confirmations: integer("confirmations").default(1).notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("hazard_zones_session_cell_kind_unique").on(t.demoSessionId, t.cell, t.kind)],
);

/** Release sign-offs. Each one covers a manifest digest, so changed content needs a new sign-off. */
export const otaApprovals = pgTable(
  "ota_approvals",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    demoSessionId: uuid("demo_session_id").notNull(),
    version: text("version").notNull(),
    manifestSha256: text("manifest_sha256").notNull(),
    role: approvalRoleEnum("role").notNull(),
    /** As typed by the demo user; it is not an authenticated identity. */
    approver: text("approver").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("ota_approvals_session_manifest_role_unique").on(
      t.demoSessionId,
      t.manifestSha256,
      t.role,
    ),
    // Two-person rule, held by the database so simultaneous requests cannot get around it.
    uniqueIndex("ota_approvals_session_manifest_approver_unique").on(
      t.demoSessionId,
      t.manifestSha256,
      sql`lower(${t.approver})`,
    ),
  ],
);

export const geofences = pgTable(
  "geofences",
  {
    id: uuid("id").primaryKey(),
    demoSessionId: uuid("demo_session_id").notNull(),
    name: text("name").notNull(),
    kind: geofenceKindEnum("kind").notNull(),
    center: text("center").notNull(),
    rings: integer("rings").notNull(),
    limitKph: integer("limit_kph"),
    createdAt: createdAt(),
  },
  (t) => [index("geofences_session_idx").on(t.demoSessionId)],
);
