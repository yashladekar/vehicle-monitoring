import { randomBytes, randomUUID } from "node:crypto";

import { TRPCError } from "@trpc/server";
import {
  apiKeys,
  webhookDeliveries,
  webhooks,
  workspaceEvents,
} from "@vehicle-monitoring/db/schema/workspace";
import {
  apiScopeSchema,
  webhookFormatSchema,
  workspaceEventTypeSchema,
} from "@vehicle-monitoring/voc-core";
import { and, count, desc, eq } from "drizzle-orm";
import { z } from "zod";

import { API_KEY_PREFIX } from "../api-keys";
import { router } from "../index";
import { workspaceProcedure } from "../scope";
import { hashToken, newToken } from "../secrets";
import { callWebhook, webhookUrlProblem } from "../webhooks";

const MAX_KEYS = 20;
const MAX_WEBHOOKS = 10;
const owner = workspaceProcedure("manage");
const byId = owner.input(z.object({ id: z.uuid() }));

const tooMany = (max: number, what: string) =>
  new TRPCError({ code: "CONFLICT", message: `You can have up to ${max} ${what}. Remove one first.` });

/** Connections to other applications: keys let them in, webhooks tell them what happened. */
export const integrationRouter = router({
  keys: owner.query(({ ctx }) =>
    ctx.db
      .select({
        id: apiKeys.id,
        name: apiKeys.name,
        prefix: apiKeys.prefix,
        scopes: apiKeys.scopes,
        createdAt: apiKeys.createdAt,
        lastUsedAt: apiKeys.lastUsedAt,
      })
      .from(apiKeys)
      .where(eq(apiKeys.workspaceId, ctx.scope.id))
      .orderBy(desc(apiKeys.createdAt)),
  ),

  /** The key is returned once; only its hash is kept. */
  createKey: owner
    .input(
      z.object({
        name: z.string().trim().min(2).max(40),
        scopes: z.array(apiScopeSchema).min(1, "Choose at least one permission"),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const [existing] = await ctx.db
        .select({ total: count() })
        .from(apiKeys)
        .where(eq(apiKeys.workspaceId, ctx.scope.id));
      if ((existing?.total ?? 0) >= MAX_KEYS) throw tooMany(MAX_KEYS, "keys");
      const key = newToken(API_KEY_PREFIX);
      await ctx.db.insert(apiKeys).values({
        workspaceId: ctx.scope.id,
        name: input.name,
        scopes: [...new Set(input.scopes)],
        prefix: key.slice(0, API_KEY_PREFIX.length + 6),
        keyHash: hashToken(key),
      });
      return { key };
    }),

  revokeKey: byId.mutation(async ({ ctx, input }) => {
    await ctx.db
      .delete(apiKeys)
      .where(and(eq(apiKeys.id, input.id), eq(apiKeys.workspaceId, ctx.scope.id)));
    return { ok: true };
  }),

  webhooks: owner.query(async ({ ctx }) => {
    const rows = await ctx.db
      .select({
        id: webhooks.id,
        url: webhooks.url,
        format: webhooks.format,
        events: webhooks.events,
        enabled: webhooks.enabled,
      })
      .from(webhooks)
      .where(eq(webhooks.workspaceId, ctx.scope.id))
      .orderBy(desc(webhooks.createdAt));
    return Promise.all(
      rows.map(async (hook) => ({
        ...hook,
        recent: await ctx.db
          .select({
            id: webhookDeliveries.id,
            type: workspaceEvents.type,
            at: workspaceEvents.createdAt,
            status: webhookDeliveries.status,
            attempts: webhookDeliveries.attempts,
            result: webhookDeliveries.result,
          })
          .from(webhookDeliveries)
          .innerJoin(workspaceEvents, eq(workspaceEvents.seq, webhookDeliveries.eventSeq))
          .where(eq(webhookDeliveries.webhookId, hook.id))
          .orderBy(desc(webhookDeliveries.eventSeq))
          .limit(5),
      })),
    );
  }),

  /** The signing secret is returned once. Slack addresses are secret themselves and need none. */
  createWebhook: owner
    .input(
      z.object({
        url: z.string().trim().max(500),
        format: webhookFormatSchema,
        /** Empty for every event. */
        events: z.array(workspaceEventTypeSchema),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const problem = webhookUrlProblem(input.url, ctx.allowPrivateWebhooks);
      if (problem) throw new TRPCError({ code: "BAD_REQUEST", message: problem });
      const [existing] = await ctx.db
        .select({ total: count() })
        .from(webhooks)
        .where(eq(webhooks.workspaceId, ctx.scope.id));
      if ((existing?.total ?? 0) >= MAX_WEBHOOKS) throw tooMany(MAX_WEBHOOKS, "webhooks");
      const secret = `whsec_${randomBytes(24).toString("base64")}`;
      const [created] = await ctx.db
        .insert(webhooks)
        .values({ ...input, events: [...new Set(input.events)], workspaceId: ctx.scope.id, secret })
        .returning({ id: webhooks.id });
      return { id: created!.id, secret: input.format === "standard" ? secret : null };
    }),

  setWebhookEnabled: byId
    .input(z.object({ enabled: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      await ctx.db
        .update(webhooks)
        .set({ enabled: input.enabled })
        .where(and(eq(webhooks.id, input.id), eq(webhooks.workspaceId, ctx.scope.id)));
      return { ok: true };
    }),

  removeWebhook: byId.mutation(async ({ ctx, input }) => {
    await ctx.db
      .delete(webhooks)
      .where(and(eq(webhooks.id, input.id), eq(webhooks.workspaceId, ctx.scope.id)));
    return { ok: true };
  }),

  testWebhook: byId.mutation(async ({ ctx, input }) => {
    const [hook] = await ctx.db
      .select()
      .from(webhooks)
      .where(and(eq(webhooks.id, input.id), eq(webhooks.workspaceId, ctx.scope.id)));
    if (!hook) throw new TRPCError({ code: "NOT_FOUND", message: "This webhook does not exist." });
    return callWebhook(
      hook,
      {
        id: randomUUID(),
        seq: 0,
        type: "webhook.test",
        workspaceId: ctx.scope.id,
        actor: ctx.scope.actor,
        createdAt: new Date().toISOString(),
        data: {},
      },
      ctx,
    );
  }),
});
