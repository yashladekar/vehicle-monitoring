import { TRPCError } from "@trpc/server";
import { user } from "@vehicle-monitoring/db/schema/auth";
import { socAlerts, socEvents, socMembers } from "@vehicle-monitoring/db/schema/soc";
import {
  SOC_LINK_TIMEOUT_MS,
  SOC_PERMISSIONS,
  socCan,
  type SocPermission,
  type SocRole,
} from "@vehicle-monitoring/voc-core/soc";
import { eq } from "drizzle-orm";

import type { Context } from "./context";
import { protectedProcedure } from "./index";

/** Matched by account id: emails are not verified, so anyone could sign up with the admin's one. */
export const isFixedAdmin = ({ socAdminUserId }: Pick<Context, "socAdminUserId">, userId: string) =>
  !!socAdminUserId && userId === socAdminUserId.trim();

/** Read on every request, so a removed role takes effect at once. */
export async function loadRole(
  db: Pick<Context["db"], "select">,
  config: Pick<Context, "socAdminUserId">,
  account: { id: string; email: string },
): Promise<SocRole | null> {
  if (isFixedAdmin(config, account.id)) return "admin";
  const [member] = await db
    .select({ role: socMembers.role })
    .from(socMembers)
    .where(eq(socMembers.userId, account.id));
  return member?.role ?? null;
}

/** Signed in, and holding a role that grants the permission. */
export const socProcedure = (permission: SocPermission) =>
  protectedProcedure.use(async ({ ctx, next }) => {
    const role = await loadRole(ctx.db, ctx, ctx.session.user);
    if (!role || !socCan(role, permission))
      throw new TRPCError({
        code: "FORBIDDEN",
        message: role
          ? `Your role does not include this: ${SOC_PERMISSIONS[permission].toLowerCase()}.`
          : "You do not have access to the SOC yet.",
      });
    return next({
      ctx: { ...ctx, role, actor: { id: ctx.session.user.id, name: ctx.session.user.name } },
    });
  });

export const logEvent = (
  db: Pick<Context["db"], "insert">,
  event: {
    alertId?: string;
    actor?: { id: string; name: string };
    type: string;
    detail: string;
  },
) =>
  db.insert(socEvents).values({
    alertId: event.alertId,
    actorId: event.actor?.id,
    actorName: event.actor?.name,
    type: event.type,
    detail: event.detail,
  });

type AlertRow = typeof socAlerts.$inferSelect;

/** Whether the car that raised this alert is still reporting it. */
export const isLive = (alert: Pick<AlertRow, "vehicleState" | "lastSeenAt">) =>
  alert.vehicleState !== "closed" && Date.now() - alert.lastSeenAt.getTime() < SOC_LINK_TIMEOUT_MS;

/** What the SOC may see. The session id is cut to a short label because it unlocks that demo. */
export function toAlert(row: AlertRow, assigneeName: string | null) {
  const { demoSessionId, sourceId: _sourceId, ...alert } = row;
  return { ...alert, assigneeName, source: demoSessionId.slice(0, 4), live: isLive(row) };
}

export const alertWithAssignee = { alert: socAlerts, assigneeName: user.name };
