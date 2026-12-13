import { z } from "zod";

import type { Powertrain } from "./can";
import { BASE_FIRMWARE } from "./fleet";
import { OTA_RELEASE_NOTE, OTA_TARGET_VERSION } from "./ota";
import { checkFlashSafeState, type SafeStateResult, type VehicleMotion } from "./uds";

/**
 * Release governance modelled on a UNECE R156 software update management system. It demonstrates
 * the controls; it is not a certified process.
 */

export const approvalRoleSchema = z.enum(["homologation", "cybersecurity"]);
export type ApprovalRole = z.infer<typeof approvalRoleSchema>;
export const APPROVAL_ROLES: Record<ApprovalRole, { label: string; duty: string; demoName: string }> = {
  homologation: {
    label: "Homologation",
    duty: "Confirms type-approved systems are unchanged",
    demoName: "Homologation lead",
  },
  cybersecurity: {
    label: "Cybersecurity",
    duty: "Confirms the package is signed and risk-assessed",
    demoName: "Security lead",
  },
};
export const ALL_APPROVAL_ROLES = approvalRoleSchema.options;
export const missingApprovals = (given: readonly ApprovalRole[]) =>
  ALL_APPROVAL_ROLES.filter((r) => !given.includes(r));

/** Everything the sign-off covers. Its SHA-256 ties an approval to this exact content. */
export const RELEASE_MANIFEST = {
  version: OTA_TARGET_VERSION,
  note: OTA_RELEASE_NOTE,
  targetEcu: "GW",
  compatibleFrom: [BASE_FIRMWARE],
  rollbackTo: BASE_FIRMWARE,
  components: [
    { name: "gateway-firewall", version: "2.8.0", changed: true },
    { name: "secoc-keystore", version: "1.4.1", changed: true },
    { name: "autosar-os", version: "4.4.0", changed: false },
  ],
  /** Software identification numbers of type-approved systems. */
  typeApproval: [
    { regulation: "R79 steering", swin: "R79-VOC-0417", changed: false },
    { regulation: "R13-H braking", swin: "R13H-VOC-0388", changed: false },
  ],
} as const;

/** An update must be able to finish, or fall back, on the energy it starts with. */
export const MIN_FLASH_SOC_PCT = 20;

/** The motion interlock plus the power reserve, checked by the API and by the simulated ECU. */
export function checkFlashPreconditions({
  powertrain,
  socPct,
  ...motion
}: VehicleMotion & { powertrain: Powertrain; socPct: number }): SafeStateResult {
  const check = checkFlashSafeState(motion);
  if (powertrain !== "EV" || socPct >= MIN_FLASH_SOC_PCT) return check;
  const power = `battery is at ${Math.floor(socPct)}%, below ${MIN_FLASH_SOC_PCT}%`;
  return { safe: false, nrc: 0x22, reason: check.safe ? power : `${check.reason} and ${power}` };
}
