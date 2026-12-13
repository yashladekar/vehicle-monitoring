import { ATTACKS, IDS_RULES } from "@vehicle-monitoring/voc-core/ids";
import {
  atmName,
  ATTACK_SEVERITY,
  ATTACK_TECHNIQUES,
  PLAYBOOKS,
  RESOLUTION_LABEL,
  SOC_ACTION_LABEL,
} from "@vehicle-monitoring/voc-core/soc";

import type { Outputs } from "./api";
import { formatDateTime, formatSeconds } from "./format";

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const esc = (value: unknown) => String(value).replace(/[&<>"']/g, (c) => ESCAPES[c]!);

const table = (head: string[], rows: unknown[][]) =>
  rows.length === 0
    ? "<p>None.</p>"
    : `<table><thead><tr>${head.map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead><tbody>${rows
        .map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join("")}</tr>`)
        .join("")}</tbody></table>`;

/** One self-contained page that opens in any browser and prints cleanly. All values are escaped. */
export function buildReport(
  { alert, events, actions }: Pick<Outputs["alert"], "alert" | "events" | "actions">,
  author: string,
  createdAt = new Date(),
) {
  const steps = PLAYBOOKS[alert.kind];
  const title = `${ATTACKS[alert.kind].label} on ${alert.vehicleId}`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title>
<style>
body{font:14px/1.5 system-ui,sans-serif;max-width:52rem;margin:2rem auto;padding:0 1rem;color:#14201f}
h1{font-size:1.6rem;margin:0}h2{font-size:1.05rem;margin:2rem 0 .5rem}
table{border-collapse:collapse;width:100%}th,td{text-align:left;vertical-align:top;padding:.35rem .75rem .35rem 0;border-bottom:1px solid #dbe2df;white-space:pre-wrap;overflow-wrap:anywhere}
th{font-weight:600}p.note{color:#566563}tr{break-inside:avoid}
</style></head><body>
<h1>${esc(title)}</h1>
<p class="note">Incident report exported by ${esc(author)} on ${esc(formatDateTime(createdAt))}. The vehicle and the attack are simulated. This is not a regulatory filing.</p>
<h2>Summary</h2>
${table(
  ["Item", "Value"],
  [
    ["Alert", alert.id],
    ["Severity", `${alert.severity}. ${ATTACK_SEVERITY[alert.kind].reason}.`],
    ["Outcome", alert.resolution ? RESOLUTION_LABEL[alert.resolution] : `Not resolved (${alert.caseStatus})`],
    ["Owner", alert.assigneeName ?? "Nobody"],
    ["Detected", formatDateTime(alert.detectedAt)],
    ["Time to detect", formatSeconds(alert.detectedInS)],
    ["Time to isolate", formatSeconds(alert.containedInS)],
    ["Frames blocked", alert.blockedFrames],
    ["Firmware", alert.context.firmware],
    ["Fault codes", alert.context.dtcs.join(", ") || "None"],
  ],
)}
<h2>Evidence</h2>
${table(["Rule", "What was seen"], alert.findings.map((f) => [IDS_RULES[f.rule], f.evidence]))}
<h2>Attack techniques (Auto-ISAC Automotive Threat Matrix)</h2>
${table(
  ["Technique", "Basis", "Why"],
  ATTACK_TECHNIQUES[alert.kind].map((t) => [`${t.id} ${atmName(t.id)}`, t.basis, t.why]),
)}
<h2>Response</h2>
${table(
  ["Requested", "Action", "Result", "Reason"],
  actions.map((a) => [
    formatDateTime(a.requestedAt),
    SOC_ACTION_LABEL[a.type],
    a.status === "done" ? "Confirmed by vehicle" : a.status === "pending" ? "Waiting" : "Not confirmed",
    a.reason,
  ]),
)}
<h2>Playbook</h2>
${table(["Step", "Done"], steps.map((s) => [s.title, alert.playbookDone.includes(s.id) ? "Yes" : "No"]))}
<h2>Timeline</h2>
${table(
  ["Time", "Who", "What"],
  [...events].reverse().map((e) => [formatDateTime(e.createdAt), e.actorName ?? "Vehicle", e.detail]),
)}
</body></html>`;
}

export function downloadReport(data: Outputs["alert"], author: string) {
  const url = URL.createObjectURL(new Blob([buildReport(data, author)], { type: "text/html" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `incident-${data.alert.vehicleId}-${data.alert.id.slice(0, 8)}.html`;
  link.click();
  // Revoked later, because some browsers start the download after the click handler returns.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
