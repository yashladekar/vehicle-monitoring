import { fileURLToPath } from "node:url";

import { PGlite } from "@electric-sql/pglite";
import type { Session } from "@vehicle-monitoring/auth";
import type { Database } from "@vehicle-monitoring/db";
import { user } from "@vehicle-monitoring/db/schema/auth";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";

import type { Context } from "../src/context";
import { t } from "../src/index";
import { appRouter } from "../src/routers/index";

export const createCaller = t.createCallerFactory(appRouter);
export type Caller = ReturnType<typeof createCaller>;

/** The same committed migrations that production runs, on an in-process Postgres. */
export async function testDb(): Promise<Database> {
  const db = drizzle({ client: new PGlite() });
  await migrate(db, {
    migrationsFolder: fileURLToPath(new URL("../../db/src/migrations", import.meta.url)),
  });
  return db as unknown as Database;
}

/** An account with its own signed-in caller. */
export async function signUp(
  db: Database,
  id: string,
  context: Partial<Context> = {},
  email = `${id}@example.test`,
): Promise<Caller> {
  await db.insert(user).values({ id, name: id, email });
  const session = { user: { id, name: id, email } } as unknown as Session;
  return createCaller({ db, session, ...context });
}
