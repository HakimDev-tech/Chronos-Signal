import { randomUUID } from "node:crypto";
import { PostgresGameStore, type PersistedSession } from "../persistence/postgres.js";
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

interface MutableSession extends PersistedSession {}

export interface GameEngineOptions {
  readonly rules: GameRules;
  readonly now?: () => number;
  readonly createId?: () => string;
  readonly onEvent?: (event: GameEvent) => void;
  readonly onEventError?: (error: unknown, event: GameEvent) => void;
  readonly store?: PostgresGameStore;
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
  private readonly eventListeners = new Set<(event: GameEvent) => void>();
  private readonly store: PostgresGameStore | undefined;
  private eventCursor = 0;
  private readonly seenEventKeys = new Set<string>();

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
    this.store = options.store;
  }

  async createSession(): Promise<GameSessionSnapshot> {
    const id = this.createId();
    if (this.sessions.has(id)) throw new Error("Session ID collision.");

    const session: MutableSession = {
      id,
      status: "created",
      language: null,
      createdAt: this.now(),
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
    if (this.store) {
      this.record(session, "session_created");
      await this.store.create(session);
      this.publishCommittedEvents(session.events);
    } else {
      this.sessions.set(id, session);
      this.record(session, "session_created");
    }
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

  async submitSms(sessionId: string, body: string, messageSid?: string): Promise<GameCommandResult> {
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
    }, messageSid);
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
    const ids = this.store ? await this.store.listIds() : [...this.sessions.keys()];
    const snapshots = await Promise.all(ids.map((id) => this.getSession(id)));
    return snapshots.filter((value): value is GameSessionSnapshot => value !== null);
  }

  async reconcileDeadlines(): Promise<void> {
    if (!this.store) return;
    const dueIds = await this.store.listDueIds(this.now());
    await Promise.all(dueIds.map((id) => this.getSession(id)));
  }

  async initializeEventCursor(): Promise<void> {
    if (this.store) this.eventCursor = await this.store.latestEventId();
  }

  async pollPersistedEvents(): Promise<void> {
    if (!this.store) return;
    const events = await this.store.listEventsAfter(this.eventCursor);
    for (const entry of events) {
      this.eventCursor = Math.max(this.eventCursor, entry.id);
      this.publishCommittedEvents([entry.event]);
    }
  }

  dispose(): void {
    for (const session of this.sessions.values()) this.clearDeadline(session);
    this.sessions.clear();
    this.eventListeners.clear();
  }

  private async command(
    sessionId: string,
    operation: (session: MutableSession) => GameCommandResult,
    messageSid?: string
  ): Promise<GameCommandResult> {
    if (this.store) {
      const result = await this.store.withSession(sessionId, (session) => {
        this.expireIfDue(session);
        return operation(session);
      }, messageSid);
      if (!result.found) return { accepted: false, reason: "session_not_found", session: null };
      if (result.duplicate) return { accepted: false, reason: "duplicate_message", session: null };
      if (result.value?.session) this.publishCommittedEvents(result.value.session.events);
      return result.value!;
    }
    const session = this.sessions.get(sessionId);
    if (!session) return { accepted: false, reason: "session_not_found", session: null };
    return this.enqueue(session, () => {
      this.expireIfDue(session);
      return operation(session);
    });
  }

  private async read<T>(sessionId: string, operation: (session: MutableSession) => T): Promise<T | null> {
    if (this.store) {
      const result = await this.store.withSession(sessionId, (session) => {
        this.expireIfDue(session);
        return operation(session);
      });
      const value = result.found ? result.value : null;
      if (value && typeof value === "object" && "events" in value) {
        this.publishCommittedEvents((value as { events: readonly GameEvent[] }).events);
      }
      return value;
    }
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
    if (this.store) return;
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
    const event: GameEvent = Object.freeze({
      sequence: session.events.length + 1,
      sessionId: session.id,
      type,
      occurredAt: this.now(),
      data: Object.freeze({ ...data })
    });
    session.events.push(event);
    if (!this.store) this.publishCommittedEvents([event]);
  }

  /**
   * Publish only after the backing transaction has committed. In PostgreSQL
   * mode, record() runs inside the row-lock transaction; notifying there could
   * expose an event that is later rolled back.
   */
  private publishCommittedEvents(events: readonly GameEvent[]): void {
    for (const event of events) {
      const key = `${event.sessionId}:${event.sequence}`;
      if (this.seenEventKeys.has(key)) continue;
      this.seenEventKeys.add(key);
      this.notify(event);
    }
    if (this.seenEventKeys.size > 50_000) {
      const keys = this.seenEventKeys.values();
      for (let index = 0; index < 10_000; index += 1) {
        const next = keys.next();
        if (next.done) break;
        this.seenEventKeys.delete(next.value);
      }
    }
  }

  private notify(event: GameEvent): void {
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
