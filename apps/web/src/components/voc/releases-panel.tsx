"use client";

import { useQuery } from "@tanstack/react-query";
import { Button } from "@vehicle-monitoring/ui/components/button";
import { Input } from "@vehicle-monitoring/ui/components/input";
import {
  ALL_APPROVAL_ROLES,
  APPROVAL_ROLES,
  type ApprovalRole,
  MIN_FLASH_SOC_PCT,
  RELEASE_MANIFEST,
} from "@vehicle-monitoring/voc-core";
import { CheckCircle2, CircleDashed } from "lucide-react";
import { useState } from "react";

import { downloadJson, formatCount } from "@/lib/format";
import { useSim } from "@/simulation/store";
import { useTRPC } from "@/utils/trpc";

import { Section } from "./operations-panel";
import { useVoc } from "./voc-provider";

const STAGE: Record<string, string> = {
  blocked: "Refused",
  canary: "Canary started",
  promoted: "Promoted to zone",
  rolled_back: "Rolled back",
};

export function ReleasesPanel() {
  const trpc = useTRPC();
  const { demoSessionId, workspace, approvals, manifestSha256, released } = useVoc();
  const patched = useSim(
    (s) => s.snapshot?.vehicles.filter((v) => v.firmware === RELEASE_MANIFEST.version).length ?? 0,
  );
  const total = useSim((s) => s.snapshot?.vehicles.length ?? 0);
  const rollouts = useQuery({
    ...trpc.ota.list.queryOptions({ demoSessionId }),
    meta: { silent: true },
    retry: 1,
  });

  const log = [
    ...approvals.map((a) => ({
      id: a.role as string,
      at: a.createdAt,
      text: `${APPROVAL_ROLES[a.role].label} signed`,
      note: a.approver,
    })),
    ...(rollouts.data ?? []).map((r) => ({
      id: r.id,
      at: new Date(r.createdAt),
      text: `${STAGE[r.stage]}, ${r.vehicleId}`,
      note: r.reason ?? `${formatCount(r.zoneFleet)} vehicles in zone`,
    })),
  ].sort((a, b) => b.at.getTime() - a.at.getTime());

  return (
    <>
      <Section
        title={`Release ${RELEASE_MANIFEST.version}`}
        aside={released ? "Released" : "In review"}
      >
        <p className="text-xs text-muted-foreground">{RELEASE_MANIFEST.note}</p>
        <ul className="space-y-2.5 text-xs">
          <Check done title="Compatible versions">
            Installs on {RELEASE_MANIFEST.compatibleFrom.join(", ")} and can roll back to{" "}
            {RELEASE_MANIFEST.rollbackTo}. {patched} of {total} live cars have it.
          </Check>
          <Check done={manifestSha256 !== null} title="Package contents fixed">
            {manifestSha256 ? (
              <span className="font-mono text-[11px] break-all">SHA-256 {manifestSha256}</span>
            ) : (
              "Waiting for the backend to confirm the digest."
            )}
          </Check>
          <Check done title="Type approval unaffected">
            {RELEASE_MANIFEST.typeApproval.map((t) => `${t.regulation} (${t.swin})`).join(", ")}{" "}
            unchanged.
          </Check>
          <Check done title="Checked on each car">
            In Park, stationary, and at least {MIN_FLASH_SOC_PCT}% battery on electric cars.
          </Check>
          {ALL_APPROVAL_ROLES.map((role) => (
            <SignOff key={role} role={role} />
          ))}
        </ul>
        <p className="text-xs text-muted-foreground">
          Modelled on UNECE R156.{" "}
          {workspace ? "Signatures come from member accounts." : "Names are not verified in this demo."}
        </p>
      </Section>

      <Section title="Decision log">
        {rollouts.isError && (
          <p className="text-xs text-muted-foreground">Saved rollouts are unavailable.</p>
        )}
        {log.length === 0 ? (
          <p className="text-sm text-muted-foreground">No decisions yet.</p>
        ) : (
          <ol className="space-y-2 text-xs">
            {log.map((e) => (
              <li key={e.id} className="flex justify-between gap-3">
                <span>
                  <span className="font-medium">{e.text}</span>
                  <span className="block text-muted-foreground">{e.note}</span>
                </span>
                <time
                  className="shrink-0 text-muted-foreground tabular-nums"
                  dateTime={e.at.toISOString()}
                >
                  {e.at.toLocaleTimeString("en-GB")}
                </time>
              </li>
            ))}
          </ol>
        )}
        <Button
          variant="outline"
          size="sm"
          disabled={!rollouts.data}
          onClick={() =>
            downloadJson(`release-${RELEASE_MANIFEST.version}-record.json`, {
              exportedAt: new Date(),
              note: workspace
                ? "Simulated data. Approvers are the signed-in accounts."
                : "Simulated demo data. Approver names are not verified.",
              manifest: RELEASE_MANIFEST,
              manifestSha256,
              approvals,
              rollouts: rollouts.data,
            })
          }
        >
          Export record
        </Button>
      </Section>
    </>
  );
}

function Check({
  done,
  title,
  children,
}: {
  done: boolean;
  title: string;
  children: React.ReactNode;
}) {
  const Icon = done ? CheckCircle2 : CircleDashed;
  return (
    <li className="flex gap-2.5">
      <Icon
        aria-label={done ? "Done" : "Pending"}
        className={`mt-px size-4 shrink-0 ${done ? "text-signal" : "text-muted-foreground"}`}
      />
      <div className="min-w-0 flex-1">
        <p className="font-medium">{title}</p>
        <div className="text-muted-foreground">{children}</div>
      </div>
    </li>
  );
}

function SignOff({ role }: { role: ApprovalRole }) {
  const { approvals, approve, workspace } = useVoc();
  const { label, duty, demoName } = APPROVAL_ROLES[role];
  const [name, setName] = useState(demoName);
  const [busy, setBusy] = useState(false);
  const signed = approvals.find((a) => a.role === role);
  return (
    <Check done={signed !== undefined} title={`${label} sign-off`}>
      {signed ? (
        `${signed.approver}, ${signed.createdAt.toLocaleTimeString("en-GB")}`
      ) : (
        <form
          className="space-y-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            setBusy(true);
            // In a workspace the server signs with the account and ignores this name.
            void approve(role, name.trim()).finally(() => setBusy(false));
          }}
        >
          <p>{duty}.</p>
          <div className="flex gap-1.5">
            {!workspace && (
              <Input
                aria-label={`${label} approver name`}
                value={name}
                minLength={2}
                maxLength={60}
                required
                onChange={(e) => setName(e.target.value)}
              />
            )}
            <Button type="submit" disabled={busy || name.trim().length < 2}>
              {workspace ? "Sign with my account" : "Sign"}
            </Button>
          </div>
        </form>
      )}
    </Check>
  );
}
