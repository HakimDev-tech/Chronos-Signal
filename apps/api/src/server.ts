import type { FastifyInstance } from "fastify";
import { Pool } from "pg";
import { PostgresGameStore } from "./persistence/postgres.js";
import { buildApp } from "./app.js";
import { resolveMissionIntegrationConfig } from "./config/integrations.js";
import { loadEnvironment } from "./config/env.js";
import { GameEngine } from "./game-engine/index.js";
import { MISSION_CONTENT, PRODUCTION_GAME_RULES } from "./mission/content.js";
import { DashboardTelemetryHub } from "./telemetry/hub.js";
import { GeminiDialogue } from "./gemini/dialogue.js";
import { createGeminiVoiceHandlers } from "./gemini/voice-handlers.js";
import { registerDashboardAssets } from "./dashboard-assets.js";

async function startServer(): Promise<void> {
  const environment = loadEnvironment();
  const integration = resolveMissionIntegrationConfig(environment);
  if (environment.NODE_ENV === "production" && !environment.DATABASE_URL) {
    throw new Error("DATABASE_URL is required in production; persistent mission state cannot use in-memory storage.");
  }
  if (environment.NODE_ENV === "production" && !integration) {
    throw new Error("Complete Gemini, Twilio Voice/SMS, public HTTPS/WSS, and dashboard configuration is required in production.");
  }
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
    if (!environment.DATABASE_URL) {
      throw new Error("DATABASE_URL is required when Twilio mission integrations are enabled; in-memory state is not safe for production.");
    }
    const database = new Pool({ connectionString: environment.DATABASE_URL, max: 10, connectionTimeoutMillis: 5_000, idleTimeoutMillis: 30_000 });
    const persistence = new PostgresGameStore(database);
    try {
      await persistence.initialize();
      await persistence.pruneExpiredRecords(Date.now());
    } catch (error) {
      await database.end();
      throw error;
    }
    const retentionPruner = setInterval(() => {
      void persistence.pruneExpiredRecords(Date.now()).catch((error: unknown) => {
        console.error("PostgreSQL retention cleanup failed", error);
      });
    }, 15 * 60_000);
    retentionPruner.unref();
    const engine = new GameEngine({ rules: PRODUCTION_GAME_RULES, store: persistence });
    await engine.initializeEventCursor();
    const eventPoller = setInterval(() => {
      void engine.pollPersistedEvents().catch((error: unknown) => console.error("Persistent event polling failed", error));
    }, 500);
    eventPoller.unref();
    const deadlineReconciler = setInterval(() => {
      void engine.reconcileDeadlines().catch((error: unknown) => {
        console.error("Persistent mission deadline reconciliation failed", error);
      });
    }, 1_000);
    deadlineReconciler.unref();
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
        },
        database
      });
      app.addHook("onClose", async () => {
        clearInterval(deadlineReconciler);
        clearInterval(eventPoller);
        clearInterval(retentionPruner);
        telemetry.close();
        engine.dispose();
        await database.end();
      });
    } catch (error) {
      clearInterval(deadlineReconciler);
      clearInterval(eventPoller);
      clearInterval(retentionPruner);
      telemetry.close();
      engine.dispose();
      await database.end();
      throw error;
    }
  }

  await registerDashboardAssets(app, "apps/dashboard/dist");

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
