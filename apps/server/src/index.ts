import fastifyCors from "@fastify/cors";
import { fastifyTRPCPlugin, type FastifyTRPCPluginOptions } from "@trpc/server/adapters/fastify";
import { ingestTelemetry } from "@vehicle-monitoring/api/ingest";
import { appRouter, type AppRouter } from "@vehicle-monitoring/api/routers/index";
import Fastify from "fastify";

import { createContext } from "./context";
import { ENV } from "./env.server";
import { auth, db } from "./services";

const baseCorsConfig = {
  origin: ENV.SOC_ORIGIN ? [ENV.CORS_ORIGIN, ENV.SOC_ORIGIN] : ENV.CORS_ORIGIN,
  methods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization", "X-Requested-With"],
  credentials: true,
  maxAge: 86400,
};

const fastify = Fastify({
  logger: true,
  // tRPC joins batched procedure names into one path parameter, which outgrows the default of 100.
  routerOptions: { maxParamLength: 5000 },
});

fastify.register(fastifyCors, baseCorsConfig);

fastify.route({
  method: ["GET", "POST"],
  url: "/api/auth/*",
  async handler(request, reply) {
    try {
      const url = new URL(request.url, `http://${request.headers.host}`);
      const headers = new Headers();
      Object.entries(request.headers).forEach(([key, value]) => {
        if (value) headers.append(key, value.toString());
      });
      const req = new Request(url.toString(), {
        method: request.method,
        headers,
        body: request.body ? JSON.stringify(request.body) : undefined,
      });
      const response = await auth.handler(req);
      reply.status(response.status);
      response.headers.forEach((value, key) => reply.header(key, value));
      reply.send(response.body ? await response.text() : null);
    } catch (error) {
      fastify.log.error({ err: error }, "Authentication Error:");
      reply.status(500).send({
        error: "Internal authentication error",
        code: "AUTH_FAILURE",
      });
    }
  },
});

fastify.register(fastifyTRPCPlugin, {
  prefix: "/api/trpc",
  trpcOptions: {
    router: appRouter,
    createContext,
    onError({ path, error }) {
      console.error(`Error in tRPC handler on path '${path}':`, error);
    },
  } satisfies FastifyTRPCPluginOptions<AppRouter>["trpcOptions"],
});

/**
 * For an ESP32 or ELM327 bridge in a real car. Plain POST rather than a WebSocket, because this
 * runs on serverless functions. The README shows an example request.
 */
fastify.post("/api/telemetry/ingest", { bodyLimit: 16 * 1024 }, async (request, reply) => {
  try {
    const { status, body } = await ingestTelemetry(db, request.body);
    return reply.status(status).send(body);
  } catch (error) {
    // Database errors contain the query, so they go to the log and not to the caller.
    request.log.error({ err: error }, "Telemetry could not be stored");
    return reply.status(503).send({ error: "Telemetry could not be stored" });
  }
});

fastify.get("/", async () => {
  return "OK";
});

fastify.listen({ port: 3000 }, (err) => {
  if (err) {
    fastify.log.error(err);
    process.exit(1);
  }
  console.log("Server running on port 3000");
});
