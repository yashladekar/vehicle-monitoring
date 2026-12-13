import { z } from "zod";

export const CANARY_PERCENT = 5;
export const OTA_TARGET_VERSION = "4.2.2";
export const OTA_RELEASE_NOTE = "Gateway firewall: drop unauthenticated 0x0C0 frames";

export const rolloutStageSchema = z.enum(["blocked", "canary", "promoted", "rolled_back"]);
export type RolloutStage = z.infer<typeof rolloutStageSchema>;

/** What the canary group reports before a rollout can be promoted. */
export const canaryHealthSchema = z.object({
  sampled: z.number().int().positive(),
  failed: z.number().int().nonnegative(),
  meanBusLoadPct: z.number().min(0).max(100),
});
export type CanaryHealth = z.infer<typeof canaryHealthSchema>;

export const CANARY_LIMITS = { minSampleShare: 0.95, maxFailureRate: 0.01, maxBusLoadPct: 60 };

export const canarySize = (zoneFleet: number) =>
  Math.max(1, Math.ceil((zoneFleet * CANARY_PERCENT) / 100));

export function evaluateCanary(health: CanaryHealth, zoneFleet: number) {
  const expected = canarySize(zoneFleet);
  if (health.sampled < expected * CANARY_LIMITS.minSampleShare)
    return { healthy: false, reason: `Only ${health.sampled} of ${expected} canaries reported` };
  const rate = health.failed / health.sampled;
  if (rate > CANARY_LIMITS.maxFailureRate)
    return { healthy: false, reason: `Failure rate ${(rate * 100).toFixed(1)}% is above 1%` };
  if (health.meanBusLoadPct > CANARY_LIMITS.maxBusLoadPct)
    return {
      healthy: false,
      reason: `Bus load ${health.meanBusLoadPct.toFixed(0)}% is above ${CANARY_LIMITS.maxBusLoadPct}%`,
    };
  return { healthy: true, reason: "Canary group healthy" };
}
