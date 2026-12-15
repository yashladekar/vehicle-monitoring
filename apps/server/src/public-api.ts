import { timingSafeEqual } from "node:crypto";

import { createRateLimiter } from "@vehicle-monitoring/api/api-keys";
import { pruneExpired } from "@vehicle-monitoring/api/fleet-records";
import { ingestTelemetry } from "@vehicle-monitoring/api/ingest";
import { handleRest, openApiDocument, REST_PREFIX, ROUTES } from "@vehicle-monitoring/api/rest";
import { hashToken } from "@vehicle-monitoring/api/secrets";
import { dispatchWebhooks, pruneEvents } from "@vehicle-monitoring/api/webhooks";
import type { FastifyInstance } from "fastify";

import { baseContext } from "./context";
import { ENV } from "./env.server";

/** A bridge sends about once a second, so this leaves room for five cars behind one address. */
export const INGEST_CALLS_PER_MINUTE = 300;

const sameSecret = (a: string, b: string) =>
  timingSafeEqual(Buffer.from(hashToken(a)), Buffer.from(hashToken(b)));

/**
 * Everything that other applications call, as opposed to our own web apps, which use tRPC. The
 * routes themselves are defined in packages/api; this only connects them to HTTP.
 */
export async function publicApi(app: FastifyInstance) {
  const { db } = baseContext;
  // Database errors contain the query, so they go to the log and not to the caller.
  app.setErrorHandler<Error & { statusCode?: number }>((error, request, reply) => {
    const status = error.statusCode ?? 500;
    if (status < 500)
      return reply.status(status).send({ error: { code: "BAD_REQUEST", message: error.message } });
    request.log.error({ err: error }, "Public API call failed");
    return reply
      .status(500)
      .send({ error: { code: "INTERNAL_SERVER_ERROR", message: "Something went wrong here." } });
  });

  for (const route of ROUTES)
    app.route({
      method: route.method,
      url: REST_PREFIX + route.path.replace(/\{(\w+)\}/g, ":$1"),
      bodyLimit: 16 * 1024,
      handler: async (request, reply) => {
        const { params, query, body, headers } = request;
        const response = await handleRest(baseContext, route, {
          authorization: headers.authorization,
          params,
          query,
          body,
        });
        return reply.status(response.status).headers(response.headers ?? {}).send(response.body);
      },
    });

  // Relative to the document's own address. Varlock blocks responses that contain the server's one.
  const document = openApiDocument(REST_PREFIX);
  app.get(`${REST_PREFIX}/openapi.json`, async () => document);

  /**
   * For an ESP32 or ELM327 bridge that sends to one browser's anonymous demo. Plain POST rather than
   * a WebSocket, because this runs on serverless functions. Workspaces use /api/v1/telemetry.
   */
  // shortcut: counts per function instance, so a caller spread over many instances gets more; add a
  // Vercel Firewall rate-limit rule when that matters.
  const overLimit = createRateLimiter(INGEST_CALLS_PER_MINUTE);
  app.post("/api/telemetry/ingest", { bodyLimit: 16 * 1024 }, async (request, reply) => {
    // Vercel sets x-real-ip to the caller's address; without it, this is a local run.
    const realIp = request.headers["x-real-ip"];
    const wait = overLimit((typeof realIp === "string" && realIp) || request.ip);
    if (wait > 0)
      return reply
        .status(429)
        .header("retry-after", String(wait))
        .send({ error: `Too many readings. Try again in ${wait} s.` });
    try {
      const { status, body } = await ingestTelemetry(db, request.body);
      return reply.status(status).send(body);
    } catch (error) {
      request.log.error({ err: error }, "Telemetry could not be stored");
      return reply.status(503).send({ error: "Telemetry could not be stored" });
    }
  });

  /**
   * The Vercel cron in vercel.json calls it with GET; any other scheduler may POST. Without one,
   * webhooks are retried when the next event is sent, and old demos and sign-ins are never removed.
   */
  app.route({
    method: ["GET", "POST"],
    url: "/api/maintenance",
    handler: async (request, reply) => {
      const given = request.headers.authorization?.replace(/^Bearer /i, "") ?? "";
      if (!ENV.MAINTENANCE_SECRET || !sameSecret(given, ENV.MAINTENANCE_SECRET))
        return reply.status(404).send({ error: { code: "NOT_FOUND", message: "Not found" } });
      await pruneEvents(db);
      const pruned = await pruneExpired(db);
      return { ...(await dispatchWebhooks(db, baseContext)), ...pruned };
    },
  });
}
