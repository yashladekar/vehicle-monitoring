import { drizzle } from "drizzle-orm/node-postgres";

import type { DatabaseConfig } from "./config";
import { relations } from "./relations";

export function createDb(env: DatabaseConfig) {
  // Serverless runs many small instances, each with its own pool, so each one keeps few connections.
  return drizzle({ connection: { connectionString: env.DATABASE_URL, max: 5 }, relations });
}

export type Database = ReturnType<typeof createDb>;
