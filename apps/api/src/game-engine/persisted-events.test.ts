import { describe, expect, it } from "vitest";
import { GameEngine } from "./index.js";
import type { GameRules } from "./types.js";
import type { PostgresGameStore, PersistedSession } from "../persistence/postgres.js";

const rules: GameRules = {
  airlockSequence: "1973",
  powerCoreAnswer: "NOVA-7",
  navigationAnswer: "VECTOR B"
};

describe("GameEngine persisted event publication", () => {
  it("does not publish session events when the database insert fails", async () => {
    const store = {
      create: async () => { throw new Error("insert failed"); }
    } as unknown as PostgresGameStore;
    const engine = new GameEngine({ rules, store });
    const received: string[] = [];
    engine.subscribe((event) => received.push(event.type));

    await expect(engine.createSession()).rejects.toThrow("insert failed");
    expect(received).toEqual([]);
    engine.dispose();
  });

  it("does not publish state-change events when the database transaction fails", async () => {
    let persisted!: PersistedSession;
    const store = {
      create: async (session: PersistedSession) => { persisted = session; },
      withSession: async <T>(
        _sessionId: string,
        operation: (session: PersistedSession) => T
      ) => {
        operation(persisted);
        throw new Error("commit failed");
      }
    } as unknown as PostgresGameStore;
    const engine = new GameEngine({ rules, store });
    const created = await engine.createSession();
    const received: string[] = [];
    engine.subscribe((event) => received.push(event.type));

    await expect(engine.selectLanguage(created.id, "en")).rejects.toThrow("commit failed");
    expect(received).toEqual([]);
    engine.dispose();
  });

  it("does not replay historical events when reading a restored session", async () => {
    const historicalEvent = {
      sequence: 1,
      sessionId: "restored-session",
      type: "session_created" as const,
      occurredAt: 1_000,
      data: {}
    };
    const persisted: PersistedSession = {
      id: "restored-session", status: "created", language: null, createdAt: 1_000,
      missionStartedAt: null, deadlineAt: null, terminalReason: null, airlockInput: "",
      powerCoreSolved: false, navigationSolved: false, events: [historicalEvent],
      timer: null, timerGeneration: 0
    };
    const store = {
      withSession: async <T>(
        _sessionId: string,
        operation: (session: PersistedSession) => T
      ) => ({ found: true, duplicate: false, value: operation(persisted), events: [] })
    } as unknown as PostgresGameStore;
    const engine = new GameEngine({ rules, store });
    const received: string[] = [];
    engine.subscribe((event) => received.push(event.type));

    await engine.getSession(persisted.id);

    expect(received).toEqual([]);
    engine.dispose();
  });

  it("publishes state-change events only after the database transaction resolves", async () => {
    let persisted!: PersistedSession;
    let finishCommit!: () => void;
    const commitGate = new Promise<void>((resolve) => { finishCommit = resolve; });
    const store = {
      create: async (session: PersistedSession) => { persisted = session; },
      withSession: async <T>(
        _sessionId: string,
        operation: (session: PersistedSession) => T
      ) => {
        const previousEventCount = persisted.events.length;
        const value = operation(persisted);
        const events = persisted.events.slice(previousEventCount);
        await commitGate;
        return { found: true, duplicate: false, value, events };
      }
    } as unknown as PostgresGameStore;
    const engine = new GameEngine({ rules, store });
    const created = await engine.createSession();
    const received: string[] = [];
    engine.subscribe((event) => received.push(event.type));

    const pending = engine.selectLanguage(created.id, "en");
    expect(received).toEqual([]);
    finishCommit();
    await pending;

    expect(received).toEqual(["language_selected", "briefing_started"]);
    engine.dispose();
  });
});
