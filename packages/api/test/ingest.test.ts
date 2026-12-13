import { fileURLToPath } from "node:url";

import { PGlite } from "@electric-sql/pglite";
import type { Database } from "@vehicle-monitoring/db";
import { DRIVER_VEHICLE_ID } from "@vehicle-monitoring/voc-core";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { beforeAll, describe, expect, it } from "vitest";

import { t } from "../src/index";
import { ingestTelemetry } from "../src/ingest";
import { appRouter } from "../src/routers/index";

const createCaller = t.createCallerFactory(appRouter);
let db: Database;
let api: ReturnType<typeof createCaller>;
const vehicleId = DRIVER_VEHICLE_ID;

beforeAll(async () => {
  const pg = drizzle({ client: new PGlite() });
  await migrate(pg, {
    migrationsFolder: fileURLToPath(new URL("../../db/src/migrations", import.meta.url)),
  });
  db = pg as unknown as Database;
  api = createCaller({ db, session: null });
}, 60_000);

describe("telemetry ingest", () => {
  it("accepts OBD-II and VSS readings and shows them only to their own session", async () => {
    const demoSessionId = crypto.randomUUID();
    const post = (readings: object) => ingestTelemetry(db, { demoSessionId, vehicleId, ...readings });
    expect((await post({ obd: { "0D": 42, "0C": 1850, "04": 30 } })).status).toBe(202);
    // A second post with other PIDs adds to the first while it is fresh.
    expect((await post({ vss: { "Vehicle.Acceleration.Lateral": 0.980665 } })).status).toBe(202);

    const [row, ...rest] = await api.vehicle.live({ demoSessionId });
    expect(rest).toEqual([]);
    expect(row!.sample).toEqual({ speedKph: 42, rpm: 1850, lateralG: expect.closeTo(0.1, 5) });
    expect(row!.ageMs).toBeGreaterThanOrEqual(0);
    expect(row!.ageMs).toBeLessThan(5000);
    expect(await api.vehicle.live({ demoSessionId: crypto.randomUUID() })).toEqual([]);

    await db.execute(sql`update live_telemetry set received_at = now() - interval '6 seconds'`);
    expect(await api.vehicle.live({ demoSessionId })).toEqual([]);
    // Once stale, old readings are dropped instead of merged.
    await post({ obd: { "0D": 10 } });
    expect((await api.vehicle.live({ demoSessionId }))[0]!.sample).toEqual({ speedKph: 10 });

    await api.fleet.resetDemo({ demoSessionId });
    expect(await api.vehicle.live({ demoSessionId })).toEqual([]);
  });

  it("rejects bad payloads without storing anything", async () => {
    const demoSessionId = crypto.randomUUID();
    const good = { demoSessionId, vehicleId, obd: { "0D": 42 } };
    for (const bad of [
      null,
      "text",
      { ...good, demoSessionId: "me" },
      { ...good, vehicleId: "car" },
      { ...good, obd: { "0D": "42" } },
      { ...good, obd: { "0D": 900 } },
      { ...good, obd: { "04": 30 } },
      { demoSessionId, vehicleId },
    ])
      expect((await ingestTelemetry(db, bad)).status).toBe(400);
    expect((await ingestTelemetry(db, { ...good, vehicleId: "VOC-0002" })).status).toBe(404);
    expect(await api.vehicle.live({ demoSessionId })).toEqual([]);
  });
});
