import { z } from "zod";

/**
 * A workspace is a fleet shared by several people and connected apps. Its records use the same
 * scope id as an anonymous demo session, so everything that works in a demo works in a workspace.
 */

export const WORKSPACE_ROLES = ["owner", "operator", "viewer"] as const;
export const workspaceRoleSchema = z.enum(WORKSPACE_ROLES);
export type WorkspaceRole = z.infer<typeof workspaceRoleSchema>;
export type WorkspacePermission = "read" | "operate" | "manage";

export const WORKSPACE_ROLE_INFO: Record<
  WorkspaceRole,
  { label: string; can: string; grants: readonly WorkspacePermission[] }
> = {
  owner: {
    label: "Owner",
    can: "Also invites people, manages connections and clears history",
    grants: ["read", "operate", "manage"],
  },
  operator: {
    label: "Operator",
    can: "Runs the fleet: faults, zones, updates and bookings",
    grants: ["read", "operate"],
  },
  viewer: { label: "Viewer", can: "Sees everything, changes nothing", grants: ["read"] },
};

export const workspaceCan = (role: WorkspaceRole, permission: WorkspacePermission) =>
  WORKSPACE_ROLE_INFO[role].grants.includes(permission);

export const workspaceNameSchema = z.string().trim().min(2).max(60);

/** Middle of the area the fleet drives in, about a kilometre coarse. Null is the demo city. */
export const workspaceHomeSchema = z
  .object({
    lat: z.number().min(-85).max(85),
    lng: z.number().min(-180).max(180),
  })
  .transform(({ lat, lng }) => ({ lat: Number(lat.toFixed(2)), lng: Number(lng.toFixed(2)) }));
export type WorkspaceHome = z.infer<typeof workspaceHomeSchema>;

// --- Connected apps --------------------------------------------------------

export const API_SCOPES = ["fleet:read", "fleet:write", "telemetry:write", "events:read"] as const;
export const apiScopeSchema = z.enum(API_SCOPES);
export type ApiScope = z.infer<typeof apiScopeSchema>;
export const API_SCOPE_LABEL: Record<ApiScope, string> = {
  "fleet:read": "Read vehicles, faults, hazards, zones, updates and bookings",
  "fleet:write": "Report and close faults, report hazards, change zones",
  "telemetry:write": "Send readings from real cars",
  "events:read": "Read the event log",
};

/** Everything a workspace announces, in the event log and to webhooks. */
export const WORKSPACE_EVENTS = {
  "incident.opened": "A vehicle fault was reported",
  "incident.resolved": "A vehicle fault was closed",
  "hazard.reported": "A road hazard was reported",
  "geofence.created": "A zone was added",
  "geofence.removed": "A zone was removed",
  "release.approved": "Someone signed off a release",
  "rollout.started": "A canary update started",
  "rollout.refused": "An update was refused because the car was not in a safe state",
  "rollout.promoted": "An update reached the whole zone",
  "rollout.rolled_back": "An update was rolled back",
  "service.booked": "A garage visit was booked",
  "service.completed": "A garage visit was completed",
  "parts.approval_requested": "A driver was asked to approve a replacement part",
  "parts.approved": "A driver approved a replacement part",
  "parts.declined": "A driver declined a replacement part",
  "parts.sourced": "A replacement part was found at a garage or the warehouse",
  "parts.arrived": "A replacement part reached the garage",
  "parts.ticket_raised": "A part was ordered from manufacturing",
  "parts.ticket_fulfilled": "Manufacturing delivered an ordered part",
  "passport.issued": "A health passport was issued",
  "security.alert": "An intrusion was detected or changed state",
  "workspace.reset": "The saved history was cleared",
} as const;
export type WorkspaceEventType = keyof typeof WORKSPACE_EVENTS;
export const WORKSPACE_EVENT_TYPES = Object.keys(WORKSPACE_EVENTS) as [
  WorkspaceEventType,
  ...WorkspaceEventType[],
];
export const workspaceEventTypeSchema = z.enum(WORKSPACE_EVENT_TYPES);

/** The shape connected apps receive, whether they poll the event log or get a webhook. */
export type WorkspaceEvent = {
  id: string;
  /** Grows with every event, so it doubles as the cursor for the event log. */
  seq: number;
  type: WorkspaceEventType;
  workspaceId: string;
  actor: string;
  createdAt: string;
  data: Record<string, unknown>;
};

export const WEBHOOK_FORMATS = ["standard", "slack"] as const;
export const webhookFormatSchema = z.enum(WEBHOOK_FORMATS);
export type WebhookFormat = z.infer<typeof webhookFormatSchema>;
export const WEBHOOK_FORMAT_LABEL: Record<WebhookFormat, string> = {
  standard: "Signed JSON",
  slack: "Slack message",
};
