import { createAuth } from "@vehicle-monitoring/auth";
import type { Database } from "@vehicle-monitoring/db";
import { rateLimit } from "@vehicle-monitoring/db/schema/auth";
import { beforeAll, describe, expect, it } from "vitest";

import { testDb } from "./setup";

const env = {
  BETTER_AUTH_URL: "http://localhost:3000/api/auth",
  BETTER_AUTH_SECRET: "a-test-secret-that-is-long-enough-0123",
  CORS_ORIGIN: "http://localhost:3001",
};

let db: Database;

beforeAll(async () => {
  db = await testDb();
}, 60_000);

describe("sign-in limit", () => {
  it("is shared by every server instance", async () => {
    // Two instances of the server, as Vercel runs them, on one database.
    const instances = [createAuth(env, db), createAuth(env, db)];
    const attempt = (i: number) =>
      instances[i % 2]!.handler(
        new Request(`${env.BETTER_AUTH_URL}/sign-in/email`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: env.CORS_ORIGIN,
            "x-forwarded-for": "203.0.113.7",
          },
          body: JSON.stringify({ email: "ada@example.test", password: "wrong-password" }),
        }),
      );
    const statuses = [];
    for (let i = 0; i < 4; i++) statuses.push((await attempt(i)).status);
    // Better-Auth allows 3 sign-in attempts per address every 10 seconds.
    expect(statuses).toEqual([401, 401, 401, 429]);
    // In one test process even memory would be shared, so check the count really is in Postgres.
    expect(await db.select({ count: rateLimit.count }).from(rateLimit)).toEqual([{ count: 3 }]);
  });
});
