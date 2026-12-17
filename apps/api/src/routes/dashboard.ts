import { randomBytes, timingSafeEqual } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { GameEngine } from "../game-engine/index.js";
import { DashboardTelemetryHub, type DashboardServerMessage } from "../telemetry/hub.js";

export class DashboardTicketStore {
  private readonly tickets = new Map<string, number>();
  private readonly ttlMs: number;
  private readonly now: () => number;
  private readonly capacity: number;

  constructor(options: { ttlMs?: number; now?: () => number; capacity?: number } = {}) {
    this.ttlMs = options.ttlMs ?? 30_000;
    this.now = options.now ?? Date.now;
    this.capacity = options.capacity ?? 2_000;
    if (!Number.isInteger(this.ttlMs) || this.ttlMs < 5_000 || this.ttlMs > 60_000) {
      throw new Error("Dashboard ticket TTL must be between 5 and 60 seconds.");
    }
    if (!Number.isInteger(this.capacity) || this.capacity < 100 || this.capacity > 10_000) {
      throw new Error("Dashboard ticket capacity must be between 100 and 10000.");
    }
  }

  issue(): string {
    this.prune();
    const ticket = randomBytes(32).toString("base64url");
    this.tickets.set(ticket, this.now() + this.ttlMs);
    while (this.tickets.size > this.capacity) {
      const oldest = this.tickets.keys().next().value;
      if (oldest === undefined) break;
      this.tickets.delete(oldest);
    }
    return ticket;
  }

  consume(ticket: string): boolean {
    this.prune();
    const expiresAt = this.tickets.get(ticket);
    if (expiresAt === undefined || expiresAt <= this.now()) return false;
    this.tickets.delete(ticket);
    return true;
  }

  private prune(): void {
    const now = this.now();
    for (const [ticket, expiresAt] of this.tickets) {
      if (expiresAt <= now) this.tickets.delete(ticket);
    }
  }
}

function constantTimeEqual(expected: string, actual: string): boolean {
  const left = Buffer.from(expected);
  const right = Buffer.from(actual);
  return left.length === right.length && timingSafeEqual(left, right);
}

function dashboardSessionFromHeader(header: unknown): string | null {
  if (typeof header !== "string") return null;
  const match = /^Bearer\s+(.+)$/i.exec(header);
  return match?.[1] ?? null;
}

export interface DashboardRoutesOptions {
  readonly engine: GameEngine;
  readonly accessToken: string;
  readonly telemetry: DashboardTelemetryHub;
}

export async function registerDashboardRoutes(app: FastifyInstance, options: DashboardRoutesOptions): Promise<void> {
  if (!options.telemetry.isFor(options.engine)) {
    throw new Error("Dashboard telemetry hub must use the configured GameEngine instance.");
  }
  if (options.accessToken.trim().length < 32) {
    throw new Error("Dashboard access token must contain at least 32 characters.");
  }

  const accessToken = options.accessToken.trim();
  const tickets = new DashboardTicketStore();
  const attempts = new Map<string, { windowStartedAt: number; count: number }>();

  app.post("/dashboard/session", async (request, reply) => {
    const now = Date.now();
    for (const [key, value] of attempts) {
      if (now - value.windowStartedAt >= 60_000) attempts.delete(key);
    }
    while (attempts.size > 10_000) {
      const oldest = attempts.keys().next().value;
      if (oldest === undefined) break;
      attempts.delete(oldest);
    }
    const ip = request.ip;
    const rate = attempts.get(ip);
    if (!rate || now - rate.windowStartedAt >= 60_000) {
      attempts.set(ip, { windowStartedAt: now, count: 1 });
    } else if (rate.count >= 10) {
      return reply.code(429).send({ error: { code: "RATE_LIMITED", message: "Too many dashboard authentication attempts" } });
    } else {
      rate.count += 1;
    }

    const token = dashboardSessionFromHeader(request.headers.authorization);
    if (!token || !constantTimeEqual(accessToken, token)) {
      return reply.code(401).send({ error: { code: "UNAUTHORIZED", message: "Dashboard authentication required" } });
    }
    const ticket = tickets.issue();
    return reply
      .header("cache-control", "no-store, max-age=0")
      .header("pragma", "no-cache")
      .code(200)
      .send({ ticket, expiresInSeconds: 30 });
  });

  app.get("/dashboard/stream", { websocket: true }, (socket, request) => {
    const protocolHeader = request.headers["sec-websocket-protocol"];
    const protocols = typeof protocolHeader === "string"
      ? protocolHeader.split(",").map((protocol) => protocol.trim())
      : [];
    const hasVersion = protocols.includes("chronos.signal.v1");
    const ticketProtocol = protocols.find((protocol) => protocol.startsWith("chronos.ticket."));
    const ticket = ticketProtocol?.slice("chronos.ticket.".length) ?? "";
    if (!hasVersion || !ticket || !tickets.consume(ticket)) {
      socket.close(1008, "Dashboard authentication required");
      return;
    }

    let closed = false;
    const send = (message: DashboardServerMessage): void => {
      if (!closed && socket.readyState === 1) socket.send(JSON.stringify(message));
    };
    let unsubscribe: (() => void) | undefined;
    let heartbeat: ReturnType<typeof setInterval> | undefined;

    void options.telemetry.snapshot().then((snapshot) => {
      send(snapshot);
      if (closed) return;
      unsubscribe = options.telemetry.subscribe(send);
      let running = false;
      heartbeat = setInterval(async () => {
        if (running || closed) return;
        running = true;
        try { send(await options.telemetry.heartbeat()); }
        catch { /* A heartbeat failure is recovered by the next interval. */ }
        finally { running = false; }
      }, 1_000);
      heartbeat.unref?.();
    }).catch(() => socket.close(1011, "Dashboard snapshot unavailable"));

    const cleanup = (): void => {
      if (closed) return;
      closed = true;
      unsubscribe?.();
      if (heartbeat) clearInterval(heartbeat);
    };
    socket.on("close", cleanup);
    socket.on("error", cleanup);
    socket.on("message", () => socket.close(1008, "Dashboard stream is read-only"));
  });
}
