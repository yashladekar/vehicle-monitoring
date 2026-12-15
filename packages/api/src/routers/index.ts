import { publicProcedure, router } from "../index";
import { fleetRouter } from "./fleet";
import { geofenceRouter } from "./geofence";
import { integrationRouter } from "./integration";
import { otaRouter } from "./ota";
import { partsRouter } from "./parts";
import { securityRouter } from "./security";
import { serviceRouter } from "./service";
import { socRouter } from "./soc";
import { vehicleRouter } from "./vehicle";
import { workspaceRouter } from "./workspace";

export const appRouter = router({
  healthCheck: publicProcedure.query(() => "OK"),
  workspace: workspaceRouter,
  integration: integrationRouter,
  fleet: fleetRouter,
  geofence: geofenceRouter,
  vehicle: vehicleRouter,
  ota: otaRouter,
  service: serviceRouter,
  parts: partsRouter,
  security: securityRouter,
  soc: socRouter,
});
export type AppRouter = typeof appRouter;
