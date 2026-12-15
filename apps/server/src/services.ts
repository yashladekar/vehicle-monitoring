import { attachDatabasePool } from "@vercel/functions";
import { createAuth } from "@vehicle-monitoring/auth";
import { createDb } from "@vehicle-monitoring/db";

import { ENV } from "./env.server";

export const db = createDb(ENV);
// Closes idle connections before Vercel pauses the instance, so paused instances hold none open.
attachDatabasePool(db.$client);
export const auth = createAuth(ENV, db, ENV.SOC_ORIGIN ? [ENV.SOC_ORIGIN] : []);
