import websocket from "@fastify/websocket";
import Fastify, { type FastifyServerOptions } from "fastify";
import type { GameEngine } from "./game-engine/index.js";
import { registerHealthRoutes } from "./routes/health.js";
import { registerTwilioSmsRoutes } from "./routes/twilio-sms.js";
import { registerTwilioVoiceRoutes, type TwilioVoiceOptions } from "./routes/twilio-voice.js";
import { TwilioSmsClient, type TwilioSmsClientOptions } from "./twilio/messaging.js";
import { registerTwilioFormParser } from "./twilio/form.js";
import { TwilioSessionRegistry } from "./twilio/session-registry.js";
import { DashboardTelemetryHub } from "./telemetry/hub.js";
import { registerDashboardTelemetryRoutes } from "./routes/dashboard-telemetry.js";

export interface TwilioSmsOptions extends TwilioSmsClientOptions {
  readonly engine: GameEngine;
  readonly publicBaseUrl: string;
  readonly puzzleClue: string;
}

export interface BuildAppOptions {
  logger?: FastifyServerOptions["logger"];
  voice?: TwilioVoiceOptions;
  sms?: TwilioSmsOptions;
  telemetry?: { readonly engine: GameEngine; readonly accessToken: string };
}

function speechFallback(language: "en" | "fr", delivered: boolean): string {
  if (delivered) {
    return language === "fr"
      ? "Je viens de t'envoyer le schéma électrique par SMS. Examine-le et dis-moi ce que tu en déduis."
      : "I've just sent the electrical schematic by text. Examine it and tell me what you can infer.";
  }
  return language === "fr"
    ? "Le schéma n'a pas pu être envoyé. La liaison SMS est instable ; nous devons réessayer."
    : "The schematic could not be sent. The messaging link is unstable; we need to try again.";
}

export async function buildApp(options: BuildAppOptions = {}) {
  const app = Fastify({
    logger: options.logger ?? false,
    disableRequestLogging: false
  });

  await app.register(websocket);
  await registerHealthRoutes(app);

  if (options.sms && !options.voice) {
    throw new Error("Twilio SMS integration requires the matching Voice integration.");
  }
  if (options.voice && options.sms && options.voice.engine !== options.sms.engine) {
    throw new Error("Twilio Voice and SMS must share the same GameEngine instance.");
  }
  if (options.voice && options.sms && (
    options.voice.authToken !== options.sms.authToken ||
    options.voice.publicBaseUrl !== options.sms.publicBaseUrl
  )) {
    throw new Error("Twilio Voice and SMS must use the same Auth Token and public HTTPS origin.");
  }

  if (options.telemetry && options.voice && options.telemetry.engine !== options.voice.engine) {
    throw new Error("Dashboard telemetry and Twilio Voice must share the same GameEngine instance.");
  }
  if (options.telemetry && options.sms && options.telemetry.engine !== options.sms.engine) {
    throw new Error("Dashboard telemetry and Twilio SMS must share the same GameEngine instance.");
  }

  const registry = new TwilioSessionRegistry();
  const telemetry = options.telemetry
    ? new DashboardTelemetryHub(options.telemetry)
    : undefined;
  if (telemetry) {
    await registerDashboardTelemetryRoutes(app, telemetry);
    app.addHook("onClose", async () => telemetry.dispose());
  }
  if (options.voice || options.sms) registerTwilioFormParser(app);

  if (options.sms) {
    if (!options.sms.puzzleClue.trim() || options.sms.puzzleClue.length > 1_600) {
      throw new Error("The configured SMS puzzle clue must contain 1 to 1600 characters.");
    }
    const client = new TwilioSmsClient(options.sms);
    await registerTwilioSmsRoutes(app, {
      engine: options.sms.engine,
      registry,
      authToken: options.sms.authToken,
      publicBaseUrl: options.sms.publicBaseUrl
    });

    if (options.voice) {
      const originalHandler = options.voice.onPuzzleOneSolved;
      const originalPrompt = options.voice.onPrompt;
      const originalInterrupt = options.voice.onInterrupt;
      const originalLanguage = options.voice.onLanguageSelected;
      const originalEnded = options.voice.onSessionEnded;
      await registerTwilioVoiceRoutes(app, {
        ...options.voice,
        onPrompt: async (input) => {
          if (!originalPrompt) return;
          const startedAt = performance.now();
          try {
            await originalPrompt(input);
            telemetry?.recordSystemEvent({
              category: "ai", type: "ai_response_completed",
              message: "AI response completed", sessionId: input.sessionId,
              durationMs: performance.now() - startedAt
            });
            telemetry?.recordSystemEvent({
              category: "voice", type: "voice_turn_completed",
              message: "Voice response pipeline completed", sessionId: input.sessionId,
              durationMs: performance.now() - startedAt
            });
          } catch (error) {
            telemetry?.recordSystemEvent({
              category: "ai", type: "ai_response_failed",
              message: "AI response failed", sessionId: input.sessionId,
              durationMs: performance.now() - startedAt
            });
            telemetry?.recordSystemEvent({
              category: "voice", type: "voice_turn_failed",
              message: "Voice response pipeline failed", sessionId: input.sessionId,
              durationMs: performance.now() - startedAt
            });
            throw error;
          }
        },
        onInterrupt: async (input) => {
          telemetry?.recordSystemEvent({
            category: "voice", type: "voice_interrupted",
            message: "Caller interrupted the current response", sessionId: input.sessionId
          });
          await originalInterrupt?.(input);
        },
        onLanguageSelected: async (input) => {
          telemetry?.recordSystemEvent({
            category: "voice", type: "voice_language_selected",
            message: `Voice language selected: ${input.language.toUpperCase()}`,
            sessionId: input.sessionId
          });
          await originalLanguage?.(input);
        },
        onSessionEnded: async (input) => {
          telemetry?.recordSystemEvent({
            category: "voice", type: "voice_session_ended",
            message: "Voice session ended", sessionId: input.sessionId
          });
          await originalEnded?.(input);
        },
        onPuzzleOneSolved: async (input) => {
          try {
            await originalHandler?.(input);
          } catch (error) {
            app.log.warn({ err: error }, "Custom puzzle-one callback failed");
          }

          const binding = registry.getBySessionId(input.sessionId);
          if (!binding) {
            telemetry?.recordSystemEvent({
              category: "sms", type: "sms_failed",
              message: "Schematic delivery failed: no active phone binding", sessionId: input.sessionId
            });
            input.sendText(speechFallback(input.language, false), true);
            return;
          }
          try {
            await client.send({ to: binding.playerNumber, body: options.sms!.puzzleClue });
            telemetry?.recordSystemEvent({
              category: "sms", type: "sms_sent",
              message: "Electrical schematic sent by SMS", sessionId: input.sessionId
            });
            input.sendText(speechFallback(input.language, true), true);
          } catch (error) {
            app.log.error({ err: error }, "Failed to send the puzzle schematic by SMS");
            telemetry?.recordSystemEvent({
              category: "sms", type: "sms_failed",
              message: "Electrical schematic SMS delivery failed", sessionId: input.sessionId
            });
            input.sendText(speechFallback(input.language, false), true);
          }
        }
      }, registry);
    }
  } else if (options.voice) {
    if (!telemetry) {
      await registerTwilioVoiceRoutes(app, options.voice, registry);
    } else {
      await registerTwilioVoiceRoutes(app, {
        ...options.voice,
        onPrompt: async (input) => {
          if (!options.voice?.onPrompt) return;
          const startedAt = performance.now();
          try {
            await options.voice.onPrompt(input);
            telemetry.recordSystemEvent({
              category: "ai", type: "ai_response_completed",
              message: "AI response completed", sessionId: input.sessionId,
              durationMs: performance.now() - startedAt
            });
            telemetry.recordSystemEvent({
              category: "voice", type: "voice_turn_completed",
              message: "Voice response pipeline completed", sessionId: input.sessionId,
              durationMs: performance.now() - startedAt
            });
          } catch (error) {
            telemetry.recordSystemEvent({
              category: "ai", type: "ai_response_failed",
              message: "AI response failed", sessionId: input.sessionId,
              durationMs: performance.now() - startedAt
            });
            telemetry.recordSystemEvent({
              category: "voice", type: "voice_turn_failed",
              message: "Voice response pipeline failed", sessionId: input.sessionId,
              durationMs: performance.now() - startedAt
            });
            throw error;
          }
        },
        onInterrupt: async (input) => {
          telemetry.recordSystemEvent({
            category: "voice", type: "voice_interrupted",
            message: "Caller interrupted the current response", sessionId: input.sessionId
          });
          await options.voice?.onInterrupt?.(input);
        },
        onLanguageSelected: async (input) => {
          telemetry.recordSystemEvent({
            category: "voice", type: "voice_language_selected",
            message: `Voice language selected: ${input.language.toUpperCase()}`,
            sessionId: input.sessionId
          });
          await options.voice?.onLanguageSelected?.(input);
        },
        onSessionEnded: async (input) => {
          telemetry.recordSystemEvent({
            category: "voice", type: "voice_session_ended",
            message: "Voice session ended", sessionId: input.sessionId
          });
          await options.voice?.onSessionEnded?.(input);
        }
      }, registry);
    }
  }

  return app;
}
