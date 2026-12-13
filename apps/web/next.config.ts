import { varlockNextConfigPlugin } from "@varlock/nextjs-integration/plugin";

const withVarlock = varlockNextConfigPlugin();
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  typedRoutes: true,
  reactCompiler: true,
  // The badge sits on top of the Demo Director. Build and runtime errors still open the overlay.
  devIndicators: false,
};

export default withVarlock(nextConfig);
