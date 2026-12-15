import { randomUUID } from "node:crypto";

import { TRPCError } from "@trpc/server";
import { getHTTPStatusCodeFromError } from "@trpc/server/http";
import { workspaces } from "@vehicle-monitoring/db/schema/workspace";
import {
  type ApiScope,
  DTC_CATALOG,
  dtcCodeSchema,
  geofenceKindSchema,
  H3_RES,
  hazardKindSchema,
  HERO_FLEET,
  heroVehicleSchema,
  MAX_GEOFENCE_RINGS,
  obdReadingsSchema,
  partRequestStateSchema,
  partSourceSchema,
  rolloutStageSchema,
  vehicleIdSchema,
  vssSignalsSchema,
  WORKSPACE_EVENT_TYPES,
} from "@vehicle-monitoring/voc-core";
import { eq } from "drizzle-orm";
import { latLngToCell } from "h3-js";
import { z } from "zod";

import { authenticateKey, createRateLimiter } from "./api-keys";
import type { Context } from "./context";
import { t } from "./index";
import { ingestTelemetry } from "./ingest";
import { appRouter } from "./routers/index";

/**
 * The public API for other applications. Each route is a thin, stable shape over the same procedures
 * the web app uses, so rules, access checks and events live in one place. Adding a route here also
 * adds it to the server and to the OpenAPI document.
 */

export const REST_PREFIX = "/api/v1";
/** Enough for several cars posting every second. */
const CALLS_PER_MINUTE = 600;

const createCaller = t.createCallerFactory(appRouter);
type Api = {
  call: ReturnType<typeof createCaller>;
  ctx: Context;
  /** The key's workspace, in the shape procedures expect. */
  scope: { demoSessionId: string };
};

type Route = {
  method: "GET" | "POST" | "DELETE";
  /** Parameters are written `{name}`, as in OpenAPI. */
  path: string;
  summary: string;
  scope: ApiScope;
  input: z.ZodObject;
  output: z.ZodType;
  status: number;
  run: (api: Api, input: never) => Promise<unknown>;
};
/** Ties the input and output types of one route together; the list then only needs the general shape. */
const route = <I extends z.ZodObject, O extends z.ZodType>(r: {
  method: Route["method"];
  path: string;
  summary: string;
  scope: ApiScope;
  input?: I;
  output: O;
  status?: number;
  run: (api: Api, input: z.output<I>) => Promise<z.input<O>>;
}): Route => ({ status: 200, ...r, input: r.input ?? z.object({}) }) as Route;

const time = z
  .date()
  .transform((d) => d.toISOString())
  .pipe(z.iso.datetime());
const list = <T extends z.ZodType>(item: T) => z.object({ data: z.array(item) });
const one = <T extends z.ZodType>(item: T) => z.object({ data: item });
const limit = z.coerce.number().int().min(1).max(100).default(30);
const position = {
  lat: z.number().min(-85).max(85),
  lng: z.number().min(-180).max(180),
};
const streetCell = (p: { lat: number; lng: number }) => latLngToCell(p.lat, p.lng, H3_RES.street);
const created = one(z.object({ id: z.uuid() }));

const geofence = z.object({
  id: z.uuid(),
  name: z.string(),
  kind: geofenceKindSchema,
  center: z.string().describe("H3 cell, resolution 9"),
  rings: z.number().int(),
  limitKph: z.number().int().nullable(),
});

export const ROUTES: Route[] = [
  route({
    method: "GET",
    path: "/workspace",
    summary: "The workspace this key belongs to",
    scope: "fleet:read",
    output: one(
      z.object({
        id: z.uuid(),
        name: z.string(),
        home: z.object(position).nullable().describe("Null when the fleet drives in the demo city"),
      }),
    ),
    run: async ({ ctx, scope }) => {
      const [w] = await ctx.db
        .select()
        .from(workspaces)
        .where(eq(workspaces.id, scope.demoSessionId));
      const { id, name, homeLat: lat, homeLng: lng } = w!;
      return { data: { id, name, home: lat === null || lng === null ? null : { lat, lng } } };
    },
  }),
  route({
    method: "GET",
    path: "/vehicles",
    summary: "Vehicles in the fleet",
    scope: "fleet:read",
    output: list(heroVehicleSchema),
    run: async () => ({ data: [...HERO_FLEET] }),
  }),
  route({
    method: "GET",
    path: "/vehicles/{vehicleId}",
    summary: "One vehicle with its recent faults, updates and garage visits",
    scope: "fleet:read",
    input: z.object({ vehicleId: vehicleIdSchema }),
    output: one(
      heroVehicleSchema.extend({
        openFaults: z.array(z.string()),
        healthScore: z.number().nullable().describe("From the newest health passport"),
        updates: z.array(z.object({ version: z.string(), stage: rolloutStageSchema, at: time })),
        visits: z.array(
          z.object({ dtc: z.string(), status: z.string(), partName: z.string(), slot: time }),
        ),
      }),
    ),
    run: async ({ call, scope }, { vehicleId }) => {
      const found = await call.vehicle.inspect({ ...scope, vehicleId });
      return {
        data: {
          ...found.vehicle,
          openFaults: found.incidents.filter((i) => i.status !== "resolved").map((i) => i.dtc),
          healthScore: found.passport?.score ?? null,
          updates: found.rollouts.map((r) => ({
            version: r.toVersion,
            stage: r.stage,
            at: r.createdAt,
          })),
          visits: found.orders,
        },
      };
    },
  }),
  route({
    method: "GET",
    path: "/incidents",
    summary: "Vehicle faults, newest first",
    scope: "fleet:read",
    input: z.object({ limit }),
    output: list(
      z.object({
        id: z.uuid(),
        vehicleId: z.string(),
        dtc: z.string(),
        severity: z.enum(["warning", "critical"]),
        status: z.enum(["open", "scheduled", "resolved"]),
        cell: z.string().describe("H3 cell, resolution 9"),
        speedKph: z.number(),
        createdAt: time,
        resolvedAt: time.nullable(),
      }),
    ),
    run: async ({ call, scope }, input) => ({
      data: await call.fleet.listIncidents({ ...scope, ...input }),
    }),
  }),
  route({
    method: "POST",
    path: "/incidents",
    summary: "Report a vehicle fault",
    scope: "fleet:write",
    status: 201,
    input: z.object({
      id: z.uuid().optional().describe("Choose one to make retries safe"),
      vehicleId: vehicleIdSchema,
      dtc: dtcCodeSchema.describe(
        Object.entries(DTC_CATALOG)
          .map(([code, d]) => `${code}: ${d.title}`)
          .join("; "),
      ),
      ...position,
      speedKph: z.number().min(0).max(400).default(0),
      busLoadPct: z.number().min(0).max(100).default(0),
    }),
    output: created,
    run: async ({ call, scope }, { lat, lng, id = randomUUID(), ...input }) => ({
      data: await call.fleet.reportIncident({ ...scope, ...input, id, cell: streetCell({ lat, lng }) }),
    }),
  }),
  route({
    method: "POST",
    path: "/incidents/{id}/resolve",
    summary: "Close a fault that cleared on its own",
    scope: "fleet:write",
    input: z.object({ id: z.uuid() }),
    output: created,
    run: async ({ call, scope }, { id }) => {
      await call.fleet.closeIncident({ ...scope, id });
      return { data: { id } };
    },
  }),
  route({
    method: "GET",
    path: "/hazards",
    summary: "Road hazards, newest first",
    scope: "fleet:read",
    output: list(
      z.object({
        id: z.uuid(),
        kind: hazardKindSchema,
        ...position,
        reportedBy: z.string(),
        confirmations: z.number().int(),
        createdAt: time,
      }),
    ),
    run: async ({ call, scope }) => ({ data: await call.fleet.listHazards(scope) }),
  }),
  route({
    method: "POST",
    path: "/hazards",
    summary: "Report a road hazard. A second report close by confirms the first.",
    scope: "fleet:write",
    status: 201,
    input: z.object({ vehicleId: vehicleIdSchema, kind: hazardKindSchema, ...position }),
    output: one(z.object({ id: z.uuid(), confirmations: z.number().int() })),
    run: async ({ call, scope }, { vehicleId, ...hazard }) => ({
      data: await call.fleet.reportHazard({
        ...scope,
        hazard: { ...hazard, id: randomUUID(), cell: streetCell(hazard), reportedBy: vehicleId },
      }),
    }),
  }),
  route({
    method: "GET",
    path: "/geofences",
    summary: "Zones drawn in this workspace",
    scope: "fleet:read",
    output: list(geofence),
    run: async ({ call, scope }) => ({ data: await call.geofence.list(scope) }),
  }),
  route({
    method: "POST",
    path: "/geofences",
    summary: "Add a zone",
    scope: "fleet:write",
    status: 201,
    input: z.object({
      name: z.string().trim().min(1).max(40),
      kind: geofenceKindSchema,
      ...position,
      rings: z.number().int().min(0).max(MAX_GEOFENCE_RINGS).default(1)
        .describe("Size: cells about 350 m wide around the middle one"),
      limitKph: z.number().int().min(10).max(120).nullable().default(null)
        .describe("Needed for speed zones, and only for those"),
    }),
    output: created,
    run: async ({ call, scope }, { lat, lng, ...zone }) => ({
      data: await call.geofence.create({
        ...scope,
        zone: { ...zone, id: randomUUID(), center: streetCell({ lat, lng }) },
      }),
    }),
  }),
  route({
    method: "DELETE",
    path: "/geofences/{id}",
    summary: "Remove a zone",
    scope: "fleet:write",
    input: z.object({ id: z.uuid() }),
    output: created,
    run: async ({ call, scope }, { id }) => {
      await call.geofence.remove({ ...scope, id });
      return { data: { id } };
    },
  }),
  route({
    method: "GET",
    path: "/rollouts",
    summary: "Software updates, newest first",
    scope: "fleet:read",
    output: list(
      z.object({
        id: z.uuid(),
        vehicleId: z.string(),
        fromVersion: z.string(),
        toVersion: z.string(),
        stage: rolloutStageSchema,
        percent: z.number().int(),
        zoneFleet: z.number().int(),
        reason: z.string().nullable(),
        createdAt: time,
        finishedAt: time.nullable(),
      }),
    ),
    run: async ({ call, scope }) => ({ data: await call.ota.list(scope) }),
  }),
  route({
    method: "GET",
    path: "/service-orders",
    summary: "Garage visits that are booked and not completed",
    scope: "fleet:read",
    output: list(
      z.object({
        id: z.uuid(),
        vehicleId: z.string(),
        vin: z.string(),
        dtc: z.string(),
        sku: z.string(),
        partName: z.string(),
        garageName: z.string(),
        slot: time,
        quoteUsd: z.number().int(),
      }),
    ),
    run: async ({ call, scope }) => ({ data: await call.service.listOpenOrders(scope) }),
  }),
  route({
    method: "GET",
    path: "/part-requests",
    summary: "Replacement parts, newest first: who approved them, where they come from and where they are",
    scope: "fleet:read",
    input: z.object({ vehicleId: vehicleIdSchema.optional(), limit }),
    output: list(
      z.object({
        id: z.uuid(),
        vehicleId: z.string(),
        vin: z.string(),
        dtc: z.string(),
        sku: z.string(),
        partName: z.string(),
        state: partRequestStateSchema,
        source: partSourceSchema.nullable(),
        garageName: z.string().nullable(),
        readyAt: time.nullable(),
        expiresAt: time,
        createdAt: time,
        ticket: z
          .object({
            id: z.uuid(),
            reference: z.string(),
            status: z.enum(["open", "fulfilled", "cancelled"]),
            dueAt: time,
            fulfilledAt: time.nullable(),
          })
          .nullable(),
        steps: z.array(z.object({ kind: z.string(), note: z.string(), actor: z.string(), createdAt: time })),
      }),
    ),
    run: async ({ call, scope }, input) => ({ data: await call.parts.list({ ...scope, ...input }) }),
  }),
  route({
    method: "POST",
    path: "/manufacturing-tickets/{ticketId}/fulfil",
    summary: "For manufacturing: the ordered part is made and on its way to the garage",
    scope: "fleet:write",
    input: z.object({ ticketId: z.uuid() }),
    output: created,
    run: async ({ call, scope }, { ticketId }) => {
      await call.parts.fulfilTicket({ ...scope, ticketId });
      return { data: { id: ticketId } };
    },
  }),
  route({
    method: "GET",
    path: "/events",
    summary: "The event log, oldest first. Pass the last cursor as `after` to get what is new.",
    scope: "events:read",
    input: z.object({ after: z.coerce.number().int().min(0).default(0), limit }),
    output: z.object({
      data: z.array(
        z.object({
          id: z.uuid(),
          seq: z.number().int(),
          type: z.enum(WORKSPACE_EVENT_TYPES),
          workspaceId: z.uuid(),
          actor: z.string(),
          createdAt: z.iso.datetime(),
          data: z.record(z.string(), z.unknown()),
        }),
      ),
      cursor: z.number().int(),
    }),
    run: async ({ call, scope }, input) => {
      const { events, cursor } = await call.workspace.events({ ...scope, ...input });
      return { data: events, cursor };
    },
  }),
  route({
    method: "POST",
    path: "/telemetry",
    summary: "Send readings from a real car, about once a second",
    scope: "telemetry:write",
    status: 202,
    input: z.object({
      vehicleId: vehicleIdSchema,
      obd: obdReadingsSchema.optional().describe("OBD-II mode 01 values, already decoded"),
      vss: vssSignalsSchema.optional().describe("COVESA VSS paths. They win over obd."),
    }),
    output: one(z.object({ accepted: z.array(z.string()) })),
    run: async ({ ctx, scope }, input) => {
      const { status, body } = await ingestTelemetry(ctx.db, input, scope.demoSessionId);
      if (status === 202) return { data: body as { accepted: string[] } };
      const { error, details } = body as { error: string; details?: object };
      throw new TRPCError({
        code: status === 404 ? "NOT_FOUND" : "BAD_REQUEST",
        message: details ? `${error}: ${JSON.stringify(details)}` : error,
      });
    },
  }),
];

// --- Handling --------------------------------------------------------------

export type RestRequest = {
  authorization?: string;
  /** Path and query parameters and the JSON body. */
  params?: unknown;
  query?: unknown;
  body?: unknown;
};
export type RestResponse = { status: number; body: unknown; headers?: Record<string, string> };

const failure = (status: number, code: string, message: string, details?: unknown) => ({
  status,
  body: { error: { code, message, details } },
});

const WRONG_VALUES = "Some values are missing or wrong.";
const overLimit = createRateLimiter(CALLS_PER_MINUTE);

export async function handleRest(
  base: Omit<Context, "session" | "apiKey">,
  { scope, input, output, status, run }: Route,
  request: RestRequest,
): Promise<RestResponse> {
  const key = await authenticateKey(base.db, request.authorization);
  if (!key)
    return {
      ...failure(401, "UNAUTHORIZED", "Send a valid API key as `Authorization: Bearer voc_…`."),
      headers: { "www-authenticate": "Bearer" },
    };
  const wait = overLimit(key.id);
  if (wait > 0)
    return {
      ...failure(429, "TOO_MANY_REQUESTS", `Too many calls. Try again in ${wait} s.`),
      headers: { "retry-after": String(wait) },
    };
  if (!key.scopes.includes(scope))
    return failure(403, "FORBIDDEN", `This key does not have the ${scope} permission.`);

  const { body, query, params } = request;
  if (body !== undefined && body !== null && (typeof body !== "object" || Array.isArray(body)))
    return failure(400, "BAD_REQUEST", "Send a JSON object.");
  const parsed = input.safeParse({ ...(body ?? {}), ...(query ?? {}), ...(params ?? {}) });
  if (!parsed.success)
    return failure(400, "BAD_REQUEST", WRONG_VALUES, z.flattenError(parsed.error));

  const ctx: Context = { ...base, session: null, apiKey: key };
  try {
    const result = await run(
      { call: createCaller(ctx), ctx, scope: { demoSessionId: key.workspaceId } },
      parsed.data as never,
    );
    // Also drops every field the public shape does not name.
    return { status, body: output.parse(result) };
  } catch (error) {
    if (error instanceof TRPCError && error.cause instanceof z.ZodError)
      return failure(400, error.code, WRONG_VALUES, z.flattenError(error.cause));
    if (error instanceof TRPCError && error.code !== "INTERNAL_SERVER_ERROR")
      return failure(getHTTPStatusCodeFromError(error), error.code, error.message);
    throw error;
  }
}

// --- OpenAPI ---------------------------------------------------------------

const json = (schema: z.ZodType, io: "input" | "output") => {
  const { $schema: _, ...rest } = z.toJSONSchema(schema, { io, unrepresentable: "any" });
  return rest;
};

export function openApiDocument(serverUrl: string) {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const r of ROUTES) {
    const { properties = {}, required = [] } = json(r.input, "input");
    const inPath = [...r.path.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!);
    // What is not in the path goes into the query of a read, or the body of a write.
    const rest = Object.keys(properties).filter((name) => !inPath.includes(name));
    const asBody = r.method === "POST" && rest.length > 0;
    const parameters = [...inPath, ...(asBody ? [] : rest)].map((name) => ({
      name,
      in: inPath.includes(name) ? "path" : "query",
      required: inPath.includes(name) || required.includes(name),
      schema: properties[name],
    }));
    (paths[r.path] ??= {})[r.method.toLowerCase()] = {
      summary: r.summary,
      operationId: `${r.method.toLowerCase()}${r.path.replace(/[/{-]+(\w)/g, (_m, c: string) => c.toUpperCase()).replace(/\W/g, "")}`,
      description: `Needs the \`${r.scope}\` permission.`,
      parameters,
      ...(asBody && {
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: Object.fromEntries(rest.map((name) => [name, properties[name]])),
                required: required.filter((name) => rest.includes(name)),
              },
            },
          },
        },
      }),
      responses: {
        [r.status]: {
          description: "OK",
          content: { "application/json": { schema: json(r.output, "output") } },
        },
        default: { $ref: "#/components/responses/Error" },
      },
    };
  }
  return {
    openapi: "3.1.0",
    info: {
      title: "Vehicle Operation Control API",
      version: "1.0.0",
      description: "Connects other applications to one workspace. Owners create keys in the web app.",
    },
    servers: [{ url: serverUrl }],
    security: [{ apiKey: [] }],
    paths,
    components: {
      securitySchemes: { apiKey: { type: "http", scheme: "bearer" } },
      responses: {
        Error: {
          description: "The request was not carried out",
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["error"],
                properties: {
                  error: {
                    type: "object",
                    required: ["code", "message"],
                    properties: {
                      code: { type: "string" },
                      message: { type: "string" },
                      details: {},
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
  };
}
