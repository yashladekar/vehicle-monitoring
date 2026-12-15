import type { CreateFastifyContextOptions } from "@trpc/server/adapters/fastify";
import type { Context } from "@vehicle-monitoring/api/context";
import { waitUntil } from "@vercel/functions";
import { fromNodeHeaders } from "better-auth/node";

import { ENV } from "./env.server";
import { auth, db } from "./services";

/** What every request gets, whoever sent it. */
export const baseContext = {
  db,
  // A function may be frozen once it has answered, so Vercel is told that work is still going on.
  // Elsewhere `waitUntil` does nothing and the task simply keeps running.
  afterResponse: (task) =>
    waitUntil(task().catch((error: unknown) => console.error("Background work failed:", error))),
  allowPrivateWebhooks: ENV.ALLOW_PRIVATE_WEBHOOKS,
  socAdminUserId: ENV.SOC_ADMIN_USER_ID || undefined,
  trafficApiKey: ENV.TRAFFIC_API_KEY || undefined,
} satisfies Partial<Context>;

const CLIENT_ID = /^[\w-]{1,64}$/;

export async function createContext({ req, res }: CreateFastifyContextOptions): Promise<Context> {
  const { headers, response: session } = await auth.api.getSession({
    headers: fromNodeHeaders(req.headers),
    returnHeaders: true,
  });
  // A fresh session cookie cache, so the next requests can skip the session query again.
  const cookies = headers.getSetCookie();
  if (cookies.length > 0) res.header("set-cookie", cookies);
  const clientId = String(req.headers["x-client-id"] ?? "");
  return { ...baseContext, session, origin: CLIENT_ID.test(clientId) ? clientId : undefined };
}
