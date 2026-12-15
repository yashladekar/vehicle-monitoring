import type { WorkspaceEvent } from "@vehicle-monitoring/voc-core";
import { describe, expect, it, vi } from "vitest";

import { createWorkspaceLink, POLL_MS, RETRY_MS } from "./workspace-link";

const event = (seq: number, own: boolean) =>
  ({ seq, own, type: "incident.opened", id: String(seq) }) as unknown as WorkspaceEvent & { own: boolean };

describe("workspace link", () => {
  it("passes on only what others did, and repeats it when applying failed", async () => {
    let time = 0;
    const log = [event(1, false)];
    const pull = vi.fn(async (after: number | undefined) =>
      after === undefined
        ? { cursor: log.at(-1)!.seq, events: [] }
        : { cursor: log.at(-1)!.seq, events: log.filter((e) => e.seq > after) },
    );
    const apply = vi.fn(async (_events: WorkspaceEvent[]) => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const link = createWorkspaceLink({ pull, apply, now: () => time });

    await link.poll();
    expect(pull).not.toHaveBeenCalled();
    await link.begin();
    log.push(event(2, true), event(3, false));
    apply.mockRejectedValueOnce(new Error("down"));
    await link.poll();
    await link.poll();
    expect(apply).toHaveBeenCalledTimes(1);
    time += RETRY_MS;
    await link.poll();
    expect(apply.mock.calls.map(([events]) => events.map((e) => e.seq))).toEqual([[3], [3]]);
    time += POLL_MS;
    await link.poll();
    expect(apply).toHaveBeenCalledTimes(2);
  });
});
