import websocket from "@fastify/websocket";
import Fastify, { type FastifyServerOptions } from "fastify";
import type { GameEngine } from "./game-engine/index.js";
import { registerHealthRoutes } from "./routes/health.js";
import { registerTwilioSmsRoutes } from "./routes/twilio-sms.js";
import { registerTwilioVoiceRoutes, type TwilioVoiceOptions } from "./routes/twilio-voice.js";
import { TwilioSmsClient, type TwilioSmsClientOptions } from "./twilio/messaging.js";
import { registerTwilioFormParser } from "./twilio/form.js";
import { TwilioSessionRegistry } from "./twilio/session-registry.js";

export interface TwilioSmsOptions extends TwilioSmsClientOptions {
  readonly engine: GameEngine;
  readonly publicBaseUrl: string;
  readonly puzzleClue: string;
}

export interface BuildAppOptions {
  logger?: FastifyServerOptions["logger"];
  voice?: TwilioVoiceOptions;
  sms?: TwilioSmsOptions;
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

  const registry = new TwilioSessionRegistry();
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
      await registerTwilioVoiceRoutes(app, {
        ...options.voice,
        onPuzzleOneSolved: async (input) => {
          try {
            await originalHandler?.(input);
          } catch (error) {
            app.log.warn({ err: error }, "Custom puzzle-one callback failed");
          }

          const binding = registry.getBySessionId(input.sessionId);
          if (!binding) {
            input.sendText(speechFallback(input.language, false), true);
            return;
          }
          try {
            await client.send({ to: binding.playerNumber, body: options.sms!.puzzleClue });
            input.sendText(speechFallback(input.language, true), true);
          } catch (error) {
            app.log.error({ err: error }, "Failed to send the puzzle schematic by SMS");
            input.sendText(speechFallback(input.language, false), true);
          }
        }
      }, registry);
    }
  } else if (options.voice) {
    await registerTwilioVoiceRoutes(app, options.voice, registry);
  }

  return app;
}
