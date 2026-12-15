import { drizzleAdapter } from "@better-auth/drizzle-adapter/relations-v2";
import type { Database } from "@vehicle-monitoring/db";
import * as schema from "@vehicle-monitoring/db/schema/auth";
import { betterAuth } from "better-auth";

export type AuthConfig = {
  BETTER_AUTH_URL: string;
  BETTER_AUTH_SECRET: string;
  CORS_ORIGIN: string;
};

export function createAuth(
  env: AuthConfig,
  database: Database,
  extraOrigins: readonly string[] = [],
) {
  return betterAuth({
    database: drizzleAdapter(database, {
      provider: "pg",
      schema,
    }),
    // The web app, SOC and API share one domain in production, but a deployment answers on several
    // (the production domain, its vercel.app aliases, each deployment's own address). The configured
    // origin names only one of them, so sign-in from any other failed with "Invalid origin". A page on
    // the same host as the API is never cross-site, so its own origin is trusted too.
    trustedOrigins: (request) => [env.CORS_ORIGIN, ...extraOrigins, requestOrigin(request)],
    emailAndPassword: { enabled: true },
    secret: env.BETTER_AUTH_SECRET,
    baseURL: env.BETTER_AUTH_URL,
    advanced: {
      defaultCookieAttributes: {
        sameSite: "none",
        secure: true,
        httpOnly: true,
      },
    },
    plugins: [],
  });
}

/** The origin the browser used to reach this request, as the proxy in front of the server forwards it. */
function requestOrigin(request?: Request): string | undefined {
  if (!request) return undefined;
  const host = firstValue(request.headers.get("x-forwarded-host")) ?? request.headers.get("host");
  if (!host) return undefined;
  const proto = firstValue(request.headers.get("x-forwarded-proto")) ?? new URL(request.url).protocol.slice(0, -1);
  return `${proto}://${host}`;
}

function firstValue(header: string | null): string | undefined {
  return header?.split(",")[0]?.trim() || undefined;
}

export type Session =ReturnType<typeof createAuth>["$Infer"]["Session"];
