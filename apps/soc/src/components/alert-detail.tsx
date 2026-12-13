"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@vehicle-monitoring/ui/components/button";
import { Checkbox } from "@vehicle-monitoring/ui/components/checkbox";
import { Textarea } from "@vehicle-monitoring/ui/components/textarea";
import { cn } from "@vehicle-monitoring/ui/lib/utils";
import { formatCanId } from "@vehicle-monitoring/voc-core/can";
import { ATTACKS, IDS_RULES } from "@vehicle-monitoring/voc-core/ids";
import {
  ATM_TACTICS,
  ATM_URL,
  atmName,
  ATTACK_SEVERITY,
  ATTACK_TECHNIQUES,
  PLAYBOOKS,
  type Resolution,
  RESOLUTION_LABEL,
  RESOLUTIONS,
  SOC_ACTION_LABEL,
  type SocAction,
  socActionBlocker,
} from "@vehicle-monitoring/voc-core/soc";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";

import { type Alert, errorText, type Outputs, useTRPC } from "@/lib/api";
import { formatCount, formatDateTime, formatSeconds, timeAgo } from "@/lib/format";
import { downloadReport } from "@/lib/report";
import { useNow } from "@/lib/use-now";

import {
  CASE_LABEL,
  Empty,
  LoadError,
  Loading,
  Risk,
  Section,
  selectClass,
  Severity,
  VehicleCondition,
} from "./parts";
import { useMe } from "./shell";

type Detail = Outputs["alert"];

/** Every change on this page refreshes everything the SOC shows, and reports a refusal in words. */
function useSocMutationOptions() {
  const queryClient = useQueryClient();
  const trpc = useTRPC();
  return {
    onError: (error: unknown) => toast.error(errorText(error)),
    onSettled: () => queryClient.invalidateQueries({ queryKey: trpc.soc.pathKey() }),
  };
}

export function AlertDetail({ id }: { id: string }) {
  const trpc = useTRPC();
  const now = useNow();
  const { data, error, refetch } = useQuery(
    trpc.soc.alert.queryOptions({ id }, { refetchInterval: 2000 }),
  );
  if (!data) return error ? <LoadError error={error} retry={() => void refetch()} /> : <Loading />;
  const { alert } = data;
  return (
    <>
      <Header data={data} now={now} />
      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_24rem]">
        <div className="space-y-5">
          <Evidence alert={alert} />
          <Timeline data={data} now={now} />
        </div>
        <div className="space-y-5">
          <Response data={data} />
          <Playbook alert={alert} />
          <Techniques kind={alert.kind} />
          <Similar items={data.similar} now={now} />
        </div>
      </div>
    </>
  );
}

function Header({ data, now }: { data: Detail; now: number }) {
  const { alert, risk } = data;
  const me = useMe();
  const trpc = useTRPC();
  const logExport = useMutation(trpc.soc.logExport.mutationOptions(useSocMutationOptions()));
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">
            {ATTACKS[alert.kind].label} on{" "}
            <Link
              href={`/vehicles/${alert.vehicleId}`}
              className="underline decoration-border underline-offset-4 hover:decoration-foreground"
            >
              {alert.vehicleId}
            </Link>
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">{ATTACKS[alert.kind].summary}</p>
        </div>
        {me.can("investigate") && (
          <Button
            variant="outline"
            disabled={logExport.isPending}
            // Recorded first: nothing is exported without an audit entry.
            onClick={() =>
              logExport.mutate({ id: alert.id }, { onSuccess: () => downloadReport(data, me.name) })
            }
          >
            Export report
          </Button>
        )}
      </div>
      <dl className="flex flex-wrap gap-x-8 gap-y-3 border bg-card px-4 py-3 text-sm">
        <Fact label="Severity">
          <span title={ATTACK_SEVERITY[alert.kind].reason}>
            <Severity level={alert.severity} />
          </span>
        </Fact>
        <Fact label="Vehicle status">
          <VehicleCondition alert={alert} />
        </Fact>
        <Fact label="Case">
          {alert.resolution ? RESOLUTION_LABEL[alert.resolution] : CASE_LABEL[alert.caseStatus]}
        </Fact>
        <Fact label="Owner">
          <Owner alert={alert} />
        </Fact>
        <Fact label="Vehicle risk">
          <Risk score={risk} />
        </Fact>
        <Fact label="Detected">
          <time dateTime={String(alert.detectedAt)} title={formatDateTime(alert.detectedAt)}>
            {timeAgo(alert.detectedAt, now)}
          </time>
        </Fact>
      </dl>
    </div>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 flex min-h-7 items-center">{children}</dd>
    </div>
  );
}

function Owner({ alert }: { alert: Alert }) {
  const me = useMe();
  const trpc = useTRPC();
  const lead = me.can("assign");
  const people = useQuery(trpc.soc.assignees.queryOptions(undefined, { enabled: lead }));
  const assign = useMutation(trpc.soc.assign.mutationOptions(useSocMutationOptions()));
  const to = (userId: string | null) => assign.mutate({ id: alert.id, userId });

  if (alert.caseStatus === "resolved" || !me.can("investigate"))
    return alert.assigneeName ?? "Nobody";
  if (lead)
    return (
      <select
        aria-label="Owner"
        className={selectClass}
        value={alert.assigneeId ?? ""}
        disabled={assign.isPending}
        onChange={(e) => to(e.target.value || null)}
      >
        <option value="">Nobody</option>
        {/* Keeps the current owner selectable while the list loads. */}
        {alert.assigneeId && !people.data?.some((p) => p.id === alert.assigneeId) && (
          <option value={alert.assigneeId}>{alert.assigneeName}</option>
        )}
        {people.data?.map((p) => (
          <option key={p.id} value={p.id}>
            {p.id === me.id ? `${p.name} (you)` : p.name}
          </option>
        ))}
      </select>
    );
  if (alert.assigneeId && alert.assigneeId !== me.id) return alert.assigneeName;
  const mine = alert.assigneeId === me.id;
  return (
    <span className="flex items-center gap-2">
      {mine && "You"}
      <Button
        size="xs"
        variant={mine ? "outline" : "default"}
        disabled={assign.isPending}
        onClick={() => to(mine ? null : me.id)}
      >
        {mine ? "Hand back" : "Take this alert"}
      </Button>
    </span>
  );
}

function Evidence({ alert }: { alert: Alert }) {
  const { context } = alert;
  const facts = [
    ["Time to detect", formatSeconds(alert.detectedInS)],
    ["Time to isolate", formatSeconds(alert.containedInS)],
    ["Frames blocked", formatCount(alert.blockedFrames)],
    ["Bus load", `${Math.round(context.busLoadPct)}%`],
    ["Speed", `${Math.round(context.speedKph)} km/h in ${context.gear}`],
    ["Firmware", context.firmware],
    ["Fault codes", context.dtcs.join(", ") || "None"],
    ["Demo session", alert.source],
  ];
  return (
    <Section title="Evidence" aside="From CAN frames only">
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="border-b text-left text-xs text-muted-foreground">
            <tr>
              <th className="px-4 py-2 font-normal">Rule</th>
              <th className="px-4 py-2 font-normal">CAN ID</th>
              <th className="px-4 py-2 font-normal">What was seen</th>
            </tr>
          </thead>
          <tbody>
            {alert.findings.map((f) => (
              <tr key={`${f.rule}-${f.canId}`} className="border-b align-baseline">
                <td className="px-4 py-2 font-medium whitespace-nowrap">{IDS_RULES[f.rule]}</td>
                <td className="px-4 py-2 font-mono text-xs">
                  {f.canId === null ? "Several" : formatCanId(f.canId)}
                </td>
                <td className="px-4 py-2 text-muted-foreground">{f.evidence}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <dl className="grid grid-cols-2 gap-x-6 gap-y-3 p-4 text-sm sm:grid-cols-4">
        {facts.map(([label, value]) => (
          <div key={label}>
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </Section>
  );
}

function Timeline({ data, now }: { data: Detail; now: number }) {
  const me = useMe();
  const trpc = useTRPC();
  const [note, setNote] = useState("");
  const add = useMutation(trpc.soc.addNote.mutationOptions(useSocMutationOptions()));
  return (
    <Section title="Timeline">
      {me.can("investigate") && (
        <form
          className="space-y-2 px-4 pb-4"
          onSubmit={(e) => {
            e.preventDefault();
            add.mutate({ id: data.alert.id, text: note }, { onSuccess: () => setNote("") });
          }}
        >
          <Textarea
            aria-label="Note"
            placeholder="What did you find?"
            maxLength={2000}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
          <Button type="submit" size="sm" disabled={note.trim().length < 3 || add.isPending}>
            Add note
          </Button>
        </form>
      )}
      <ol className="border-t">
        {data.events.map((e) => (
          <li key={e.id} className="flex gap-4 border-b px-4 py-2.5 text-sm last:border-b-0">
            <time
              dateTime={String(e.createdAt)}
              title={formatDateTime(e.createdAt)}
              className="w-20 shrink-0 text-xs leading-5 text-muted-foreground"
            >
              {timeAgo(e.createdAt, now)}
            </time>
            <div className="min-w-0">
              <p className={cn("break-words whitespace-pre-wrap", e.type === "note" && "italic")}>
                {e.detail}
              </p>
              <p className="text-xs text-muted-foreground">{e.actorName ?? "Vehicle"}</p>
            </div>
          </li>
        ))}
      </ol>
    </Section>
  );
}

const CONSEQUENCE: Record<SocAction, string> = {
  isolate:
    "The gateway cuts off the attacked messages, and nearby cars ignore this car's broadcasts until the attack ends.",
  evict_node: "The rogue node is removed and the bus keys change. The car then rejoins the network.",
};

function Response({ data }: { data: Detail }) {
  const me = useMe();
  const { alert, actions } = data;
  const [open, setOpen] = useState<SocAction | "resolve" | "reopen" | null>(null);
  const resolved = alert.caseStatus === "resolved";
  const waiting = actions.find((a) => a.status === "pending");
  const next: SocAction = alert.vehicleState === "open" ? "isolate" : "evict_node";
  const blocker = socActionBlocker(next, alert);
  const close = () => setOpen(null);

  return (
    <Section title="Response">
      <div className="space-y-3 px-4 pb-4 text-sm">
        {waiting ? (
          <p role="status">
            {SOC_ACTION_LABEL[waiting.type]}: waiting for the vehicle to confirm…
          </p>
        ) : resolved ? (
          <p className="text-muted-foreground">
            This alert is resolved{alert.resolvedAt && ` since ${formatDateTime(alert.resolvedAt)}`}.
          </p>
        ) : blocker ? (
          <p className="text-muted-foreground">{blocker}</p>
        ) : !me.can("respond") ? (
          <p className="text-muted-foreground">Your role can view responses but not start them.</p>
        ) : (
          open !== next && (
            <Button className="w-full" onClick={() => setOpen(next)}>
              {SOC_ACTION_LABEL[next]}
            </Button>
          )
        )}
        {open === next && !waiting && !blocker && !resolved && (
          <ConfirmAction alert={alert} action={next} onClose={close} />
        )}
        {me.can("resolve") &&
          (resolved ? (
            open === "reopen" ? (
              <Reopen id={alert.id} onClose={close} />
            ) : (
              <Button variant="outline" className="w-full" onClick={() => setOpen("reopen")}>
                Reopen alert
              </Button>
            )
          ) : open === "resolve" ? (
            <Resolve id={alert.id} onClose={close} />
          ) : (
            !(alert.vehicleState === "open" && alert.live) && (
              <Button variant="outline" className="w-full" onClick={() => setOpen("resolve")}>
                Resolve alert
              </Button>
            )
          ))}
        {actions.length > 0 && (
          <ul className="space-y-1.5 border-t pt-3 text-xs">
            {actions.map((a) => (
              <li key={a.id} className="flex justify-between gap-3">
                <span>{SOC_ACTION_LABEL[a.type]}</span>
                <span className="whitespace-nowrap text-muted-foreground">
                  {a.status === "done"
                    ? "Confirmed by vehicle"
                    : a.status === "pending"
                      ? "Waiting"
                      : "Not confirmed"}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Section>
  );
}

/** A form that asks for a written reason before anything happens. */
function ReasonForm({
  label,
  submit,
  busy,
  destructive,
  onSubmit,
  onClose,
  children,
}: {
  label: string;
  submit: string;
  busy: boolean;
  destructive?: boolean;
  onSubmit: (text: string) => void;
  onClose: () => void;
  children?: React.ReactNode;
}) {
  const [text, setText] = useState("");
  return (
    <form
      className="space-y-2.5 border p-3"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit(text);
      }}
    >
      {children}
      <label className="block space-y-1.5 text-xs">
        <span>{label}</span>
        <Textarea autoFocus maxLength={500} value={text} onChange={(e) => setText(e.target.value)} />
      </label>
      <div className="flex gap-2">
        <Button
          type="submit"
          size="sm"
          variant={destructive ? "destructive" : "default"}
          disabled={busy || text.trim().length < 3}
        >
          {submit}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onClose}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function ConfirmAction({
  alert,
  action,
  onClose,
}: {
  alert: Alert;
  action: SocAction;
  onClose: () => void;
}) {
  const trpc = useTRPC();
  const respond = useMutation(trpc.soc.respond.mutationOptions(useSocMutationOptions()));
  return (
    <ReasonForm
      label="Reason, kept in the audit log"
      submit={action === "isolate" ? `Isolate ${alert.vehicleId}` : `Evict node on ${alert.vehicleId}`}
      destructive
      busy={respond.isPending}
      onClose={onClose}
      onSubmit={(reason) =>
        respond.mutate({ id: alert.id, action, reason }, { onSuccess: onClose })
      }
    >
      <p className="text-xs">{CONSEQUENCE[action]}</p>
    </ReasonForm>
  );
}

function Resolve({ id, onClose }: { id: string; onClose: () => void }) {
  const trpc = useTRPC();
  const [resolution, setResolution] = useState<Resolution>("true_positive");
  const resolve = useMutation(trpc.soc.resolve.mutationOptions(useSocMutationOptions()));
  return (
    <ReasonForm
      label="What happened, and what was done?"
      submit="Resolve alert"
      busy={resolve.isPending}
      onClose={onClose}
      onSubmit={(summary) => resolve.mutate({ id, resolution, summary }, { onSuccess: onClose })}
    >
      <label className="block space-y-1.5 text-xs">
        <span>Outcome</span>
        <select
          className={cn(selectClass, "block w-full")}
          value={resolution}
          onChange={(e) => setResolution(e.target.value as Resolution)}
        >
          {RESOLUTIONS.map((r) => (
            <option key={r} value={r}>
              {RESOLUTION_LABEL[r]}
            </option>
          ))}
        </select>
      </label>
    </ReasonForm>
  );
}

function Reopen({ id, onClose }: { id: string; onClose: () => void }) {
  const trpc = useTRPC();
  const reopen = useMutation(trpc.soc.reopen.mutationOptions(useSocMutationOptions()));
  return (
    <ReasonForm
      label="Why does it need another look?"
      submit="Reopen alert"
      busy={reopen.isPending}
      onClose={onClose}
      onSubmit={(reason) => reopen.mutate({ id, reason }, { onSuccess: onClose })}
    />
  );
}

function Playbook({ alert }: { alert: Alert }) {
  const me = useMe();
  const trpc = useTRPC();
  const step = useMutation(trpc.soc.setPlaybookStep.mutationOptions(useSocMutationOptions()));
  const steps = PLAYBOOKS[alert.kind];
  const locked = !me.can("investigate") || alert.caseStatus === "resolved" || step.isPending;
  return (
    <Section
      title="Playbook"
      aside={`${steps.filter((s) => alert.playbookDone.includes(s.id)).length} of ${steps.length} done`}
    >
      <ol className="space-y-3 px-4 pb-4">
        {steps.map((s) => {
          const done = alert.playbookDone.includes(s.id);
          return (
            <li key={s.id}>
              <label className="flex gap-3 text-sm">
                <Checkbox
                  className="mt-0.5"
                  checked={done}
                  disabled={locked}
                  onCheckedChange={(checked) =>
                    step.mutate({ id: alert.id, stepId: s.id, done: checked })
                  }
                />
                <span>
                  <span className={cn("font-medium", done && "text-muted-foreground line-through")}>
                    {s.title}
                  </span>
                  <span className="block text-xs text-muted-foreground">{s.detail}</span>
                </span>
              </label>
            </li>
          );
        })}
      </ol>
    </Section>
  );
}

function Techniques({ kind }: { kind: Alert["kind"] }) {
  return (
    <Section title="Attack techniques" aside={<Link href="/matrix" className="hover:text-foreground hover:underline">Matrix</Link>}>
      <ul className="space-y-3 px-4 pb-4 text-sm">
        {ATTACK_TECHNIQUES[kind].map((t) => (
          <li key={t.id}>
            <a
              href={`${ATM_URL}/technique/${t.tacticId}/${t.id}`}
              target="_blank"
              rel="noreferrer"
              className="font-medium underline decoration-border underline-offset-4 hover:decoration-foreground"
            >
              {atmName(t.id)}
            </a>{" "}
            <span className="text-xs text-muted-foreground">
              {t.basis === "implied" && "implied, "}
              {ATM_TACTICS.find((x) => x.id === t.tacticId)!.name}
            </span>
            <span className="block text-xs text-muted-foreground">{t.why}</span>
          </li>
        ))}
      </ul>
    </Section>
  );
}

function Similar({ items, now }: { items: Detail["similar"]; now: number }) {
  return (
    <Section title="Similar alerts">
      {items.length === 0 ? (
        <Empty>No other alert shares this vehicle or attack type.</Empty>
      ) : (
        <ul className="pb-2">
          {items.map(({ alert, reasons }) => (
            <li key={alert.id}>
              <Link href={`/alerts/${alert.id}`} className="block px-4 py-2 text-sm hover:bg-muted/60">
                <span className="flex justify-between gap-3">
                  <span className="font-medium">{alert.vehicleId}</span>
                  <span className="text-xs text-muted-foreground">
                    {timeAgo(alert.detectedAt, now)}
                  </span>
                </span>
                <span className="block text-xs text-muted-foreground first-letter:uppercase">
                  {reasons.join(", ")}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}
