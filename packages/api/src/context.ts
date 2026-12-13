import type { Session } from "@vehicle-monitoring/auth";
import type { Database } from "@vehicle-monitoring/db";

export type Context = {
  session: Session | null;
  db: Database;
};
