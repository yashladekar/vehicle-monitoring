import type { Session } from "@vehicle-monitoring/auth";
import type { Database } from "@vehicle-monitoring/db";

export type Context = {
  session: Session | null;
  db: Database;
  /** This account is always a SOC admin, so there is someone to give everyone else access. */
  socAdminEmail?: string;
  /** TomTom key for real traffic incidents. Without it they are simulated. */
  trafficApiKey?: string;
};
