import { varlockNextConfigPlugin } from "@varlock/nextjs-integration/plugin";

const withVarlock = varlockNextConfigPlugin();
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Deployed beside the vehicle app on one domain, so both can use the same API and sign-in.
  basePath: "/soc",
  typedRoutes: true,
  reactCompiler: true,
  devIndicators: false,
  redirects: async () => [
    { source: "/", destination: "/soc", basePath: false, permanent: false },
  ],
};

export default withVarlock(nextConfig);
