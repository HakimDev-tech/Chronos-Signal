import { buildApp } from "./app.js";
import { loadEnvironment } from "./config/env.js";

async function startServer(): Promise<void> {
  const environment = loadEnvironment();
  const app = await buildApp({
    logger: {
      level: environment.LOG_LEVEL,
      redact: {
        paths: [
          "req.headers.authorization",
          "req.headers.cookie",
          "req.body.From",
          "req.body.To",
          "req.body.Body"
        ],
        censor: "[REDACTED]"
      }
    }
  });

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
