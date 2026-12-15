import type { Database } from "@vehicle-monitoring/db";
import { apiKeys, workspaces } from "@vehicle-monitoring/db/schema/workspace";
import { and, eq, isNull, lt, or } from "drizzle-orm";

import type { ApiKeyIdentity } from "./context";
import { hashToken } from "./secrets";

export const API_KEY_PREFIX = "voc_";
const USED_EVERY_MS = 60_000;

/** Finds the key in an `Authorization: Bearer` header. Null when it is missing, wrong or revoked. */
export async function authenticateKey(
  db: Database,
  authorization: string | undefined,
): Promise<ApiKeyIdentity | null> {
  const token = /^Bearer (voc_[\w-]{43})$/i.exec(authorization ?? "")?.[1];
  if (!token) return null;
  const [key] = await db
    .select({
      id: apiKeys.id,
      name: apiKeys.name,
      workspaceId: apiKeys.workspaceId,
      scopes: apiKeys.scopes,
      lastUsedAt: apiKeys.lastUsedAt,
    })
    .from(apiKeys)
    .innerJoin(workspaces, eq(workspaces.id, apiKeys.workspaceId))
    .where(and(eq(apiKeys.keyHash, hashToken(token)), isNull(workspaces.deletedAt)));
  if (!key) return null;
  const { lastUsedAt, ...identity } = key;
  // A car posts every second, so the time is only kept to the minute.
  const stale = new Date(Date.now() - USED_EVERY_MS);
  if (!lastUsedAt || lastUsedAt < stale)
    await db
      .update(apiKeys)
      .set({ lastUsedAt: new Date() })
      .where(
        and(eq(apiKeys.id, key.id), or(isNull(apiKeys.lastUsedAt), lt(apiKeys.lastUsedAt, stale))),
      );
  return identity;
}

const WINDOW_MS = 60_000;

/**
 * Counts calls per key and minute. Each server instance counts on its own, so this stops a runaway
 * client rather than enforcing an exact quota.
 */
export function createRateLimiter(limit: number, now = Date.now) {
  const counts = new Map<string, number>();
  let windowEnds = 0;
  /** Seconds to wait, or 0 when the call may go ahead. */
  return (id: string) => {
    const t = now();
    if (t >= windowEnds) {
      counts.clear();
      windowEnds = t + WINDOW_MS;
    }
    const used = (counts.get(id) ?? 0) + 1;
    counts.set(id, used);
    return used > limit ? Math.ceil((windowEnds - t) / 1000) : 0;
  };
}
