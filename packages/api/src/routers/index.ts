import { protectedProcedure, publicProcedure, router } from "../index";
import { fleetRouter } from "./fleet";
import { geofenceRouter } from "./geofence";
import { otaRouter } from "./ota";
import { securityRouter } from "./security";
import { serviceRouter } from "./service";
import { socRouter } from "./soc";
import { vehicleRouter } from "./vehicle";

export const appRouter = router({
  healthCheck: publicProcedure.query(() => {
    return "OK";
  }),
  privateData: protectedProcedure.query(({ ctx }) => {
    return {
      message: "This is private",
      user: ctx.session.user,
    };
  }),
  fleet: fleetRouter,
  geofence: geofenceRouter,
  vehicle: vehicleRouter,
  ota: otaRouter,
  service: serviceRouter,
  security: securityRouter,
  soc: socRouter,
});
export type AppRouter = typeof appRouter;
