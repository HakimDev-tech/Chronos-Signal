import websocket from "@fastify/websocket";
import Fastify, { type FastifyServerOptions } from "fastify";
import type { Pool } from "pg";
import type { GameEngine } from "./game-engine/index.js";
import type { Language } from "./game-engine/types.js";
import { MISSION_CONTENT } from "./mission/content.js";
import { PostgresDashboardTicketStore, registerDashboardRoutes } from "./routes/dashboard.js";
import { registerHealthRoutes } from "./routes/health.js";
import { registerTwilioSmsRoutes } from "./routes/twilio-sms.js";
import { registerTwilioVoiceRoutes, type TwilioVoiceOptions } from "./routes/twilio-voice.js";
import { DashboardTelemetryHub } from "./telemetry/hub.js";
import { TwilioSmsClient, type TwilioSmsClientOptions } from "./twilio/messaging.js";
import { registerTwilioFormParser } from "./twilio/form.js";
import { PostgresTwilioSessionRegistry, TwilioSessionRegistry } from "./twilio/session-registry.js";
import { PostgresGameStore } from "./persistence/postgres.js";

export interface TwilioSmsOptions extends TwilioSmsClientOptions {
  readonly engine: GameEngine;
  readonly publicBaseUrl: string;
  readonly puzzleClue: string | ((language: Language) => string);
}

export interface DashboardOptions {
  readonly engine: GameEngine;
  readonly accessToken: string;
  readonly telemetry?: DashboardTelemetryHub;
}

export interface BuildAppOptions {
  logger?: FastifyServerOptions["logger"];
  voice?: TwilioVoiceOptions;
  sms?: TwilioSmsOptions;
  dashboard?: DashboardOptions;
  database?: Pool;
}

function speechFallback(language: "en" | "fr", delivered: boolean): string {
  return delivered
    ? language === "fr"
      ? "Je viens de t'envoyer le schema electrique par SMS. Suis le bus principal et identifie le relais ouvert."
      : "I've sent the power schematic by text. Follow the main bus and identify the open relay."
    : MISSION_CONTENT[language].smsFallbackSpeech;
}

export async function buildApp(options: BuildAppOptions = {}) {
  const app = Fastify({
    logger: options.logger ?? false,
    disableRequestLogging: false
  });

  await app.register(websocket);
  await registerHealthRoutes(app, options.database);

  if (options.sms && !options.voice) {
    throw new Error("Twilio SMS integration requires the matching Voice integration.");
  }
  if (options.voice && options.sms && options.voice.engine !== options.sms.engine) {
    throw new Error("Twilio Voice and SMS must share the same GameEngine instance.");
  }
  if (options.dashboard && options.voice && options.dashboard.engine !== options.voice.engine) {
    throw new Error("Dashboard telemetry and Twilio Voice must share the same GameEngine instance.");
  }
  if (options.dashboard && options.sms && options.dashboard.engine !== options.sms.engine) {
    throw new Error("Dashboard telemetry and Twilio SMS must share the same GameEngine instance.");
  }
  if (options.voice && options.sms && (
    options.voice.authToken !== options.sms.authToken ||
    options.voice.publicBaseUrl !== options.sms.publicBaseUrl
  )) {
    throw new Error("Twilio Voice and SMS must use the same Auth Token and public HTTPS origin.");
  }
  if (options.dashboard && options.dashboard.accessToken.trim().length < 32) {
    throw new Error("Dashboard access token must contain at least 32 characters.");
  }
  if (options.sms) {
    const clues = typeof options.sms.puzzleClue === "string"
      ? [options.sms.puzzleClue]
      : [options.sms.puzzleClue("en"), options.sms.puzzleClue("fr")];
    if (clues.some((clue) => !clue.trim() || clue.length > 1_600)) {
      throw new Error("Each configured SMS puzzle clue must contain 1 to 1600 characters.");
    }
  }

  const smsClient = options.sms ? new TwilioSmsClient(options.sms) : undefined;
  const persistence = options.database ? new PostgresGameStore(options.database) : undefined;
  const registry = persistence ? new PostgresTwilioSessionRegistry(persistence) : new TwilioSessionRegistry();
  if (options.voice || options.sms) registerTwilioFormParser(app);

  const telemetry = options.dashboard?.telemetry ??
    (options.dashboard ? new DashboardTelemetryHub(options.dashboard.engine) : undefined);
  const ownsTelemetry = Boolean(options.dashboard && !options.dashboard.telemetry);
  if (ownsTelemetry && telemetry) app.addHook("onClose", async () => telemetry.close());

  try {
    if (options.dashboard && telemetry) {
      await registerDashboardRoutes(app, {
        engine: options.dashboard.engine,
        accessToken: options.dashboard.accessToken,
        telemetry,
        ...(persistence ? { ticketStore: new PostgresDashboardTicketStore(persistence) } : {})
      });
    }

    if (options.sms) {
      await registerTwilioSmsRoutes(app, {
        engine: options.sms.engine,
        registry,
        authToken: options.sms.authToken,
        publicBaseUrl: options.sms.publicBaseUrl,
        ...(persistence ? { idempotencyStore: persistence } : {}),
        ...(telemetry ? { onTelemetry: telemetry.publish.bind(telemetry) } : {}),
        onSmsResult: ({ language, accepted }) => accepted
          ? MISSION_CONTENT[language].smsAccepted
          : MISSION_CONTENT[language].smsRejected
      });
    }

    if (options.voice) {
      const originalVoice = options.voice;
      const originalPuzzleHandler = originalVoice.onPuzzleOneSolved;
      const originalDtmfHandler = originalVoice.onDtmfInput;
      const originalConnected = originalVoice.onSessionConnected;
      const originalEnded = originalVoice.onSessionEnded;

      const voiceOptions: TwilioVoiceOptions = {
        ...originalVoice,
        onDtmfInput: async (input) => {
          try { await originalDtmfHandler?.(input); }
          catch (error) { app.log.warn({ err: error }, "Custom DTMF callback failed"); }
          input.sendText(MISSION_CONTENT[input.language].dtmfRetry, true);
        },
        onSessionConnected: async (input) => {
          telemetry?.publish({ type: "voice_connected", sessionId: input.sessionId });
          await originalConnected?.(input);
        },
        onSessionEnded: async (input) => {
          telemetry?.publish({ type: "voice_disconnected", sessionId: input.sessionId });
          await originalEnded?.(input);
        },
        onPuzzleOneSolved: async (input) => {
          try { await originalPuzzleHandler?.(input); }
          catch (error) { app.log.warn({ err: error }, "Custom puzzle-one callback failed"); }

          if (!options.sms || !smsClient) return;
          const binding = await registry.getBySessionId(input.sessionId);
          if (!binding) {
            await originalVoice.engine.disconnect(input.sessionId);
            input.sendText(MISSION_CONTENT[input.language].smsLinkFailureMessage, true);
            telemetry?.publish({ type: "sms_outbound_failed", sessionId: input.sessionId, details: { reason: "session_binding_missing" } });
            return;
          }

          const startedAt = Date.now();
          telemetry?.publish({ type: "sms_outbound_started", sessionId: input.sessionId });
          try {
            const puzzleClue = typeof options.sms.puzzleClue === "string"
              ? options.sms.puzzleClue
              : options.sms.puzzleClue(input.language);
            const sent = await smsClient.send({ to: binding.playerNumber, body: puzzleClue });
            telemetry?.publish({
              type: "sms_outbound_sent", sessionId: input.sessionId,
              details: { durationMs: Date.now() - startedAt, providerStatus: sent.status ?? "unknown" }
            });
            input.sendText(speechFallback(input.language, true), true);
          } catch {
            telemetry?.publish({
              type: "sms_outbound_failed", sessionId: input.sessionId,
              details: { durationMs: Date.now() - startedAt, reason: "provider_error" }
            });
            app.log.error("Failed to send the puzzle schematic by SMS");
            input.sendText(speechFallback(input.language, false), true);
          }
        }
      };
      await registerTwilioVoiceRoutes(app, voiceOptions, registry);
    }
  } catch (error) {
    if (ownsTelemetry) telemetry?.close();
    await app.close().catch(() => undefined);
    throw error;
  }

  return app;
}
