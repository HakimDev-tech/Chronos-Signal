import type { FastifyInstance } from "fastify";
import { buildApp } from "./app.js";
import { resolveMissionIntegrationConfig } from "./config/integrations.js";
import { loadEnvironment } from "./config/env.js";
import { GameEngine } from "./game-engine/index.js";
import { MISSION_CONTENT, PRODUCTION_GAME_RULES } from "./mission/content.js";
import { DashboardTelemetryHub } from "./telemetry/hub.js";
import { GeminiDialogue } from "./gemini/dialogue.js";
import { createGeminiVoiceHandlers } from "./gemini/voice-handlers.js";

async function startServer(): Promise<void> {
  const environment = loadEnvironment();
  const integration = resolveMissionIntegrationConfig(environment);
  const logger = {
    level: environment.LOG_LEVEL,
    redact: {
      paths: [
        "req.headers.authorization",
        "req.headers.cookie",
        "req.headers.x-twilio-signature",
        "req.headers.sec-websocket-protocol",
        "req.body.From",
        "req.body.To",
        "req.body.Body",
        "req.body.CallSid",
        "req.body.MessageSid"
      ],
      censor: "[REDACTED]"
    }
  };

  let app: FastifyInstance;
  if (!integration) {
    app = await buildApp({ logger });
  } else {
    const engine = new GameEngine({ rules: PRODUCTION_GAME_RULES });
    const telemetry = new DashboardTelemetryHub(engine);
    const dialogue = new GeminiDialogue({
      apiKey: integration.geminiApiKey,
      model: environment.GEMINI_MODEL,
      timeoutMs: environment.GEMINI_TIMEOUT_MS,
      onTelemetry: telemetry.publish.bind(telemetry)
    });

    try {
      app = await buildApp({
        logger,
        voice: {
          engine,
          authToken: integration.authToken,
          publicBaseUrl: integration.publicBaseUrl,
          websocketUrl: integration.websocketUrl,
          ...createGeminiVoiceHandlers({ engine, dialogue })
        },
        sms: {
          engine,
          accountSid: integration.accountSid,
          authToken: integration.authToken,
          publicBaseUrl: integration.publicBaseUrl,
          ...(integration.fromNumber
            ? { fromNumber: integration.fromNumber }
            : { messagingServiceSid: integration.messagingServiceSid! }),
          puzzleClue: (language) => integration.smsPuzzleClueOverride ?? MISSION_CONTENT[language].smsClue
        },
        dashboard: {
          engine,
          accessToken: integration.dashboardAccessToken,
          telemetry
        }
      });
      app.addHook("onClose", async () => {
        telemetry.close();
        engine.dispose();
      });
    } catch (error) {
      telemetry.close();
      engine.dispose();
      throw error;
    }
  }

  const shutdown = async (signal: NodeJS.Signals): Promise<void> => {
    app.log.info({ signal }, "Shutting down API server");
    try {
      await app.close();
      process.exitCode = 0;
    } catch (error) {
      app.log.error({ err: error, signal }, "Graceful shutdown failed");
      process.exitCode = 1;
    }
  };

  process.once("SIGINT", () => void shutdown("SIGINT"));
  process.once("SIGTERM", () => void shutdown("SIGTERM"));

  if (integration) {
    app.log.info("Gemini, Twilio Voice, Twilio SMS, and dashboard integrations enabled.");
  } else {
    app.log.warn("Mission integrations are disabled; only health routes are active.");
  }

  try {
    const address = await app.listen({
      host: environment.HOST,
      port: environment.PORT
    });
    app.log.info({ address }, "Chronos Signal API listening");
  } catch (error) {
    app.log.fatal({ err: error }, "API startup failed");
    await app.close().catch(() => undefined);
    process.exitCode = 1;
  }
}

void startServer();
