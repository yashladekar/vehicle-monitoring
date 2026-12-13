import { describe, expect, it, vi } from "vitest";

import { createLiveLink, POLL_MS, RETRY_MS } from "./live-link";

describe("live link", () => {
  it("asks only while enabled, at most once a second, and backs off after a failure", async () => {
    let time = 0;
    const pull = vi.fn(async () => {
      time += 100;
      return [{ vehicleId: "VOC-0001", sample: { speedKph: 40 }, ageMs: 250 }];
    });
    const send = vi.fn();
    const onStatus = vi.fn();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const link = createLiveLink({ pull, send, onStatus, now: () => time });

    await link.poll();
    expect(pull).not.toHaveBeenCalled();

    link.setEnabled(true);
    await link.poll();
    await link.poll();
    expect(pull).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith({
      type: "live",
      vehicleId: "VOC-0001",
      sample: { speedKph: 40 },
      ageMs: 350,
    });

    time += POLL_MS;
    pull.mockRejectedValueOnce(new Error("down"));
    await link.poll();
    expect(onStatus).toHaveBeenLastCalledWith("unreachable");
    time += RETRY_MS - 1;
    await link.poll();
    expect(pull).toHaveBeenCalledTimes(2);
    time += 1;
    await link.poll();
    expect(onStatus).toHaveBeenLastCalledWith("listening");

    link.setEnabled(false);
    time += RETRY_MS;
    await link.poll();
    expect(pull).toHaveBeenCalledTimes(3);
  });
});
