import websocket from "@fastify/websocket";
import Fastify, { type FastifyServerOptions } from "fastify";
import { registerHealthRoutes } from "./routes/health.js";

export interface BuildAppOptions {
  logger?: FastifyServerOptions["logger"];
}

export async function buildApp(options: BuildAppOptions = {}) {
  const app = Fastify({
    logger: options.logger ?? false,
    disableRequestLogging: false
  });

  await app.register(websocket);
  await registerHealthRoutes(app);

  return app;
}
