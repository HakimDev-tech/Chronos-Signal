import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";

export async function registerHealthRoutes(app: FastifyInstance, database?: Pool): Promise<void> {
  app.get("/health", {
    schema: {
      response: {
        200: {
          type: "object",
          additionalProperties: false,
          required: ["status", "service"],
          properties: {
            status: { type: "string", enum: ["ok"] },
            service: { type: "string" }
          }
        }
      }
    }
  }, async () => ({
    status: "ok" as const,
    service: "chronos-api"
  }));

  app.get("/ready", async (_request, reply) => {
    if (database) {
      try {
        await database.query("SELECT 1");
      } catch {
        return reply.code(503).send({ status: "not_ready", service: "chronos-api", dependency: "postgres" });
      }
    }
    return { status: "ready" as const, service: "chronos-api" };
  });
}
