import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import type { DashboardEventCategory, DashboardSession, DashboardTelemetryEvent, DashboardTelemetrySnapshot } from "@chronos/contracts";
import type { GameEngine } from "../game-engine/index.js";
import type { GameEvent } from "../game-engine/types.js";

interface TelemetrySocket {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  on(event: "close", listener: () => void): unknown;
}

interface Ticket { readonly expiresAt: number; }

const TICKET_TTL_MS = 30_000;
const MAX_TICKETS = 1_000;
const MAX_EVENTS = 250;
const EVENT_WINDOW_MS = 15 * 60_000;
const ACTIVE = new Set(["puzzle_1", "puzzle_2", "puzzle_3"]);

function average(values: readonly number[]): number | null {
  return values.length ? Math.round(values.reduce((sum, value) => sum + value, 0) / values.length) : null;
}

function percentile95(values: readonly number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)] ?? null;
}

function gameEventMessage(event: GameEvent): { category: DashboardEventCategory; message: string } {
  switch (event.type) {
    case "session_created": return { category: "system", message: "New mission session created" };
    case "language_selected": return { category: "voice", message: `Mission language selected: ${event.data.language === "fr" ? "French" : "English"}` };
    case "briefing_started": return { category: "voice", message: "Mission briefing started" };
    case "mission_started": return { category: "game", message: "165-second mission timer started" };
    case "dtmf_received": return { category: "game", message: "Keypad input received" };
    case "puzzle_solved": return { category: "game", message: `Puzzle ${String(event.data.puzzle)} solved` };
    case "sms_received": return { category: "sms", message: `Inbound SMS received (${String(event.data.length)} characters)` };
    case "navigation_received": return { category: "voice", message: "Navigation decision received" };
    case "mission_won": return { category: "game", message: "Mission completed successfully" };
    case "mission_lost": return { category: "game", message: `Mission failed: ${String(event.data.reason)}` };
    case "session_closed": return { category: "system", message: "Mission session closed" };
  }
}

export class DashboardTelemetryHub {
  private readonly engine: GameEngine;
  private readonly accessTokenHash: Buffer;
  private readonly now: () => number;
  private readonly tickets = new Map<string, Ticket>();
  private readonly sockets = new Set<TelemetrySocket>();
  private readonly events: DashboardTelemetryEvent[] = [];
  private readonly unsubscribe: () => void;
  private readonly heartbeat: ReturnType<typeof setInterval>;

  constructor(options: { engine: GameEngine; accessToken: string; now?: () => number }) {
    if (options.accessToken.trim().length < 32) {
      throw new Error("Dashboard access token must contain at least 32 non-whitespace characters.");
    }
    this.engine = options.engine;
    this.accessTokenHash = createHash("sha256").update(options.accessToken).digest();
    this.now = options.now ?? Date.now;
    this.unsubscribe = this.engine.subscribe((event) => this.onGameEvent(event));
    this.heartbeat = setInterval(() => { void this.broadcastSnapshot(); }, 5_000);
    this.heartbeat.unref?.();
  }

  issueTicket(presentedToken: unknown): { ticket: string; expiresAt: number } | null {
    if (typeof presentedToken !== "string" || presentedToken.length > 512) return null;
    const presentedHash = createHash("sha256").update(presentedToken).digest();
    if (!timingSafeEqual(this.accessTokenHash, presentedHash)) return null;

    this.pruneTickets();
    if (this.tickets.size >= MAX_TICKETS) return null;
    const ticket = randomUUID() + randomUUID().replaceAll("-", "");
    const expiresAt = this.now() + TICKET_TTL_MS;
    this.tickets.set(ticket, { expiresAt });
    return { ticket, expiresAt };
  }

  attach(socket: TelemetrySocket, ticket: unknown): boolean {
    if (typeof ticket !== "string" || !ticket || ticket.length > 128) {
      socket.close(1008, "Dashboard ticket required");
      return false;
    }
    const issued = this.tickets.get(ticket);
    this.tickets.delete(ticket);
    if (!issued || issued.expiresAt <= this.now()) {
      socket.close(1008, "Invalid or expired dashboard ticket");
      return false;
    }

    this.sockets.add(socket);
    socket.on("close", () => this.sockets.delete(socket));
    void this.sendSnapshot(socket);
    return true;
  }

  recordSystemEvent(input: {
    readonly category: Exclude<DashboardEventCategory, "game">;
    readonly type: string;
    readonly message: string;
    readonly sessionId?: string;
    readonly durationMs?: number;
  }): void {
    this.pushEvent({
      id: randomUUID(),
      sessionId: input.sessionId ?? null,
      occurredAt: this.now(),
      category: input.category,
      type: input.type,
      message: input.message,
      ...(input.durationMs === undefined ? {} : { durationMs: Math.max(0, Math.round(input.durationMs)) })
    });
  }

  async snapshot(): Promise<DashboardTelemetrySnapshot> {
    const serverNow = this.now();
    const gameSessions = await this.engine.listSessions();
    const sessions: DashboardSession[] = [...gameSessions]
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, 50)
      .map((session) => ({
        id: session.id,
        status: session.status,
        language: session.language,
        createdAt: session.createdAt,
        missionStartedAt: session.missionStartedAt,
        deadlineAt: session.deadlineAt,
        remainingMs: session.remainingMs,
        terminalReason: session.terminalReason,
        progress: {
          airlockInputLength: session.progress.airlockInput.length,
          airlockSolved: session.events.some((event) => event.type === "puzzle_solved" && event.data.puzzle === 1),
          powerCoreSolved: session.progress.powerCoreSolved,
          navigationSolved: session.progress.navigationSolved
        }
      }));

    const aiLatencies = this.events
      .filter((event) => event.category === "ai" && event.durationMs !== undefined && event.occurredAt >= serverNow - EVENT_WINDOW_MS)
      .map((event) => event.durationMs!);
    const voiceLatencies = this.events
      .filter((event) => event.category === "voice" && event.durationMs !== undefined && event.occurredAt >= serverNow - EVENT_WINDOW_MS)
      .map((event) => event.durationMs!);
    const recentEvents = this.events.filter((event) => event.occurredAt >= serverNow - EVENT_WINDOW_MS);

    return {
      type: "snapshot",
      generatedAt: serverNow,
      serverNow,
      connection: "connected",
      sessions,
      totals: {
        active: gameSessions.filter((session) => ACTIVE.has(session.status)).length,
        won: gameSessions.filter((session) => session.status === "won").length,
        lost: gameSessions.filter((session) => session.status === "lost").length,
        total: gameSessions.length
      },
      latency: {
        aiSamples: aiLatencies.length,
        aiAverageMs: average(aiLatencies),
        aiP95Ms: percentile95(aiLatencies),
        voiceSamples: voiceLatencies.length,
        voiceAverageMs: average(voiceLatencies)
      },
      errorsLast15m: recentEvents.filter((event) => event.type === "ai_response_failed" || event.type === "sms_failed" || event.type.endsWith("_error")).length,
      events: [...recentEvents].reverse().slice(0, 100)
    };
  }

  dispose(): void {
    clearInterval(this.heartbeat);
    this.unsubscribe();
    for (const socket of this.sockets) socket.close(1001, "Dashboard telemetry stopped");
    this.sockets.clear();
    this.tickets.clear();
  }

  private onGameEvent(event: GameEvent): void {
    const mapped = gameEventMessage(event);
    this.pushEvent({
      id: `${event.sessionId}:${event.sequence}`,
      sessionId: event.sessionId,
      occurredAt: event.occurredAt,
      category: mapped.category,
      type: event.type,
      message: mapped.message
    });
  }

  private pushEvent(event: DashboardTelemetryEvent): void {
    this.events.push(Object.freeze(event));
    if (this.events.length > MAX_EVENTS) this.events.splice(0, this.events.length - MAX_EVENTS);
    void this.broadcastSnapshot();
  }

  private pruneTickets(): void {
    const now = this.now();
    for (const [ticket, value] of this.tickets) {
      if (value.expiresAt <= now) this.tickets.delete(ticket);
    }
  }

  private async sendSnapshot(socket: TelemetrySocket): Promise<void> {
    if (socket.readyState !== 1) return;
    try {
      socket.send(JSON.stringify(await this.snapshot()));
    } catch {
      socket.close(1011, "Unable to build telemetry snapshot");
    }
  }

  private async broadcastSnapshot(): Promise<void> {
    if (!this.sockets.size) return;
    let payload: string;
    try {
      payload = JSON.stringify(await this.snapshot());
    } catch {
      return;
    }
    for (const socket of this.sockets) {
      if (socket.readyState !== 1) {
        this.sockets.delete(socket);
        continue;
      }
      try { socket.send(payload); } catch { this.sockets.delete(socket); }
    }
  }
}
