import { TRPCError } from "@trpc/server";
import type { Database } from "@vehicle-monitoring/db";
import { vehicles } from "@vehicle-monitoring/db/schema/voc";
import { workspaceMembers, workspaces } from "@vehicle-monitoring/db/schema/workspace";
import {
  getHeroVehicle,
  type HeroVehicle,
  vehicleIdSchema,
  type WorkspacePermission,
  type WorkspaceRole,
  workspaceCan,
} from "@vehicle-monitoring/voc-core";
import { and, eq } from "drizzle-orm";
import { z } from "zod";

import type { Context } from "./context";
import { protectedProcedure, publicProcedure } from "./index";
import { dispatchWebhooks } from "./webhooks";

/**
 * Whose data a request works on. Every fleet record carries a scope id, and this module is the only
 * place that decides who may use one.
 */
export type Scope = {
  id: string;
  /** A demo belongs to whoever knows its random id. A workspace belongs to its members. */
  kind: "demo" | "workspace";
  role: WorkspaceRole;
  /** Name that goes on record for what this request does. */
  actor: string;
  origin?: string;
  /** Set once the request has logged events, so webhooks are only checked when needed. */
  recorded: boolean;
};

export async function openScope(
  ctx: Pick<Context, "db" | "session" | "apiKey" | "origin">,
  id: string,
): Promise<Scope> {
  const userId = ctx.session?.user.id;
  const [found] = await ctx.db
    .select({
      id: workspaces.id,
      deletedAt: workspaces.deletedAt,
      role: workspaceMembers.role,
    })
    .from(workspaces)
    .leftJoin(
      workspaceMembers,
      // Without an account nothing matches, so the role stays empty.
      and(eq(workspaceMembers.workspaceId, workspaces.id), eq(workspaceMembers.userId, userId ?? "")),
    )
    .where(eq(workspaces.id, id));
  const { apiKey, origin } = ctx;
  if (!found) {
    if (apiKey) throw new TRPCError({ code: "FORBIDDEN", message: "This key is for another workspace." });
    return { id, kind: "demo", role: "owner", actor: "Demo", origin, recorded: false };
  }
  const base = { id: found.id, kind: "workspace" as const, origin, recorded: false };
  if (found.deletedAt)
    throw new TRPCError({ code: "NOT_FOUND", message: "This workspace was deleted." });
  if (apiKey) {
    if (apiKey.workspaceId !== found.id)
      throw new TRPCError({ code: "FORBIDDEN", message: "This key is for another workspace." });
    return { ...base, role: "operator", actor: `${apiKey.name} (API)` };
  }
  if (!ctx.session)
    throw new TRPCError({ code: "UNAUTHORIZED", message: "Sign in to open this workspace." });
  if (!found.role)
    throw new TRPCError({ code: "FORBIDDEN", message: "You are not a member of this workspace." });
  return { ...base, role: found.role, actor: ctx.session.user.name };
}

export function requirePermission(scope: Scope, permission: WorkspacePermission) {
  if (!workspaceCan(scope.role, permission))
    throw new TRPCError({
      code: "FORBIDDEN",
      message:
        permission === "manage"
          ? "Only an owner of this workspace can do that."
          : "You can view this workspace but not change it.",
    });
}

/**
 * For fleet data. Anonymous demos stay open to their own browser; a workspace needs membership, and
 * every mutation needs a role that may change things.
 */
export const scopedProcedure = publicProcedure
  .input(z.object({ demoSessionId: z.uuid() }))
  .use(async ({ ctx, input, type, next }) => {
    const scope = await openScope(ctx, input.demoSessionId);
    if (type === "mutation") requirePermission(scope, "operate");
    const result = await next({ ctx: { ...ctx, scope } });
    if (scope.recorded) ctx.afterResponse?.(() => dispatchWebhooks(ctx.db, ctx));
    return result;
  });

export const vehicleProcedure = scopedProcedure.input(z.object({ vehicleId: vehicleIdSchema }));

/** For running the workspace itself. Needs a signed-in member, never an API key. */
export const workspaceProcedure = (permission: WorkspacePermission) =>
  protectedProcedure
    .input(z.object({ workspaceId: z.uuid() }))
    .use(async ({ ctx, input, next }) => {
      const scope = await openScope(ctx, input.workspaceId);
      if (scope.kind !== "workspace")
        throw new TRPCError({ code: "NOT_FOUND", message: "This workspace does not exist." });
      requirePermission(scope, permission);
      return next({ ctx: { ...ctx, scope } });
    });

/**
 * Looks the vehicle up in the derived registry and makes sure its row exists, so a fresh
 * database needs no seed step before foreign keys resolve.
 */
export async function requireVehicle(
  db: Pick<Database, "insert">,
  vehicleId: string,
): Promise<HeroVehicle> {
  const vehicle = getHeroVehicle(vehicleId);
  if (!vehicle) throw new TRPCError({ code: "NOT_FOUND", message: `Unknown vehicle ${vehicleId}` });
  const { firmware, ...registry } = vehicle;
  await db
    .insert(vehicles)
    .values({ ...registry, factoryFirmware: firmware })
    .onConflictDoNothing();
  return vehicle;
}

/** Postgres unique violation, including when the driver error is wrapped by Drizzle. */
export function isUniqueViolation(error: unknown): boolean {
  for (let e = error; e && typeof e === "object"; e = (e as { cause?: unknown }).cause)
    if ((e as { code?: unknown }).code === "23505") return true;
  return false;
}
