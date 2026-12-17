import type { GameEngine } from "../game-engine/index.js";
import type { GameEvent, GameSessionSnapshot } from "../game-engine/types.js";

export interface TelemetryEvent {
  readonly sequence: number;
  readonly sessionId: string | null;
  readonly type: string;
  readonly occurredAt: number;
  readonly details: Readonly<Record<string, string | number | boolean>>;
}

export interface DashboardSession {
  readonly id: string;
  readonly status: GameSessionSnapshot["status"];
  readonly language: GameSessionSnapshot["language"];
  readonly createdAt: number;
  readonly missionStartedAt: number | null;
  readonly deadlineAt: number | null;
  readonly remainingMs: number | null;
  readonly progress: GameSessionSnapshot["progress"];
}

export type DashboardServerMessage =
  | { readonly type: "snapshot"; readonly serverTime: number; readonly sessions: DashboardSession[]; readonly events: TelemetryEvent[] }
  | { readonly type: "event"; readonly serverTime: number; readonly event: TelemetryEvent }
  | { readonly type: "session_update"; readonly serverTime: number; readonly session: DashboardSession }
  | { readonly type: "heartbeat"; readonly serverTime: number; readonly sessions: Array<{ id: string; status: GameSessionSnapshot["status"]; remainingMs: number | null }> };

export interface TelemetryInput {
  readonly type: string;
  readonly sessionId?: string | null;
  readonly details?: Readonly<Record<string, string | number | boolean>>;
  readonly occurredAt?: number;
}

type Listener = (message: DashboardServerMessage) => void;

function toDashboardSession(snapshot: GameSessionSnapshot): DashboardSession {
  return {
    id: snapshot.id,
    status: snapshot.status,
    language: snapshot.language,
    createdAt: snapshot.createdAt,
    missionStartedAt: snapshot.missionStartedAt,
    deadlineAt: snapshot.deadlineAt,
    remainingMs: snapshot.remainingMs,
    progress: snapshot.progress
  };
}

function safeDetails(details: Readonly<Record<string, string | number | boolean>>): Readonly<Record<string, string | number | boolean>> {
  const safe: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(details)) {
    if (/phone|body(?!length)|token|secret|transcript|callSid|messageSid|number/i.test(key)) continue;
    if (typeof value === "string") {
      safe[key] = value
        .replace(/\+[1-9]\d{7,14}/g, "[redacted]")
        .replace(/\b(?:AC|CA|SM|MG)[0-9a-f]{32}\b/gi, "[redacted]")
        .replace(/\bBearer\s+\S+/gi, "Bearer [redacted]")
        .slice(0, 120);
    }
    else if (typeof value === "number" && Number.isFinite(value)) safe[key] = value;
    else if (typeof value === "boolean") safe[key] = value;
  }
  return Object.freeze(safe);
}

export class DashboardTelemetryHub {
  private readonly engine: GameEngine;
  private readonly maxEvents: number;
  private readonly events: TelemetryEvent[] = [];
  private readonly listeners = new Set<Listener>();
  private readonly unsubscribeEngine: () => void;
  private sequence = 0;
  private closed = false;

  constructor(engine: GameEngine, maxEvents = 500) {
    if (!Number.isInteger(maxEvents) || maxEvents < 20 || maxEvents > 5_000) {
      throw new Error("Telemetry event capacity must be between 20 and 5000.");
    }
    this.engine = engine;
    this.maxEvents = maxEvents;
    this.unsubscribeEngine = engine.subscribe((event) => this.onGameEvent(event));
  }

  publish(input: TelemetryInput): TelemetryEvent {
    if (this.closed) throw new Error("Telemetry hub is closed.");
    const event: TelemetryEvent = Object.freeze({
      sequence: ++this.sequence,
      sessionId: input.sessionId ?? null,
      type: input.type.slice(0, 80),
      occurredAt: input.occurredAt ?? Date.now(),
      details: safeDetails(input.details ?? {})
    });
    this.events.push(event);
    if (this.events.length > this.maxEvents) this.events.splice(0, this.events.length - this.maxEvents);
    this.broadcast({ type: "event", serverTime: Date.now(), event });
    return event;
  }

  isFor(engine: GameEngine): boolean {
    return this.engine === engine && !this.closed;
  }

  subscribe(listener: Listener): () => void {
    if (this.closed) throw new Error("Telemetry hub is closed.");
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  async snapshot(): Promise<DashboardServerMessage> {
    const sessions = await this.engine.listSessions();
    return {
      type: "snapshot",
      serverTime: Date.now(),
      sessions: sessions.map(toDashboardSession),
      events: [...this.events]
    };
  }

  async heartbeat(): Promise<DashboardServerMessage> {
    const sessions = await this.engine.listSessions();
    return {
      type: "heartbeat",
      serverTime: Date.now(),
      sessions: sessions.map((session) => ({
        id: session.id,
        status: session.status,
        remainingMs: session.remainingMs
      }))
    };
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.unsubscribeEngine();
    this.listeners.clear();
    this.events.length = 0;
  }

  private onGameEvent(event: GameEvent): void {
    this.publish({
      type: event.type,
      sessionId: event.sessionId,
      occurredAt: event.occurredAt,
      details: event.data
    });
    void this.engine.getSession(event.sessionId).then((snapshot) => {
      if (snapshot && !this.closed) {
        this.broadcast({ type: "session_update", serverTime: Date.now(), session: toDashboardSession(snapshot) });
      }
    }).catch(() => {
      // A telemetry read must never affect the game command that emitted the event.
    });
  }

  private broadcast(message: DashboardServerMessage): void {
    for (const listener of this.listeners) {
      try { listener(message); } catch { /* A dashboard client cannot affect other subscribers. */ }
    }
  }
}
