import { createAuth } from "@vehicle-monitoring/auth";
import { createDb } from "@vehicle-monitoring/db";

import { ENV } from "./env.server";

export const db = createDb(ENV);
export const auth = createAuth(ENV, db);
