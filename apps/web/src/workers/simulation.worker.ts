/// <reference lib="webworker" />
import { SimulationEngine, STEP_S } from "@/simulation/engine";
import type { SimCommand, SimMessage } from "@/simulation/protocol";

/**
 * Owns the only simulation loop in the product. It lives in the browser on purpose: the API runs
 * on serverless functions, which cannot host timers or sockets.
 */
const scope = self as unknown as DedicatedWorkerGlobalScope;
const post = (message: SimMessage) => scope.postMessage(message);

const engine = new SimulationEngine(post);
let factor = 1;

scope.onmessage = ({ data }: MessageEvent<SimCommand>) => {
  if (data.type === "speed") factor = Math.max(0, Math.min(4, Math.round(data.factor)));
  else engine.command(data);
};

const tick = () => {
  for (let i = 0; i < factor; i++) engine.step();
  post({ type: "snapshot", snapshot: engine.snapshot() });
};
tick();
setInterval(tick, STEP_S * 1000);
