import websocket from "@fastify/websocket";
import Fastify, { type FastifyServerOptions } from "fastify";
import { registerHealthRoutes } from "./routes/health.js";
import { registerTwilioVoiceRoutes, type TwilioVoiceOptions } from "./routes/twilio-voice.js";

export interface BuildAppOptions {
  logger?: FastifyServerOptions["logger"];
  voice?: TwilioVoiceOptions;
}

export async function buildApp(options: BuildAppOptions = {}) {
  const app = Fastify({
    logger: options.logger ?? false,
    disableRequestLogging: false
  });

  await app.register(websocket);
  await registerHealthRoutes(app);
  if (options.voice) await registerTwilioVoiceRoutes(app, options.voice);

  return app;
}
