import type { FastifyInstance } from "fastify";
import type { DashboardTelemetryHub } from "../telemetry/hub.js";

export async function registerDashboardTelemetryRoutes(
  app: FastifyInstance,
  hub: DashboardTelemetryHub
): Promise<void> {
  app.post("/dashboard/session", async (request, reply) => {
    const body = request.body && typeof request.body === "object"
      ? request.body as { token?: unknown }
      : {};
    const issued = hub.issueTicket(body.token);
    if (!issued) {
      return reply.code(401).send({
        error: { code: "DASHBOARD_UNAUTHORIZED", message: "Invalid dashboard access token." }
      });
    }
    return reply.header("cache-control", "no-store").code(200).send(issued);
  });

  app.get("/dashboard/stream", {
    websocket: true,
    logLevel: "silent"
  }, (socket, request) => {
    const query = request.query as { ticket?: unknown };
    hub.attach(socket, query.ticket);
  });
}
