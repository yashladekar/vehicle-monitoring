import { z } from "zod";

import { vehicleIdSchema } from "./fleet";
import { type AttackKind, ATTACKS, IDS_RULES, type IdsRule } from "./ids";

// --- Roles ------------------------------------------------------------------

export const SOC_ROLES = ["viewer", "analyst", "lead", "admin"] as const;
export type SocRole = (typeof SOC_ROLES)[number];
export const socRoleSchema = z.enum(SOC_ROLES);

export const SOC_PERMISSIONS = {
  read: "See alerts, vehicles and the threat matrix",
  investigate: "Take alerts, add notes, follow playbooks and export reports",
  respond: "Isolate vehicles and evict nodes",
  assign: "Assign alerts to other people",
  resolve: "Resolve and reopen alerts",
  audit: "Read the audit log",
  manage: "Give people access and change roles",
} as const;
export type SocPermission = keyof typeof SOC_PERMISSIONS;

const VIEWER: SocPermission[] = ["read"];
const ANALYST: SocPermission[] = [...VIEWER, "investigate", "respond"];
const LEAD: SocPermission[] = [...ANALYST, "assign", "resolve", "audit"];

/** The single source of truth for access. The API enforces it; the UI only hides what would fail. */
export const SOC_ROLE_INFO: Record<SocRole, { label: string; permissions: readonly SocPermission[] }> =
  {
    viewer: { label: "Viewer", permissions: VIEWER },
    analyst: { label: "Analyst", permissions: ANALYST },
    lead: { label: "Lead", permissions: LEAD },
    admin: { label: "Admin", permissions: [...LEAD, "manage"] },
  };

export const socCan = (role: SocRole | null | undefined, permission: SocPermission) =>
  !!role && SOC_ROLE_INFO[role].permissions.includes(permission);

// --- Alerts -----------------------------------------------------------------

export const ATTACK_KINDS = ["flood", "fuzz", "replay"] as const satisfies readonly AttackKind[];
export const attackKindSchema = z.enum(ATTACK_KINDS);

export const SOC_SEVERITIES = ["critical", "high", "medium"] as const;
export type SocSeverity = (typeof SOC_SEVERITIES)[number];
export const ATTACK_SEVERITY: Record<AttackKind, { severity: SocSeverity; reason: string }> = {
  flood: { severity: "critical", reason: "Saturates the bus, so genuine messages stop arriving" },
  replay: { severity: "high", reason: "Sends valid-looking torque requests to the powertrain" },
  fuzz: { severity: "medium", reason: "Probes for a reaction, with no known effect on driving" },
};

/** What the car reports. It is separate from the case status, which analysts own. */
export const VEHICLE_STATES = ["open", "contained", "closed"] as const;
export type VehicleThreatState = (typeof VEHICLE_STATES)[number];
export const CASE_STATUSES = ["new", "investigating", "resolved"] as const;
export type CaseStatus = (typeof CASE_STATUSES)[number];
export const RESOLUTIONS = ["true_positive", "exercise", "false_positive"] as const;
export type Resolution = (typeof RESOLUTIONS)[number];
export const RESOLUTION_LABEL: Record<Resolution, string> = {
  true_positive: "Real attack",
  exercise: "Planned exercise",
  false_positive: "False alarm",
};

export const SOC_ACTIONS = ["isolate", "evict_node"] as const;
export type SocAction = (typeof SOC_ACTIONS)[number];
export const SOC_ACTION_LABEL: Record<SocAction, string> = {
  isolate: "Isolate vehicle",
  evict_node: "Evict node and rotate keys",
};

/** The vehicle app reports an active alert every few seconds; silence this long means it is gone. */
export const SOC_LINK_TIMEOUT_MS = 20_000;
/** A command the car has not confirmed by now will not be delivered later. */
export const SOC_ACTION_TIMEOUT_MS = 60_000;

/** Why an action cannot run now, or null when it can. Mirrors what the gateway accepts. */
export function socActionBlocker(
  action: SocAction,
  alert: { kind: AttackKind; vehicleState: VehicleThreatState; live: boolean },
): string | null {
  if (alert.vehicleState === "closed") return "The attack has already ended.";
  if (!alert.live) return "No contact with the vehicle. Its app must be open to receive commands.";
  if (action === "isolate")
    return alert.vehicleState === "contained" ? "The vehicle is already isolated." : null;
  if (alert.vehicleState === "open") return "Isolate the vehicle first.";
  return alert.kind === "flood"
    ? "A flood exploits old firmware. Patch the car from Vehicle Operation Control."
    : null;
}

const RULES = Object.keys(IDS_RULES) as [IdsRule, ...IdsRule[]];

/** One alert as the vehicle app reports it. It comes from an anonymous browser, so it is bounded. */
export const alertReportSchema = z.object({
  sourceId: z.uuid(),
  vehicleId: vehicleIdSchema,
  kind: attackKindSchema,
  state: z.enum(VEHICLE_STATES),
  findings: z
    .array(
      z.object({
        rule: z.enum(RULES),
        canId: z.number().int().min(0).max(0x7ff).nullable(),
        frames: z.number().int().min(0).max(1_000_000),
        evidence: z.string().max(200),
      }),
    )
    .max(24),
  detectedInS: z.number().min(0).max(86_400).nullable(),
  containedInS: z.number().min(0).max(86_400).nullable(),
  blockedFrames: z.number().min(0).max(1e9).transform(Math.round),
  context: z.object({
    firmware: z.string().max(20),
    speedKph: z.number().min(0).max(400),
    gear: z.string().max(2),
    busLoadPct: z.number().min(0).max(100),
    cell: z.string().max(20),
    dtcs: z.array(z.string().max(8)).max(10),
  }),
});
export type AlertReport = z.infer<typeof alertReportSchema>;

// --- Playbooks --------------------------------------------------------------

export type PlaybookStep = { id: string; title: string; detail: string };

const CONFIRM: PlaybookStep = {
  id: "confirm",
  title: "Confirm the evidence",
  detail: "Read the rule findings and frame counts. A few odd frames can be noise. A steady stream is not.",
};
const SCOPE: PlaybookStep = {
  id: "scope",
  title: "Check the rest of the fleet",
  detail: "Look at similar alerts for the same attack or CAN ID on other vehicles.",
};
const ISOLATE: PlaybookStep = {
  id: "isolate",
  title: "Isolate the vehicle",
  detail: "The gateway blocks the source, and nearby cars ignore this car's messages.",
};
const EVICT: PlaybookStep = {
  id: "evict",
  title: "Evict the node and rotate keys",
  detail: "Removes the rogue node once the vehicle is isolated. The car should then report the attack ended.",
};
const RECORD: PlaybookStep = {
  id: "record",
  title: "Record the outcome",
  detail: "Write down the cause and what was done, then ask a lead to resolve the alert.",
};

export const PLAYBOOKS: Record<AttackKind, readonly PlaybookStep[]> = {
  flood: [
    CONFIRM,
    {
      id: "firewall",
      title: "Check that the gateway is blocking",
      detail: "The firewall isolates a flooded car by itself. Isolate it here if it is still exposed.",
    },
    {
      id: "safe_stop",
      title: "Get the vehicle to Park",
      detail: "Fleet Command can request a safe stop. An update is refused while the car is moving.",
    },
    {
      id: "patch",
      title: "Patch the firmware",
      detail: "Evicting the node does not end a flood. Deploy the signed release from Fleet Command.",
    },
    SCOPE,
    RECORD,
  ],
  fuzz: [
    CONFIRM,
    ISOLATE,
    {
      id: "reaction",
      title: "Look for a reaction",
      detail: "Check the vehicle's fault codes. A new code suggests the probing found something.",
    },
    EVICT,
    SCOPE,
    RECORD,
  ],
  replay: [
    CONFIRM,
    ISOLATE,
    {
      id: "torque",
      title: "Check driving behaviour",
      detail: "Replayed 0x0C8 frames request torque. Compare speed and gear with the black box in Fleet Command.",
    },
    EVICT,
    SCOPE,
    RECORD,
  ],
};

// --- Automotive Threat Matrix -----------------------------------------------

/**
 * Tactics and techniques from the Auto-ISAC Automotive Threat Matrix, read from
 * https://atm.automotiveisac.com on 2026-12-14. A technique can belong to several tactics.
 */
export const ATM_URL = "https://atm.automotiveisac.com";
const ATM_NAMES: Record<string, string> = {
  T0001: "Downgrade to Insecure Protocols",
  T0002: "Jamming or Denial of Service",
  T0003: "Manipulate Communications",
  T0004: "Analog Sensor Attacks",
  T0005: "Adversarial Machine Learning",
  T0006: "Removable Media",
  T0007: "Relay Communications",
  T0008: "Rogue Cellular Base Station",
  T0009: "Rogue Wi-Fi Access Point",
  T0010: "Aftermarket, Customer, or Dealer Equipment",
  T0011: "Browser Compromise",
  T0012: "Exploit via Radio Interface",
  T0013: "Exploit via Removable Media",
  T0014: "Malicious App",
  T0015: "Phishing",
  T0016: "Physical Modification",
  T0017: "Supply Chain Compromise",
  T0018: "Command and Scripting Interpreter",
  T0019: "Native API",
  T0020: "Abuse Standard Diagnostic Protocol for Persistence",
  T0021: "Disable Software Update",
  T0022: "Modify OS Kernel, Boot Partition, or System Partition",
  T0023: "Modify Isolated Execution Environment",
  T0024: "Abuse Elevation Control Mechanism",
  T0025: "Exploit Co-Located Computing Device for Privilege Escalation",
  T0026: "Exploit OS Vulnerability",
  T0027: "Exploit Isolated Execution Environment Vulnerability",
  T0028: "Hardware Fault Injection",
  T0029: "Process Injection",
  T0030: "Reprogram Co-Located Computing Device for Privilege Escalation",
  T0031: "Bypass Code Integrity Protections",
  T0032: "Bypass Network Filtering",
  T0033: "Bypass UDS Security Access",
  T0034: "Bypass Mandatory Access Control",
  T0035: "Capture SMS Message",
  T0036: "Input Capture",
  T0037: "Input Prompt",
  T0038: "Network Sniffing",
  T0039: "ECU Credential Dumping",
  T0040: "Unsecured Credentials",
  T0041: "URI Hijacking",
  T0042: "File and Directory Discovery",
  T0043: "Location Tracking",
  T0044: "Network Service Scanning",
  T0045: "Process Discovery",
  T0046: "Software Discovery",
  T0047: "System Information Discovery",
  T0048: "System Network Configuration Discovery",
  T0049: "System Network Connections Discovery",
  T0050: "Abuse Standard Diagnostic Protocol for Lateral Movement",
  T0051: "Bridge Vehicle Networks",
  T0052: "Exploit ECU for Lateral Movement",
  T0053: "Remote Services",
  T0054: "Reprogram ECU for Lateral Movement",
  T0055: "Abuse Standard Diagnostic Protocol for Collection",
  T0058: "Capture Camera or Audio",
  T0059: "Data from Local System",
  T0060: "Network Information Discovery",
  T0061: "Screen Capture",
  T0062: "Cellular Communication",
  T0063: "Internet Communication",
  T0064: "Receive Only Communication",
  T0065: "Short Range Wireless Communication",
  T0066: "Standard Cryptographic Protocol",
  T0067: "Abuse Standard Diagnostic Protocol for Affecting Vehicle Function",
  T0068: "CAN Bus Denial of Service",
  T0069: "Local Function",
  T0070: "Modify Bus Message",
  T0071: "Unintended Vehicle Network Message",
  T0072: "Denial of Service on Vehicle Function",
  T0073: "Physical Access",
  T0074: "Abuse Standard Diagnostic Protocol to Temporarily Modify Execution",
  T0075: "Compromise Cryptographic Security",
  T0076: "Gather Target Information – from Other",
  T0077: "Gather Target Information – from Vehicle",
};
const tactic = (id: string, name: string, techniques: string) => ({
  id: `ATM-${id}`,
  name,
  techniques: techniques.split(" ").map((t) => `ATM-T00${t}`),
});
export const ATM_TACTICS = [
  tactic("TA0000", "Reconnaissance", "76 77"),
  tactic("TA0001", "Manipulate Environment", "05 04 01 02 03 07 08 09"),
  tactic("TA0002", "Initial Access", "10 11 12 13 14 15 16 17"),
  tactic("TA0003", "Execution", "18 19 74"),
  tactic("TA0004", "Persistence", "20 21 22 23 75"),
  tactic("TA0005", "Privilege Escalation", "24 25 26 27 28 29 30 75"),
  tactic("TA0006", "Defense Evasion", "31 32 33 34 75"),
  tactic("TA0007", "Credential Access", "27 35 36 37 38 39 40 41"),
  tactic("TA0008", "Discovery", "42 43 44 45 46 47 48 49"),
  tactic("TA0009", "Lateral Movement", "50 51 52 53 54 75"),
  tactic("TA0010", "Collection", "35 36 38 43 55 58 59 60 61"),
  tactic("TA0011", "Command and Control", "10 62 63 64 65 66"),
  tactic("TA0012", "Exfiltration", "10 62 63 65 66 06 73"),
  tactic("TA0013", "Affect Vehicle Function", "05 04 67 68 72 69 70 71"),
];
export const ATM_TECHNIQUE_COUNT = Object.keys(ATM_NAMES).length;
export const atmName = (id: string) => ATM_NAMES[id.replace("ATM-", "")] ?? id;

export type TechniqueMatch = { id: string; tacticId: string; basis: "detected" | "implied"; why: string };
/** Our own reading of which technique each detected attack matches; Auto-ISAC has not reviewed it. */
export const ATTACK_TECHNIQUES: Record<AttackKind, readonly TechniqueMatch[]> = {
  flood: [
    {
      id: "ATM-T0068",
      tacticId: "ATM-TA0013",
      basis: "detected",
      why: "Forged high-priority frames fill the bus.",
    },
    {
      id: "ATM-T0071",
      tacticId: "ATM-TA0013",
      basis: "detected",
      why: "An unauthenticated node is sending messages.",
    },
  ],
  fuzz: [
    {
      id: "ATM-T0071",
      tacticId: "ATM-TA0013",
      basis: "detected",
      why: "Frames use IDs that no unit on this network owns.",
    },
  ],
  replay: [
    {
      id: "ATM-T0071",
      tacticId: "ATM-TA0013",
      basis: "detected",
      why: "Valid messages arrive out of sequence and too often.",
    },
    {
      id: "ATM-T0038",
      tacticId: "ATM-TA0010",
      basis: "implied",
      why: "The frame must have been recorded first. The recording itself was not seen.",
    },
  ],
};

// --- Risk and similarity ----------------------------------------------------

export type RiskInput = {
  severity: SocSeverity;
  vehicleState: VehicleThreatState;
  caseStatus: CaseStatus;
  resolution: Resolution | null;
  detectedAt: Date;
};
const SEVERITY_POINTS: Record<SocSeverity, number> = { critical: 40, high: 25, medium: 12 };
const RISK_HALF_LIFE_DAYS = 7;
export const RISK_WINDOW_DAYS = 30;

/** 0 to 100. Severity, halved every seven days, raised while exposed and cut once dealt with. */
export function vehicleRisk(alerts: readonly RiskInput[], now: Date): number {
  let total = 0;
  for (const a of alerts) {
    if (a.resolution === "false_positive" || a.resolution === "exercise") continue;
    const days = Math.max(0, (now.getTime() - a.detectedAt.getTime()) / 86_400_000);
    if (days > RISK_WINDOW_DAYS) continue;
    const state =
      a.caseStatus === "resolved" ? 0.3 : a.vehicleState === "open" ? 1.5 : a.vehicleState === "contained" ? 1 : 0.6;
    total += SEVERITY_POINTS[a.severity] * state * 0.5 ** (days / RISK_HALF_LIFE_DAYS);
  }
  return Math.min(100, Math.round(total));
}
export const riskBand = (score: number) => (score >= 60 ? "high" : score >= 25 ? "elevated" : "low");

type Comparable = {
  id: string;
  vehicleId: string;
  kind: AttackKind;
  findings: readonly { canId: number | null }[];
  detectedAt: Date;
};
/** Alerts that share something with this one, strongest match first, with the reasons. */
export function similarAlerts<T extends Comparable>(
  target: Comparable,
  candidates: readonly T[],
  limit = 5,
): { alert: T; reasons: string[] }[] {
  const ids = new Set(target.findings.flatMap((f) => (f.canId === null ? [] : [f.canId])));
  return candidates
    .filter((c) => c.id !== target.id)
    .map((alert) => {
      const reasons: string[] = [];
      let score = 0;
      if (alert.vehicleId === target.vehicleId) {
        score += 3;
        reasons.push("same vehicle");
      }
      if (alert.kind === target.kind) {
        score += 2;
        reasons.push(`also ${ATTACKS[alert.kind].label.toLowerCase()}`);
      }
      if (alert.findings.some((f) => f.canId !== null && ids.has(f.canId))) {
        score += 1;
        reasons.push("same CAN ID");
      }
      return { alert, reasons, score };
    })
    .filter((m) => m.score > 0)
    .sort((a, b) => b.score - a.score || b.alert.detectedAt.getTime() - a.alert.detectedAt.getTime())
    .slice(0, limit)
    .map(({ alert, reasons }) => ({ alert, reasons }));
}
