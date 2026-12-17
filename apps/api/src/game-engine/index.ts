import { randomUUID } from "node:crypto";
import { isDtmfCharacter, nextDtmfProgress, normalizeAnswer, normalizeNavigationAnswer } from "./normalization.js";
import {
  MISSION_DURATION_MS,
  type GameCommandResult,
  type GameEvent,
  type GameEventType,
  type GameRules,
  type GameSessionSnapshot,
  type Language,
  type RejectionReason,
  type SessionStatus,
  type TerminalReason
} from "./types.js";

interface MutableSession {
  id: string;
  status: SessionStatus;
  language: Language | null;
  createdAt: number;
  lastActivityAt: number;
  terminalAt: number | null;
  nextEventSequence: number;
  missionStartedAt: number | null;
  deadlineAt: number | null;
  terminalReason: TerminalReason | null;
  airlockInput: string;
  powerCoreSolved: boolean;
  navigationSolved: boolean;
  events: GameEvent[];
  timer: ReturnType<typeof setTimeout> | null;
  timerGeneration: number;
}

export interface GameEngineOptions {
  readonly rules: GameRules;
  readonly now?: () => number;
  readonly createId?: () => string;
  readonly onEvent?: (event: GameEvent) => void;
  readonly onEventError?: (error: unknown, event: GameEvent) => void;
  readonly maxSessions?: number;
  readonly terminalSessionTtlMs?: number;
  readonly idleSessionTtlMs?: number;
  readonly maxEventsPerSession?: number;
}

const ACTIVE_STATES: readonly SessionStatus[] = ["puzzle_1", "puzzle_2", "puzzle_3"];
const TERMINAL_STATES: readonly SessionStatus[] = ["won", "lost", "closed"];

function isTerminal(status: SessionStatus): boolean {
  return TERMINAL_STATES.includes(status);
}

export class GameEngine {
  private readonly sessions = new Map<string, MutableSession>();
  private readonly queues = new Map<string, Promise<void>>();
  private readonly now: () => number;
  private readonly createId: () => string;
  private readonly rules: GameRules;
  private readonly onEvent: ((event: GameEvent) => void) | undefined;
  private readonly onEventError: ((error: unknown, event: GameEvent) => void) | undefined;
  private readonly maxSessions: number;
  private readonly terminalSessionTtlMs: number;
  private readonly idleSessionTtlMs: number;
  private readonly maxEventsPerSession: number;
  private readonly eventListeners = new Set<(event: GameEvent) => void>();

  constructor(options: GameEngineOptions) {
    const { rules } = options;
    if (
      !rules.airlockSequence ||
      !/^[0-9*#]+$/.test(rules.airlockSequence) ||
      !rules.powerCoreAnswer.trim() ||
      !rules.navigationAnswer.trim() ||
      Object.values(rules.airlockSequenceByLanguage ?? {}).some((sequence) => !sequence || !/^[0-9*#]+$/.test(sequence))
    ) {
      throw new Error("Game rules must define a valid DTMF sequence and non-empty answers.");
    }

    this.rules = Object.freeze({
      ...rules,
      ...(rules.airlockSequenceByLanguage
        ? { airlockSequenceByLanguage: Object.freeze({ ...rules.airlockSequenceByLanguage }) }
        : {})
    });
    this.now = options.now ?? Date.now;
    this.createId = options.createId ?? randomUUID;
    this.onEvent = options.onEvent;
    this.onEventError = options.onEventError;
    this.maxSessions = options.maxSessions ?? 10_000;
    this.terminalSessionTtlMs = options.terminalSessionTtlMs ?? 60 * 60_000;
    this.idleSessionTtlMs = options.idleSessionTtlMs ?? 10 * 60_000;
    this.maxEventsPerSession = options.maxEventsPerSession ?? 500;
    if (!Number.isInteger(this.maxSessions) || this.maxSessions < 1 || this.maxSessions > 100_000) {
      throw new Error("Game session capacity must be between 1 and 100000.");
    }
    if (!Number.isInteger(this.terminalSessionTtlMs) || this.terminalSessionTtlMs < 60_000 || this.terminalSessionTtlMs > 7 * 24 * 60 * 60_000) {
      throw new Error("Terminal session retention must be between one minute and seven days.");
    }
    if (!Number.isInteger(this.idleSessionTtlMs) || this.idleSessionTtlMs < 60_000 || this.idleSessionTtlMs > 24 * 60 * 60_000) {
      throw new Error("Pre-mission session idle retention must be between one minute and 24 hours.");
    }
    if (!Number.isInteger(this.maxEventsPerSession) || this.maxEventsPerSession < 1 || this.maxEventsPerSession > 10_000) {
      throw new Error("Per-session event history must be between 1 and 10000 entries.");
    }
  }

  async createSession(): Promise<GameSessionSnapshot> {
    this.ensureCapacity();
    const id = this.createId();
    if (this.sessions.has(id)) throw new Error("Session ID collision.");

    const session: MutableSession = {
      id,
      status: "created",
      language: null,
      createdAt: this.now(),
      lastActivityAt: this.now(),
      terminalAt: null,
      nextEventSequence: 1,
      missionStartedAt: null,
      deadlineAt: null,
      terminalReason: null,
      airlockInput: "",
      powerCoreSolved: false,
      navigationSolved: false,
      events: [],
      timer: null,
      timerGeneration: 0
    };
    this.sessions.set(id, session);
    this.record(session, "session_created");
    return this.snapshot(session);
  }

  async selectLanguage(sessionId: string, language: Language): Promise<GameCommandResult> {
    return this.command(sessionId, (session) => {
      if (session.status !== "created") return this.reject(session, "invalid_state");
      session.language = language;
      session.status = "briefing";
      this.record(session, "language_selected", { language });
      this.record(session, "briefing_started");
      return this.accept(session);
    });
  }

  async startMission(sessionId: string): Promise<GameCommandResult> {
    return this.command(sessionId, (session) => {
      if (session.status !== "briefing") return this.reject(session, "invalid_state");
      const startedAt = this.now();
      session.status = "puzzle_1";
      session.missionStartedAt = startedAt;
      session.deadlineAt = startedAt + MISSION_DURATION_MS;
      this.record(session, "mission_started", { deadlineAt: session.deadlineAt });
      this.armDeadline(session);
      return this.accept(session);
    });
  }

  async submitDtmf(sessionId: string, key: string): Promise<GameCommandResult> {
    return this.command(sessionId, (session) => {
      if (session.status !== "puzzle_1") return this.rejectForState(session);
      if (!isDtmfCharacter(key)) return this.reject(session, "invalid_input");

      const expectedSequence = session.language
        ? this.rules.airlockSequenceByLanguage?.[session.language] ?? this.rules.airlockSequence
        : this.rules.airlockSequence;
      session.airlockInput = nextDtmfProgress(session.airlockInput, key, expectedSequence);
      this.record(session, "dtmf_received", { key });

      if (session.airlockInput === expectedSequence) {
        this.record(session, "puzzle_solved", { puzzle: 1 });
        session.airlockInput = "";
        session.status = "puzzle_2";
      }
      return this.accept(session);
    });
  }

  async submitSms(sessionId: string, body: string): Promise<GameCommandResult> {
    return this.command(sessionId, (session) => {
      if (session.status !== "puzzle_2") return this.rejectForState(session);
      if (typeof body !== "string" || !body.trim() || body.length > 1_000) {
        return this.reject(session, "invalid_input");
      }

      this.record(session, "sms_received", { length: body.length });
      if (normalizeAnswer(body) !== normalizeAnswer(this.rules.powerCoreAnswer)) {
        return this.reject(session, "incorrect_answer");
      }

      session.powerCoreSolved = true;
      session.status = "puzzle_3";
      this.record(session, "puzzle_solved", { puzzle: 2 });
      return this.accept(session);
    });
  }

  async submitNavigation(sessionId: string, decision: string): Promise<GameCommandResult> {
    return this.command(sessionId, (session) => {
      if (session.status !== "puzzle_3") return this.rejectForState(session);
      if (typeof decision !== "string" || !decision.trim() || decision.length > 120) {
        return this.reject(session, "invalid_input");
      }

      this.record(session, "navigation_received", { length: decision.length });
      if (normalizeNavigationAnswer(decision) !== normalizeNavigationAnswer(this.rules.navigationAnswer)) {
        return this.reject(session, "incorrect_answer");
      }

      session.navigationSolved = true;
      session.status = "won";
      session.terminalAt = this.now();
      this.clearDeadline(session);
      this.record(session, "puzzle_solved", { puzzle: 3 });
      this.record(session, "mission_won");
      return this.accept(session);
    });
  }

  async disconnect(sessionId: string): Promise<GameCommandResult> {
    return this.command(sessionId, (session) => {
      if (isTerminal(session.status)) return this.reject(session, "already_terminal");
      if (session.status === "created" || session.status === "briefing") {
        session.status = "closed";
        session.terminalAt = this.now();
        this.clearDeadline(session);
        this.record(session, "session_closed", { reason: "disconnected" });
      } else {
        this.lose(session, "disconnected");
      }
      return this.accept(session);
    });
  }

  async closeSession(sessionId: string): Promise<GameCommandResult> {
    return this.command(sessionId, (session) => {
      if (session.status === "closed") return this.reject(session, "already_terminal");
      if (!isTerminal(session.status)) this.lose(session, "abandoned");
      session.status = "closed";
      this.clearDeadline(session);
      this.record(session, "session_closed");
      return this.accept(session);
    });
  }

  async getSession(sessionId: string): Promise<GameSessionSnapshot | null> {
    return this.read(sessionId, (session) => this.snapshot(session));
  }

  subscribe(listener: (event: GameEvent) => void): () => void {
    this.eventListeners.add(listener);
    return () => { this.eventListeners.delete(listener); };
  }

  async listSessions(): Promise<readonly GameSessionSnapshot[]> {
    this.pruneSessions();
    const ids = [...this.sessions.keys()];
    const snapshots = await Promise.all(ids.map((id) => this.getSession(id)));
    return snapshots.filter((value): value is GameSessionSnapshot => value !== null);
  }

  dispose(): void {
    for (const session of this.sessions.values()) this.clearDeadline(session);
    this.sessions.clear();
    this.queues.clear();
    this.eventListeners.clear();
  }

  private async command(
    sessionId: string,
    operation: (session: MutableSession) => GameCommandResult
  ): Promise<GameCommandResult> {
    this.pruneSessions();
    const session = this.sessions.get(sessionId);
    if (!session) return { accepted: false, reason: "session_not_found", session: null };
    return this.enqueue(session, () => {
      this.expireIfDue(session);
      return operation(session);
    });
  }

  private async read<T>(
    sessionId: string,
    operation: (session: MutableSession) => T
  ): Promise<T | null> {
    this.pruneSessions();
    const session = this.sessions.get(sessionId);
    if (!session) return null;
    return this.enqueue(session, () => {
      this.expireIfDue(session);
      return operation(session);
    });
  }

  private async enqueue<T>(session: MutableSession, operation: () => T): Promise<T> {
    const previous = this.queues.get(session.id) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => { release = resolve; });
    this.queues.set(session.id, current);
    await previous;

    try {
      return operation();
    } finally {
      release();
      if (this.queues.get(session.id) === current) this.queues.delete(session.id);
    }
  }

  private removeSession(session: MutableSession): void {
    this.clearDeadline(session);
    this.sessions.delete(session.id);
    this.queues.delete(session.id);
  }

  private pruneSessions(): void {
    const now = this.now();
    for (const session of this.sessions.values()) {
      if (this.queues.has(session.id)) continue;
      const terminalExpired = session.terminalAt !== null &&
        now - session.terminalAt >= this.terminalSessionTtlMs;
      const preMissionIdle = session.deadlineAt === null &&
        !isTerminal(session.status) &&
        now - session.lastActivityAt >= this.idleSessionTtlMs;
      if (terminalExpired || preMissionIdle) this.removeSession(session);
    }
  }

  private ensureCapacity(): void {
    this.pruneSessions();
    while (this.sessions.size >= this.maxSessions) {
      const oldestTerminal = [...this.sessions.values()]
        .filter((session) => session.terminalAt !== null && !this.queues.has(session.id))
        .sort((a, b) => a.terminalAt! - b.terminalAt!)[0];
      if (!oldestTerminal) throw new Error("Maximum in-memory game session capacity reached.");
      this.removeSession(oldestTerminal);
    }
  }

  private expireIfDue(session: MutableSession): void {
    if (
      ACTIVE_STATES.includes(session.status) &&
      session.deadlineAt !== null &&
      this.now() >= session.deadlineAt
    ) {
      this.lose(session, "timeout");
    }
  }

  private armDeadline(session: MutableSession): void {
    this.clearDeadline(session);
    const generation = ++session.timerGeneration;
    const delay = Math.max(0, (session.deadlineAt ?? this.now()) - this.now());
    session.timer = setTimeout(() => {
      void this.enqueue(session, () => {
        if (session.timerGeneration !== generation) return;
        this.expireIfDue(session);
        // Wall-clock adjustments can make a timer callback arrive before the
        // absolute deadline. Re-arm rather than silently losing timeout delivery.
        if (ACTIVE_STATES.includes(session.status) && session.deadlineAt !== null) {
          this.armDeadline(session);
        }
      });
    }, delay);
    session.timer.unref?.();
  }

  private clearDeadline(session: MutableSession): void {
    session.timerGeneration += 1;
    if (session.timer) clearTimeout(session.timer);
    session.timer = null;
  }

  private lose(session: MutableSession, reason: TerminalReason): void {
    if (isTerminal(session.status)) return;
    session.status = "lost";
    session.terminalAt = this.now();
    session.terminalReason = reason;
    this.clearDeadline(session);
    this.record(session, "mission_lost", { reason });
  }

  private rejectForState(session: MutableSession): GameCommandResult {
    return this.reject(session, isTerminal(session.status) ? "already_terminal" : "invalid_state");
  }

  private reject(session: MutableSession, reason: RejectionReason): GameCommandResult {
    return { accepted: false, reason, session: this.snapshot(session) };
  }

  private accept(session: MutableSession): GameCommandResult {
    return { accepted: true, session: this.snapshot(session) };
  }

  private record(
    session: MutableSession,
    type: GameEventType,
    data: Readonly<Record<string, string | number | boolean>> = {}
  ): void {
    session.lastActivityAt = this.now();
    const event: GameEvent = Object.freeze({
      sequence: session.nextEventSequence++,
      sessionId: session.id,
      type,
      occurredAt: this.now(),
      data: Object.freeze({ ...data })
    });
    session.events.push(event);
    if (session.events.length > this.maxEventsPerSession) {
      session.events.splice(0, session.events.length - this.maxEventsPerSession);
    }
    const observers = [...this.eventListeners];
    if (this.onEvent) observers.unshift(this.onEvent);
    for (const observer of observers) {
      try {
        observer(event);
      } catch (error) {
        try { this.onEventError?.(error, event); } catch { /* Observability must not alter game state. */ }
      }
    }
  }

  private snapshot(session: MutableSession): GameSessionSnapshot {
    const remainingMs = session.deadlineAt === null
      ? null
      : Math.max(0, session.deadlineAt - this.now());
    return Object.freeze({
      id: session.id,
      status: session.status,
      language: session.language,
      createdAt: session.createdAt,
      missionStartedAt: session.missionStartedAt,
      deadlineAt: session.deadlineAt,
      remainingMs,
      terminalReason: session.terminalReason,
      progress: Object.freeze({
        airlockInput: session.airlockInput,
        powerCoreSolved: session.powerCoreSolved,
        navigationSolved: session.navigationSolved
      }),
      events: Object.freeze([...session.events])
    });
  }
}

export * from "./types.js";
