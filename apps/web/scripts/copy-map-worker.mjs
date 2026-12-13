// MapLibre starts its worker from a URL, which the bundler cannot rewrite, so the worker and the
// module it imports are served as plain files.
import { cp, mkdir } from "node:fs/promises";

const from = new URL("../node_modules/maplibre-gl/dist/", import.meta.url);
const to = new URL("../public/maplibre/", import.meta.url);
await mkdir(to, { recursive: true });
for (const file of ["maplibre-gl-worker.mjs", "maplibre-gl-shared.mjs"])
  await cp(new URL(file, from), new URL(file, to));
