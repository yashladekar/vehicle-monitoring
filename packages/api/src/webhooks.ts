import { createHmac } from "node:crypto";
import { lookup } from "node:dns";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";

import type { Database } from "@vehicle-monitoring/db";
import {
  webhookDeliveries,
  webhooks,
  workspaceEvents,
} from "@vehicle-monitoring/db/schema/workspace";
import {
  WORKSPACE_EVENTS,
  type WebhookFormat,
  type WorkspaceEvent,
} from "@vehicle-monitoring/voc-core/workspace";
import { and, asc, eq, inArray, lt, lte } from "drizzle-orm";

import { toEvent } from "./events";

const TIMEOUT_MS = 5000;
const BATCH = 20;
/** Minutes before each retry. After the last one the delivery is given up. */
const RETRY_AFTER_MIN = [1, 5, 30, 120, 720];
export const EVENT_RETENTION_DAYS = 30;

// --- Safe requests ---------------------------------------------------------

// Webhook addresses are typed in by users, so they must not reach the server's own network.
const blockedV4 = new BlockList();
for (const [net, bits] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.168.0.0", 16],
  ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 3],
] as const)
  blockedV4.addSubnet(net, bits);
const publicV6 = new BlockList();
publicV6.addSubnet("2000::", 3, "ipv6");
// Ranges that only wrap another address, or exist for documentation.
const wrappedV6 = new BlockList();
for (const [net, bits] of [["2001::", 32], ["2001:db8::", 32], ["2002::", 16]] as const)
  wrappedV6.addSubnet(net, bits, "ipv6");

export function isPublicAddress(address: string) {
  if (isIP(address) === 4) return !blockedV4.check(address);
  return isIP(address) === 6 && publicV6.check(address, "ipv6") && !wrappedV6.check(address, "ipv6");
}

/** Why an address cannot be used as a webhook, or null when it can. */
export function webhookUrlProblem(value: string, allowPrivate = false): string | null {
  if (!URL.canParse(value)) return "Enter a full web address.";
  const url = new URL(value);
  if (url.username || url.password) return "Leave the user name and password out of the address.";
  if (allowPrivate && url.protocol === "http:") return null;
  if (url.protocol !== "https:") return "The address must start with https://";
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (!allowPrivate && isIP(host) && !isPublicAddress(host))
    return "The address must be reachable from the internet.";
  return null;
}

/** Checks the address that is really used for the connection, so DNS cannot change it in between. */
const publicLookup: LookupFunction = (hostname, options, callback) =>
  lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error, "", 0);
    if (addresses.length === 0 || addresses.some((a) => !isPublicAddress(a.address)))
      return callback(new Error("The address is on a private network"), "", 0);
    if (options.all) return callback(null, addresses);
    callback(null, addresses[0]!.address, addresses[0]!.family);
  });

export type Send = (
  url: string,
  headers: Record<string, string>,
  body: string,
  allowPrivate: boolean,
) => Promise<number>;

/** Answers with the HTTP status. Redirects are not followed: they could lead anywhere. */
const post: Send = (url, headers, body, allowPrivate) =>
  new Promise((resolve, reject) => {
    const problem = webhookUrlProblem(url, allowPrivate);
    if (problem) return reject(new Error(problem));
    const request = url.startsWith("https:") ? httpsRequest : httpRequest;
    const call = request(
      url,
      {
        method: "POST",
        headers: { ...headers, "content-length": String(Buffer.byteLength(body)) },
        signal: AbortSignal.timeout(TIMEOUT_MS),
        agent: false,
        lookup: allowPrivate ? undefined : publicLookup,
      },
      (response) => {
        resolve(response.statusCode ?? 0);
        // Nothing in the answer is used, so it is not downloaded.
        response.on("error", () => undefined);
        response.destroy();
      },
    );
    call.on("error", reject);
    call.end(body);
  });

// --- Formats ---------------------------------------------------------------

type Target = { url: string; secret: string; format: WebhookFormat };
type Outgoing = Omit<WorkspaceEvent, "type"> & { type: WorkspaceEvent["type"] | "webhook.test" };

const slackText = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function describe({ type, actor, data }: Outgoing) {
  const title = type === "webhook.test" ? "Test message" : WORKSPACE_EVENTS[type];
  const facts = ["vehicleId", "dtc", "kind", "name", "state", "version", "reason"]
    .flatMap((key) => (typeof data[key] === "string" ? [data[key]] : []))
    .join(", ");
  return `*${title}*${facts ? `\n${slackText(facts)}` : ""}\n_${slackText(actor)}_`;
}

/**
 * How each kind of receiver wants its request. To connect another service, add its format here and
 * in `WEBHOOK_FORMATS`. "standard" follows standardwebhooks.com, so receivers can use a library.
 */
const FORMATS: Record<
  WebhookFormat,
  (event: Outgoing, secret: string) => { body: string; headers?: Record<string, string> }
> = {
  standard: (event, secret) => {
    const body = JSON.stringify(event);
    const timestamp = String(Math.floor(Date.now() / 1000));
    const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
    const signature = createHmac("sha256", key)
      .update(`${event.id}.${timestamp}.${body}`)
      .digest("base64");
    return {
      body,
      headers: {
        "webhook-id": event.id,
        "webhook-timestamp": timestamp,
        "webhook-signature": `v1,${signature}`,
      },
    };
  },
  slack: (event) => ({ body: JSON.stringify({ text: describe(event) }) }),
};

/** Sends one event and says how it went, in words fit for the settings page. */
export async function callWebhook(
  target: Target,
  event: Outgoing,
  { allowPrivateWebhooks = false, send = post }: { allowPrivateWebhooks?: boolean; send?: Send } = {},
): Promise<{ ok: boolean; result: string }> {
  try {
    const { body, headers } = FORMATS[target.format](event, target.secret);
    const status = await send(
      target.url,
      { "content-type": "application/json", "user-agent": "vehicle-operation-control", ...headers },
      body,
      allowPrivateWebhooks,
    );
    return { ok: status >= 200 && status < 300, result: `Answered ${status}` };
  } catch (error) {
    const timedOut = error instanceof Error && error.name === "AbortError";
    return {
      ok: false,
      result: timedOut
        ? "No answer within 5 seconds"
        : `Not reached: ${error instanceof Error ? error.message : "unknown error"}`.slice(0, 200),
    };
  }
}

// --- Delivery --------------------------------------------------------------

/**
 * Sends what is due, from any workspace. The server has no background process, so this runs after
 * requests that log events, and from the maintenance endpoint for retries in quiet hours.
 *
 * A delivery's next attempt is set before it is sent. If this process dies, it is sent again later:
 * receivers may see an event twice, never zero times, and can recognise it by its id.
 */
export async function dispatchWebhooks(
  db: Database,
  options: { allowPrivateWebhooks?: boolean; send?: Send } = {},
): Promise<{ sent: number; failed: number }> {
  const due = await db.transaction(async (tx) => {
    const rows = await tx
      .select({ id: webhookDeliveries.id, attempts: webhookDeliveries.attempts })
      .from(webhookDeliveries)
      .where(
        and(eq(webhookDeliveries.status, "pending"), lte(webhookDeliveries.nextAttemptAt, new Date())),
      )
      .orderBy(asc(webhookDeliveries.nextAttemptAt))
      .limit(BATCH)
      .for("update", { skipLocked: true });
    for (const { id, attempts } of rows) {
      const wait = RETRY_AFTER_MIN[Math.min(attempts, RETRY_AFTER_MIN.length - 1)]!;
      await tx
        .update(webhookDeliveries)
        .set({ attempts: attempts + 1, nextAttemptAt: new Date(Date.now() + wait * 60_000) })
        .where(eq(webhookDeliveries.id, id));
    }
    return rows;
  });
  if (due.length === 0) return { sent: 0, failed: 0 };

  const jobs = await db
    .select({ delivery: webhookDeliveries, webhook: webhooks, event: workspaceEvents })
    .from(webhookDeliveries)
    .innerJoin(webhooks, eq(webhooks.id, webhookDeliveries.webhookId))
    .innerJoin(workspaceEvents, eq(workspaceEvents.seq, webhookDeliveries.eventSeq))
    .where(inArray(webhookDeliveries.id, due.map((d) => d.id)));
  const outcomes = await Promise.all(
    jobs.map(async ({ delivery, webhook, event }) => {
      const { ok, result } = webhook.enabled
        ? await callWebhook(webhook, toEvent(event), options)
        : { ok: false, result: "Webhook is off" };
      const last = !webhook.enabled || delivery.attempts > RETRY_AFTER_MIN.length;
      await db
        .update(webhookDeliveries)
        .set({ result, status: ok ? "delivered" : last ? "failed" : "pending" })
        .where(eq(webhookDeliveries.id, delivery.id));
      return ok;
    }),
  );
  const sent = outcomes.filter(Boolean).length;
  return { sent, failed: outcomes.length - sent };
}

/** Deliveries go with their events. */
export const pruneEvents = (db: Pick<Database, "delete">) =>
  db
    .delete(workspaceEvents)
    .where(
      lt(workspaceEvents.createdAt, new Date(Date.now() - EVENT_RETENTION_DAYS * 86_400_000)),
    );
