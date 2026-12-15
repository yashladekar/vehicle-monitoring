import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  // Some tests simulate ten minutes of traffic, which is slow while other tasks share the machine.
  test: { include: ["src/**/*.test.ts"], testTimeout: 60_000 },
});
