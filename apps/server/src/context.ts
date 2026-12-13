import type { CreateFastifyContextOptions } from "@trpc/server/adapters/fastify";
import type { Context as ApiContext } from "@vehicle-monitoring/api/context";
import { fromNodeHeaders } from "better-auth/node";

import { ENV } from "./env.server";
import { db } from "./services";
import { auth } from "./services";

export async function createContext({ req }: CreateFastifyContextOptions): Promise<ApiContext> {
  const session = await auth.api.getSession({
    headers: fromNodeHeaders(req.headers),
  });
  return {
    db,
    session,
    socAdminEmail: ENV.SOC_ADMIN_EMAIL || undefined,
    trafficApiKey: ENV.TRAFFIC_API_KEY || undefined,
  };
}

export type Context = Awaited<ReturnType<typeof createContext>>;
