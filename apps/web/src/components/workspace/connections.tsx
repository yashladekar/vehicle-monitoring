"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { Button } from "@vehicle-monitoring/ui/components/button";
import { Checkbox } from "@vehicle-monitoring/ui/components/checkbox";
import { Input } from "@vehicle-monitoring/ui/components/input";
import {
  API_SCOPE_LABEL,
  API_SCOPES,
  type ApiScope,
  WEBHOOK_FORMAT_LABEL,
  WEBHOOK_FORMATS,
  type WebhookFormat,
  WORKSPACE_EVENT_TYPES,
  WORKSPACE_EVENTS,
  type WorkspaceEventType,
} from "@vehicle-monitoring/voc-core";
import { useState } from "react";
import { toast } from "sonner";

import { serverUrl } from "@/lib/server-url";
import { useTRPC } from "@/utils/trpc";

import { Panel, selectClass } from "./account-page";
import { Secret } from "./secret";
import { useSettled } from "./use-settled";

function Choices<T extends string>({
  legend,
  options,
  chosen,
  onChange,
}: {
  legend: string;
  options: { id: T; label: string }[];
  chosen: T[];
  onChange: (chosen: T[]) => void;
}) {
  return (
    <fieldset>
      <legend className="mb-2">{legend}</legend>
      <div className="grid gap-2 sm:grid-cols-2">
        {options.map(({ id, label }) => (
          <label key={id} className="flex items-start gap-2.5">
            <Checkbox
              className="mt-0.5"
              checked={chosen.includes(id)}
              onCheckedChange={(checked) =>
                onChange(checked ? [...chosen, id] : chosen.filter((c) => c !== id))
              }
            />
            <span>
              {label}
              <span className="block font-mono text-xs text-muted-foreground">{id}</span>
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** Keys let other applications in. */
export function ApiKeys({ workspaceId }: { workspaceId: string }) {
  const trpc = useTRPC();
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState<ApiScope[]>(["fleet:read"]);
  const keys = useQuery(trpc.integration.keys.queryOptions({ workspaceId }));
  const settled = useSettled();
  const create = useMutation(
    trpc.integration.createKey.mutationOptions({
      ...settled,
      onSuccess: () => {
        setName("");
        return settled.onSuccess();
      },
    }),
  );
  const revoke = useMutation(trpc.integration.revokeKey.mutationOptions(settled));
  const api = `${serverUrl()}/v1`;
  return (
    <Panel
      title="API keys"
      note={
        <>
          For applications that read from this fleet or send data to it, at{" "}
          <span className="font-mono text-xs break-all">{api}</span>. The{" "}
          <a className="underline" href={`${api}/openapi.json`} target="_blank" rel="noreferrer">
            OpenAPI description
          </a>{" "}
          lists every call.
        </>
      }
    >
      {keys.data && keys.data.length > 0 && (
        <ul className="divide-y border-y">
          {keys.data.map((k) => (
            <li key={k.id} className="flex flex-wrap items-center gap-3 py-2.5">
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium">
                  {k.name} <span className="font-mono text-xs">{k.prefix}…</span>
                </p>
                <p className="text-muted-foreground">
                  {k.scopes.join(", ")}.{" "}
                  {k.lastUsedAt
                    ? `Last used ${new Date(k.lastUsedAt).toLocaleString("en-GB")}`
                    : "Never used"}
                </p>
              </div>
              <Button
                variant="outline"
                disabled={revoke.isPending}
                onClick={() => {
                  if (window.confirm(`Revoke ${k.name}? The application using it stops working.`))
                    revoke.mutate({ workspaceId, id: k.id });
                }}
              >
                Revoke
              </Button>
            </li>
          ))}
        </ul>
      )}
      {create.data && <Secret label="API key" value={create.data.key} />}
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          create.mutate({ workspaceId, name, scopes });
        }}
      >
        <label className="block space-y-1.5">
          <span>Application</span>
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Dispatch system"
            minLength={2}
            maxLength={40}
            required
          />
        </label>
        <Choices
          legend="It may"
          options={API_SCOPES.map((id) => ({ id, label: API_SCOPE_LABEL[id] }))}
          chosen={scopes}
          onChange={setScopes}
        />
        <Button type="submit" disabled={create.isPending || scopes.length === 0}>
          Create key
        </Button>
      </form>
    </Panel>
  );
}

const DELIVERY_LABEL = { pending: "Will be retried", delivered: "Delivered", failed: "Given up" };

/** Webhooks tell other applications what happened here. */
export function Webhooks({ workspaceId }: { workspaceId: string }) {
  const trpc = useTRPC();
  const [url, setUrl] = useState("");
  const [format, setFormat] = useState<WebhookFormat>("standard");
  const [events, setEvents] = useState<WorkspaceEventType[]>([]);
  const hooks = useQuery(trpc.integration.webhooks.queryOptions({ workspaceId }));
  const settled = useSettled();
  const create = useMutation(
    trpc.integration.createWebhook.mutationOptions({
      ...settled,
      onSuccess: () => {
        setUrl("");
        return settled.onSuccess();
      },
    }),
  );
  const enable = useMutation(trpc.integration.setWebhookEnabled.mutationOptions(settled));
  const remove = useMutation(trpc.integration.removeWebhook.mutationOptions(settled));
  const test = useMutation(
    trpc.integration.testWebhook.mutationOptions({
      onSuccess: ({ ok, result }) => void (ok ? toast.success(result) : toast.error(result)),
      onError: settled.onError,
    }),
  );
  return (
    <Panel
      title="Webhooks"
      note="Calls another application when something happens in this fleet. A failed call is tried up to five more times."
    >
      {hooks.data && hooks.data.length > 0 && (
        <ul className="divide-y border-y">
          {hooks.data.map((h) => (
            <li key={h.id} className="space-y-2 py-3">
              <div className="flex flex-wrap items-center gap-2">
                <div className="min-w-0 flex-1 basis-64">
                  <p className="font-mono text-xs break-all">{h.url}</p>
                  <p className="text-muted-foreground">
                    {WEBHOOK_FORMAT_LABEL[h.format]},{" "}
                    {h.events.length === 0 ? "every event" : h.events.join(", ")}
                    {!h.enabled && ". Paused"}
                  </p>
                </div>
                <Button
                  variant="outline"
                  disabled={test.isPending}
                  onClick={() => test.mutate({ workspaceId, id: h.id })}
                >
                  Send test
                </Button>
                <Button
                  variant="outline"
                  disabled={enable.isPending}
                  onClick={() => enable.mutate({ workspaceId, id: h.id, enabled: !h.enabled })}
                >
                  {h.enabled ? "Pause" : "Resume"}
                </Button>
                <Button
                  variant="outline"
                  disabled={remove.isPending}
                  onClick={() => remove.mutate({ workspaceId, id: h.id })}
                >
                  Remove
                </Button>
              </div>
              {h.recent.length > 0 && (
                <ul className="space-y-1 text-xs text-muted-foreground">
                  {h.recent.map((d) => (
                    <li key={d.id}>
                      {new Date(d.at).toLocaleTimeString("en-GB")} {d.type}:{" "}
                      {d.attempts === 0 ? "Waiting to be sent" : DELIVERY_LABEL[d.status]}
                      {d.result && `. ${d.result}`}
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
      )}
      {create.data?.secret && <Secret label="Signing secret" value={create.data.secret} />}
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          create.mutate({ workspaceId, url, format, events });
        }}
      >
        <div className="flex flex-wrap items-end gap-2">
          <label className="min-w-64 flex-1 space-y-1.5">
            <span>Address</span>
            <Input
              type="url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://example.com/fleet-events"
              maxLength={500}
              required
            />
          </label>
          <select
            aria-label="Format"
            value={format}
            onChange={(e) => setFormat(e.target.value as WebhookFormat)}
            className={selectClass}
          >
            {WEBHOOK_FORMATS.map((f) => (
              <option key={f} value={f}>
                {WEBHOOK_FORMAT_LABEL[f]}
              </option>
            ))}
          </select>
        </div>
        <details>
          <summary className="cursor-pointer">
            {events.length === 0 ? "Sends every event. Choose some instead" : `${events.length} chosen`}
          </summary>
          <div className="pt-3">
            <Choices
              legend="Only send"
              options={WORKSPACE_EVENT_TYPES.map((id) => ({ id, label: WORKSPACE_EVENTS[id] }))}
              chosen={events}
              onChange={setEvents}
            />
          </div>
        </details>
        <Button type="submit" disabled={create.isPending}>
          Add webhook
        </Button>
      </form>
    </Panel>
  );
}
