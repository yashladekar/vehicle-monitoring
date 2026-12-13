/// <reference lib="webworker" />
import { setOrigin } from "@vehicle-monitoring/voc-core";

import { SimulationEngine, STEP_S } from "@/simulation/engine";
import { setNetwork } from "@/simulation/network";
import type { SimCommand, SimMessage } from "@/simulation/protocol";

/**
 * Owns the only simulation loop in the product. It lives in the browser on purpose: the API runs
 * on serverless functions, which cannot host timers or sockets.
 */
const scope = self as unknown as DedicatedWorkerGlobalScope;
const post = (message: SimMessage) => scope.postMessage(message);

let engine: SimulationEngine | null = null;
let factor = 1;

const tick = () => {
  if (!engine) return;
  for (let i = 0; i < factor; i++) engine.step();
  post({ type: "snapshot", snapshot: engine.snapshot() });
};

scope.onmessage = ({ data }: MessageEvent<SimCommand>) => {
  if (data.type === "init") {
    if (engine) return;
    setOrigin(data.place);
    setNetwork(data.place?.network ?? null);
    engine = new SimulationEngine(post);
    tick();
    setInterval(tick, STEP_S * 1000);
  } else if (data.type === "speed") factor = Math.max(0, Math.min(4, Math.round(data.factor)));
  else engine?.command(data);
};
