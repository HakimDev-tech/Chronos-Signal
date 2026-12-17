import { buildApp, type TwilioSmsOptions } from "./app.js";
import { loadEnvironment } from "./config/env.js";
import { GameEngine } from "./game-engine/index.js";
import { GeminiDialogue } from "./gemini/dialogue.js";
import type { TwilioVoiceOptions } from "./routes/twilio-voice.js";

async function startServer(): Promise<void> {
  const environment = loadEnvironment();
  const hasGameRules = Boolean(
    environment.GAME_AIRLOCK_SEQUENCE &&
    environment.GAME_POWER_CORE_ANSWER &&
    environment.GAME_NAVIGATION_ANSWER
  );
  const engine = hasGameRules
    ? new GameEngine({
        rules: {
          airlockSequence: environment.GAME_AIRLOCK_SEQUENCE!,
          powerCoreAnswer: environment.GAME_POWER_CORE_ANSWER!,
          navigationAnswer: environment.GAME_NAVIGATION_ANSWER!
        }
      })
    : undefined;

  const dialogue = environment.GEMINI_API_KEY
    ? new GeminiDialogue({
        apiKey: environment.GEMINI_API_KEY,
        model: environment.GEMINI_MODEL,
        timeoutMs: environment.GEMINI_TIMEOUT_MS
      })
    : undefined;

  let voice: TwilioVoiceOptions | undefined;
  if (engine && dialogue && environment.TWILIO_AUTH_TOKEN && environment.TWILIO_PUBLIC_BASE_URL && environment.TWILIO_WEBSOCKET_URL) {
    voice = {
      engine,
      authToken: environment.TWILIO_AUTH_TOKEN,
      publicBaseUrl: environment.TWILIO_PUBLIC_BASE_URL,
      websocketUrl: environment.TWILIO_WEBSOCKET_URL,
      onLanguageSelected: async ({ sessionId, language, sendText }) => {
        const session = await engine.getSession(sessionId);
        if (!session) return;
        await dialogue.beginSession({
          sessionId,
          language,
          context: { status: session.status, remainingMs: session.remainingMs },
          sendText
        });
      },
      onPrompt: async ({ sessionId, text, sendText }) => {
        const session = await engine.getSession(sessionId);
        if (!session?.language) return;
        await dialogue.respond({
          sessionId,
          language: session.language,
          context: { status: session.status, remainingMs: session.remainingMs },
          playerText: text,
          sendText
        });
      },
      onInterrupt: ({ sessionId }) => dialogue.interrupt(sessionId),
      onSessionEnded: ({ sessionId }) => dialogue.endSession(sessionId)
    };
  }

  let sms: TwilioSmsOptions | undefined;
  if (
    engine &&
    voice &&
    environment.TWILIO_ACCOUNT_SID &&
    environment.TWILIO_AUTH_TOKEN &&
    environment.TWILIO_PUBLIC_BASE_URL &&
    environment.TWILIO_SMS_PUZZLE_CLUE &&
    (environment.TWILIO_FROM_NUMBER || environment.TWILIO_MESSAGING_SERVICE_SID)
  ) {
    sms = {
      engine,
      accountSid: environment.TWILIO_ACCOUNT_SID,
      authToken: environment.TWILIO_AUTH_TOKEN,
      publicBaseUrl: environment.TWILIO_PUBLIC_BASE_URL,
      puzzleClue: environment.TWILIO_SMS_PUZZLE_CLUE,
      ...(environment.TWILIO_FROM_NUMBER ? { fromNumber: environment.TWILIO_FROM_NUMBER } : {}),
      ...(environment.TWILIO_MESSAGING_SERVICE_SID ? { messagingServiceSid: environment.TWILIO_MESSAGING_SERVICE_SID } : {})
    };
  }

  const telemetry = engine && environment.DASHBOARD_ACCESS_TOKEN
    ? { engine, accessToken: environment.DASHBOARD_ACCESS_TOKEN }
    : undefined;

  const app = await buildApp({
    logger: {
      level: environment.LOG_LEVEL,
      redact: {
        paths: [
          "req.headers.authorization",
          "req.headers.cookie",
          "req.body.From",
          "req.body.To",
          "req.body.Body",
          "req.body.token"
        ],
        censor: "[REDACTED]"
      }
    },
    ...(voice ? { voice } : {}),
    ...(sms ? { sms } : {}),
    ...(telemetry ? { telemetry } : {})
  });

  if (engine) app.addHook("onClose", async () => engine.dispose());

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

  try {
    const address = await app.listen({
      host: environment.HOST,
      port: environment.PORT
    });
    app.log.info({ address }, "Chronos Signal API listening");
  } catch (error) {
    app.log.fatal({ err: error }, "API startup failed");
    await app.close();
    process.exitCode = 1;
  }
}

void startServer();
