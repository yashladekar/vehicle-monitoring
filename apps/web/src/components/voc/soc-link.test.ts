import { alertReportSchema, HERO_FLEET } from "@vehicle-monitoring/voc-core";
import { describe, expect, it, vi } from "vitest";

import { SimulationEngine, STEP_S } from "@/simulation/engine";

import { createSocLink, RETRY_MS, SYNC_MS } from "./soc-link";

const TARGET = HERO_FLEET[20]!.id;

function setup() {
  const engine = new SimulationEngine(() => undefined);
  const run = (seconds: number) => {
    for (let t = 0; t < seconds; t += STEP_S) engine.step();
  };
  let clock = 0;
  const push = vi.fn(async (_alerts: unknown[]) => ({ commands: [] as never[] }));
  const execute = vi.fn();
  const link = createSocLink({ push, run: execute, now: () => clock });
  return { engine, run, push, execute, link, wait: (ms: number) => (clock += ms) };
}

describe("SOC link", () => {
  it("sends nothing while there is nothing to report", async () => {
    const { engine, run, push, link } = setup();
    run(10);
    await link(engine.snapshot());
    expect(push).not.toHaveBeenCalled();
  });

  it.each(["flood", "fuzz", "replay"] as const)("sends a valid %s report", async (kind) => {
    const { engine, run, push, link } = setup();
    engine.command({ type: "attack", vehicleId: TARGET, kind });
    run(4);
    await link(engine.snapshot());
    const [report] = push.mock.calls[0]![0];
    expect(alertReportSchema.parse(report)).toMatchObject({ vehicleId: TARGET, kind });
  });

  it("paces reports, runs commands and stops once the end is delivered", async () => {
    const { engine, run, push, execute, link, wait } = setup();
    engine.command({ type: "attack", vehicleId: TARGET, kind: "fuzz" });
    run(4);
    const command = { id: "c1", type: "isolate", vehicleId: TARGET };
    push.mockResolvedValue({ commands: [command as never] });
    await link(engine.snapshot());
    await link(engine.snapshot());
    expect(push).toHaveBeenCalledTimes(1);
    expect(execute).toHaveBeenCalledWith(command, true);
    wait(SYNC_MS);
    await link(engine.snapshot());
    expect(execute).toHaveBeenLastCalledWith(command, false);

    push.mockResolvedValue({ commands: [] });
    engine.command({ type: "isolate", vehicleId: TARGET });
    engine.command({ type: "evict_node", vehicleId: TARGET });
    run(1);
    wait(SYNC_MS);
    await link(engine.snapshot());
    expect(push.mock.lastCall![0]).toMatchObject([{ state: "closed" }]);
    wait(SYNC_MS);
    await link(engine.snapshot());
    expect(push).toHaveBeenCalledTimes(3);
  });

  it("keeps the alert and waits longer when the backend is down", async () => {
    const { engine, run, push, link, wait } = setup();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    engine.command({ type: "attack", vehicleId: TARGET, kind: "fuzz" });
    run(4);
    push.mockRejectedValueOnce(new Error("down"));
    await link(engine.snapshot());
    wait(SYNC_MS);
    await link(engine.snapshot());
    expect(push).toHaveBeenCalledTimes(1);
    wait(RETRY_MS);
    await link(engine.snapshot());
    expect(push).toHaveBeenCalledTimes(2);
  });
});
