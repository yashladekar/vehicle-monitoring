import { timingSafeEqual } from "node:crypto";

import { ingestTelemetry } from "@vehicle-monitoring/api/ingest";
import { handleRest, openApiDocument, REST_PREFIX, ROUTES } from "@vehicle-monitoring/api/rest";
import { hashToken } from "@vehicle-monitoring/api/secrets";
import { dispatchWebhooks, pruneEvents } from "@vehicle-monitoring/api/webhooks";
import type { FastifyInstance } from "fastify";

import { baseContext } from "./context";
import { ENV } from "./env.server";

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
  app.post("/api/telemetry/ingest", { bodyLimit: 16 * 1024 }, async (request, reply) => {
    try {
      const { status, body } = await ingestTelemetry(db, request.body);
      return reply.status(status).send(body);
    } catch (error) {
      request.log.error({ err: error }, "Telemetry could not be stored");
      return reply.status(503).send({ error: "Telemetry could not be stored" });
    }
  });

  /** Call it from any scheduler. Without one, webhooks are retried when the next event is sent. */
  app.post("/api/maintenance", async (request, reply) => {
    const given = request.headers.authorization?.replace(/^Bearer /i, "") ?? "";
    if (!ENV.MAINTENANCE_SECRET || !sameSecret(given, ENV.MAINTENANCE_SECRET))
      return reply.status(404).send({ error: { code: "NOT_FOUND", message: "Not found" } });
    await pruneEvents(db);
    return dispatchWebhooks(db, baseContext);
  });
}
