import { describe, expect, it } from "vitest";

import {
  ATM_TACTICS,
  ATM_TECHNIQUE_COUNT,
  atmName,
  ATTACK_KINDS,
  ATTACK_TECHNIQUES,
  type RiskInput,
  SOC_ROLES,
  socCan,
  vehicleRisk,
} from "../src/index";

describe("SOC rules", () => {
  it("never takes a permission away as roles rise", () => {
    expect(SOC_ROLES.filter((r) => socCan(r, "read"))).toHaveLength(4);
    expect(SOC_ROLES.filter((r) => socCan(r, "respond"))).toEqual(["analyst", "lead", "admin"]);
    expect(SOC_ROLES.filter((r) => socCan(r, "audit"))).toEqual(["lead", "admin"]);
    expect(SOC_ROLES.filter((r) => socCan(r, "manage"))).toEqual(["admin"]);
    expect(socCan(null, "read")).toBe(false);
  });

  it("maps attacks only to techniques that the matrix lists under that tactic", () => {
    const listed = new Set(ATM_TACTICS.flatMap((t) => t.techniques));
    expect(listed.size).toBe(ATM_TECHNIQUE_COUNT);
    for (const id of listed) expect(atmName(id)).not.toBe(id);
    for (const kind of ATTACK_KINDS)
      for (const match of ATTACK_TECHNIQUES[kind])
        expect(ATM_TACTICS.find((t) => t.id === match.tacticId)!.techniques).toContain(match.id);
  });

  it("scores risk by severity, exposure, age and outcome", () => {
    const now = new Date("2026-12-14T12:00:00Z");
    const alert = (patch: Partial<RiskInput> = {}): RiskInput => ({
      severity: "critical",
      vehicleState: "contained",
      caseStatus: "new",
      resolution: null,
      detectedAt: now,
      ...patch,
    });
    const daysAgo = (d: number) => new Date(now.getTime() - d * 86_400_000);
    expect(vehicleRisk([], now)).toBe(0);
    expect(vehicleRisk([alert()], now)).toBe(40);
    expect(vehicleRisk([alert({ vehicleState: "open" })], now)).toBe(60);
    expect(vehicleRisk([alert({ detectedAt: daysAgo(7) })], now)).toBe(20);
    expect(vehicleRisk([alert({ detectedAt: daysAgo(31) })], now)).toBe(0);
    expect(vehicleRisk([alert({ caseStatus: "resolved", resolution: "true_positive" })], now)).toBe(12);
    expect(vehicleRisk([alert({ caseStatus: "resolved", resolution: "false_positive" })], now)).toBe(0);
    expect(vehicleRisk(Array.from({ length: 9 }, () => alert()), now)).toBe(100);
  });
});
