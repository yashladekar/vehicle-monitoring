import { protectedProcedure, publicProcedure, router } from "../index";
import { fleetRouter } from "./fleet";
import { otaRouter } from "./ota";
import { serviceRouter } from "./service";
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
  vehicle: vehicleRouter,
  ota: otaRouter,
  service: serviceRouter,
});
export type AppRouter = typeof appRouter;
