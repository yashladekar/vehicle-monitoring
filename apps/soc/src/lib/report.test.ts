import { expect, it } from "vitest";

import { buildReport } from "./report";

type Data = Parameters<typeof buildReport>[0];

it("escapes everything that came from a vehicle or a person", () => {
  const evil = `<img src=x onerror="alert('x')">`;
  const at = "2026-12-14T10:00:00.000Z";
  const data: Data = {
    alert: {
      id: "a1",
      vehicleId: "VOC-1234",
      kind: "fuzz",
      severity: "medium",
      vehicleState: "closed",
      caseStatus: "resolved",
      resolution: "exercise",
      assigneeId: "u",
      assigneeName: evil,
      findings: [{ rule: "unknown_id", canId: null, frames: 1, evidence: evil }],
      context: { firmware: evil, speedKph: 0, gear: "P", busLoadPct: 1, cell: "", dtcs: [evil] },
      detectedInS: 1,
      containedInS: 2,
      blockedFrames: 3,
      playbookDone: ["confirm"],
      detectedAt: at,
      lastSeenAt: at,
      resolvedAt: at,
      source: "abcd",
      live: false,
    },
    events: [{ id: "e", actorName: evil, type: "note", detail: evil, createdAt: at }],
    actions: [{ id: "x", type: "isolate", status: "done", reason: evil, requestedAt: at }],
  };
  const html = buildReport(data, evil);
  expect(html).not.toContain("<img");
  expect(html.split("&lt;img").length - 1).toBe(8);
  expect(html).toContain("Planned exercise");
});
