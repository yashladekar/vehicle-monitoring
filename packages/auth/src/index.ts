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
    trustedOrigins: [env.CORS_ORIGIN, ...extraOrigins],
    emailAndPassword: { enabled: true },
    // Kept in Postgres: in memory, each serverless instance would count sign-in attempts on its own.
    // On everywhere, not only in production, so local runs behave like the deployment.
    rateLimit: { enabled: true, storage: "database" },
    // Signed-in pages refresh every few seconds, so the session is read from a signed cookie for up
    // to 5 minutes instead of from Postgres each time. A sign-out elsewhere takes that long to apply;
    // workspace and SOC roles are still checked on every request.
    session: { cookieCache: { enabled: true, maxAge: 5 * 60 } },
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

export type Session = ReturnType<typeof createAuth>["$Infer"]["Session"];
