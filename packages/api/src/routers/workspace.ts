import { TRPCError } from "@trpc/server";
import type { Database } from "@vehicle-monitoring/db";
import { user } from "@vehicle-monitoring/db/schema/auth";
import {
  workspaceInvites,
  workspaceMembers,
  workspaces,
} from "@vehicle-monitoring/db/schema/workspace";
import {
  WORKSPACE_ROLE_INFO,
  type WorkspaceHome,
  workspaceHomeSchema,
  workspaceNameSchema,
  workspaceRoleSchema,
} from "@vehicle-monitoring/voc-core";
import { and, asc, count, desc, eq, gt, isNull, lt } from "drizzle-orm";
import { z } from "zod";

import { readEvents, toEvent } from "../events";
import { clearFleetRecords } from "../fleet-records";
import { protectedProcedure, router } from "../index";
import { isUniqueViolation, scopedProcedure, workspaceProcedure } from "../scope";
import { hashToken, newToken } from "../secrets";

const MAX_OWNED = 20;
const MAX_MEMBERS = 100;
const MAX_INVITES = 50;
const INVITE_DAYS = 7;

const toHome = (w: { homeLat: number | null; homeLng: number | null }): WorkspaceHome | null =>
  w.homeLat === null || w.homeLng === null ? null : { lat: w.homeLat, lng: w.homeLng };

const columns = {
  id: workspaces.id,
  name: workspaces.name,
  homeLat: workspaces.homeLat,
  homeLng: workspaces.homeLng,
  role: workspaceMembers.role,
};
const toWorkspace = ({ homeLat, homeLng, ...w }: Pick<typeof workspaces.$inferSelect, "id" | "name" | "homeLat" | "homeLng"> & {
  role: (typeof workspaceMembers.$inferSelect)["role"];
}) => ({ ...w, home: toHome({ homeLat, homeLng }) });

/** Locks the workspace, so two owners leaving at once cannot both be allowed. */
const lockWorkspace = (tx: Pick<Database, "select">, id: string) =>
  tx.select({ id: workspaces.id }).from(workspaces).where(eq(workspaces.id, id)).for("update");

async function keepAnOwner(tx: Pick<Database, "select">, workspaceId: string) {
  const [owners] = await tx
    .select({ total: count() })
    .from(workspaceMembers)
    .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.role, "owner")));
  // Runs after the change, so throwing here rolls it back.
  if (!owners?.total)
    throw new TRPCError({
      code: "CONFLICT",
      message: "A workspace needs an owner. Make someone else an owner first.",
    });
}

const memberInput = z.object({ userId: z.string().max(100) });

export const workspaceRouter = router({
  list: protectedProcedure.query(async ({ ctx }) => {
    const rows = await ctx.db
      .select(columns)
      .from(workspaceMembers)
      .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
      .where(and(eq(workspaceMembers.userId, ctx.session.user.id), isNull(workspaces.deletedAt)))
      .orderBy(asc(workspaces.name), asc(workspaces.id));
    return rows.map(toWorkspace);
  }),

  /**
   * `claim` turns an anonymous demo into this workspace and keeps its history. Knowing the demo's
   * random id is what already gave access to it, so that is proof enough.
   */
  create: protectedProcedure
    .input(
      z.object({
        name: workspaceNameSchema,
        home: workspaceHomeSchema.nullable(),
        claim: z.uuid().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;
      const [owned] = await ctx.db
        .select({ total: count() })
        .from(workspaces)
        .where(and(eq(workspaces.createdBy, userId), isNull(workspaces.deletedAt)));
      if ((owned?.total ?? 0) >= MAX_OWNED)
        throw new TRPCError({
          code: "CONFLICT",
          message: `You can create up to ${MAX_OWNED} workspaces. Delete one first.`,
        });
      try {
        return await ctx.db.transaction(async (tx) => {
          const [created] = await tx
            .insert(workspaces)
            .values({
              id: input.claim,
              name: input.name,
              homeLat: input.home?.lat,
              homeLng: input.home?.lng,
              createdBy: userId,
            })
            .returning();
          await tx
            .insert(workspaceMembers)
            .values({ workspaceId: created!.id, userId, role: "owner" });
          const { id, name } = created!;
          return { id, name, home: toHome(created!), role: "owner" as const };
        });
      } catch (error) {
        if (isUniqueViolation(error))
          throw new TRPCError({ code: "CONFLICT", message: "This demo is already a workspace." });
        throw error;
      }
    }),

  rename: workspaceProcedure("manage")
    .input(z.object({ name: workspaceNameSchema }))
    .mutation(async ({ ctx, input }) => {
      await ctx.db.update(workspaces).set({ name: input.name }).where(eq(workspaces.id, ctx.scope.id));
      return { ok: true };
    }),

  /** Erases the fleet records. SOC alerts stay, as they do when a demo is reset. */
  remove: workspaceProcedure("manage").mutation(({ ctx }) =>
    ctx.db.transaction(async (tx) => {
      await clearFleetRecords(tx, ctx.scope.id);
      const { id } = ctx.scope;
      // Deleting the row would also delete members, keys, webhooks and events. The row itself comes
      // back empty, so nobody can reopen the id as an anonymous demo.
      const [old] = await tx.delete(workspaces).where(eq(workspaces.id, id)).returning();
      await tx.insert(workspaces).values({ ...old!, deletedAt: new Date() });
      return { ok: true };
    }),
  ),

  members: workspaceProcedure("read").query(({ ctx }) =>
    ctx.db
      .select({
        userId: user.id,
        name: user.name,
        email: user.email,
        role: workspaceMembers.role,
        joinedAt: workspaceMembers.joinedAt,
      })
      .from(workspaceMembers)
      .innerJoin(user, eq(user.id, workspaceMembers.userId))
      .where(eq(workspaceMembers.workspaceId, ctx.scope.id))
      .orderBy(asc(workspaceMembers.role), asc(user.name)),
  ),

  setMemberRole: workspaceProcedure("manage")
    .input(memberInput.extend({ role: workspaceRoleSchema }))
    .mutation(({ ctx, input }) =>
      ctx.db.transaction(async (tx) => {
        await lockWorkspace(tx, ctx.scope.id);
        const changed = await tx
          .update(workspaceMembers)
          .set({ role: input.role })
          .where(
            and(
              eq(workspaceMembers.workspaceId, ctx.scope.id),
              eq(workspaceMembers.userId, input.userId),
            ),
          )
          .returning({ userId: workspaceMembers.userId });
        if (changed.length === 0)
          throw new TRPCError({ code: "NOT_FOUND", message: "This person is not a member." });
        await keepAnOwner(tx, ctx.scope.id);
        return { ok: true };
      }),
    ),

  /** Owners can remove anyone; everyone can leave. */
  removeMember: workspaceProcedure("read")
    .input(memberInput)
    .mutation(({ ctx, input }) => {
      if (input.userId !== ctx.session.user.id && ctx.scope.role !== "owner")
        throw new TRPCError({ code: "FORBIDDEN", message: "Only an owner can remove other people." });
      return ctx.db.transaction(async (tx) => {
        await lockWorkspace(tx, ctx.scope.id);
        await tx
          .delete(workspaceMembers)
          .where(
            and(
              eq(workspaceMembers.workspaceId, ctx.scope.id),
              eq(workspaceMembers.userId, input.userId),
            ),
          );
        await keepAnOwner(tx, ctx.scope.id);
        return { ok: true };
      });
    }),

  /** The token is returned once and works for one person. */
  invite: workspaceProcedure("manage")
    .input(z.object({ role: workspaceRoleSchema }))
    .mutation(async ({ ctx, input }) => {
      const mine = eq(workspaceInvites.workspaceId, ctx.scope.id);
      await ctx.db
        .delete(workspaceInvites)
        .where(and(mine, lt(workspaceInvites.expiresAt, new Date())));
      const [open] = await ctx.db.select({ total: count() }).from(workspaceInvites).where(mine);
      if ((open?.total ?? 0) >= MAX_INVITES)
        throw new TRPCError({
          code: "CONFLICT",
          message: `${MAX_INVITES} invitations are already open. Withdraw one first.`,
        });
      const token = newToken();
      const expiresAt = new Date(Date.now() + INVITE_DAYS * 86_400_000);
      await ctx.db.insert(workspaceInvites).values({
        workspaceId: ctx.scope.id,
        tokenHash: hashToken(token),
        role: input.role,
        expiresAt,
      });
      return { token, expiresAt };
    }),

  invites: workspaceProcedure("manage").query(({ ctx }) =>
    ctx.db
      .select({
        id: workspaceInvites.id,
        role: workspaceInvites.role,
        expiresAt: workspaceInvites.expiresAt,
      })
      .from(workspaceInvites)
      .where(
        and(
          eq(workspaceInvites.workspaceId, ctx.scope.id),
          gt(workspaceInvites.expiresAt, new Date()),
        ),
      )
      .orderBy(desc(workspaceInvites.createdAt)),
  ),

  withdrawInvite: workspaceProcedure("manage")
    .input(z.object({ id: z.uuid() }))
    .mutation(async ({ ctx, input }) => {
      await ctx.db
        .delete(workspaceInvites)
        .where(
          and(eq(workspaceInvites.id, input.id), eq(workspaceInvites.workspaceId, ctx.scope.id)),
        );
      return { ok: true };
    }),

  acceptInvite: protectedProcedure
    .input(z.object({ token: z.string().max(100) }))
    .mutation(({ ctx, input }) =>
      ctx.db.transaction(async (tx) => {
        // Deleting it first means two people cannot both use the same link.
        const [invite] = await tx
          .delete(workspaceInvites)
          .where(
            and(
              eq(workspaceInvites.tokenHash, hashToken(input.token)),
              gt(workspaceInvites.expiresAt, new Date()),
            ),
          )
          .returning();
        if (!invite)
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "This invitation was already used or has expired. Ask for a new one.",
          });
        await lockWorkspace(tx, invite.workspaceId);
        const userId = ctx.session.user.id;
        const members = await tx
          .select({ userId: workspaceMembers.userId })
          .from(workspaceMembers)
          .where(eq(workspaceMembers.workspaceId, invite.workspaceId));
        // Rolls back, so the link still works for someone else.
        if (members.some((m) => m.userId === userId))
          throw new TRPCError({ code: "CONFLICT", message: "You are already in this workspace." });
        if (members.length >= MAX_MEMBERS)
          throw new TRPCError({ code: "CONFLICT", message: "This workspace is full." });
        await tx
          .insert(workspaceMembers)
          .values({ workspaceId: invite.workspaceId, userId, role: invite.role });
        const [joined] = await tx
          .select({ id: workspaces.id, name: workspaces.name })
          .from(workspaces)
          .where(eq(workspaces.id, invite.workspaceId));
        return { ...joined!, role: WORKSPACE_ROLE_INFO[invite.role].label };
      }),
    ),

  /** What others changed since `after`. Open pages use it to stay in step with each other. */
  events: scopedProcedure
    .input(
      z.object({
        after: z.number().int().min(0).optional(),
        limit: z.number().int().min(1).max(200).default(100),
      }),
    )
    .query(async ({ ctx, input }) => {
      const { rows, cursor } = await readEvents(ctx.db, ctx.scope.id, input);
      return {
        cursor,
        events: rows.map((row) => ({
          ...toEvent(row),
          own: row.origin !== null && row.origin === ctx.origin,
        })),
      };
    }),
});
