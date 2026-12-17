import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GameEngine } from "./index.js";
import { MISSION_DURATION_MS, type GameEvent, type GameRules } from "./types.js";

const rules: GameRules = {
  airlockSequence: "1973",
  powerCoreAnswer: "NOVA-7",
  navigationAnswer: "VECTOR B"
};

describe("GameEngine", () => {
  let engine: GameEngine;
  let events: GameEvent[];
  let nextId: number;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-17T12:00:00.000Z"));
    events = [];
    nextId = 0;
    engine = new GameEngine({
      rules,
      onEvent: (event) => events.push(event),
      createId: () => `session-${++nextId}`
    });
  });

  afterEach(() => {
    engine.dispose();
    vi.useRealTimers();
  });

  async function activeSession(): Promise<string> {
    const created = await engine.createSession();
    const selected = await engine.selectLanguage(created.id, "en");
    expect(selected.accepted).toBe(true);
    const started = await engine.startMission(created.id);
    expect(started.accepted).toBe(true);
    return created.id;
  }

  it("requires language selection before mission start", async () => {
    const session = await engine.createSession();
    expect(session.status).toBe("created");
    expect((await engine.startMission(session.id)).reason).toBe("invalid_state");

    const selected = await engine.selectLanguage(session.id, "fr");
    expect(selected.accepted).toBe(true);
    expect(selected.session?.status).toBe("briefing");
    expect(selected.session?.language).toBe("fr");
  });

  it("starts the 165-second deadline only when gameplay begins", async () => {
    const session = await engine.createSession();
    await engine.selectLanguage(session.id, "en");
    await vi.advanceTimersByTimeAsync(30_000);
    const started = await engine.startMission(session.id);

    expect(started.session?.remainingMs).toBe(MISSION_DURATION_MS);
    expect(started.session?.deadlineAt).toBe(Date.now() + MISSION_DURATION_MS);
  });

  it("solves the DTMF puzzle only for the configured sequence", async () => {
    const id = await activeSession();
    for (const key of "197") {
      const result = await engine.submitDtmf(id, key);
      expect(result.accepted).toBe(true);
      expect(result.session?.status).toBe("puzzle_1");
    }
    const solved = await engine.submitDtmf(id, "3");
    expect(solved.session?.status).toBe("puzzle_2");
    expect(solved.session?.events.some((event) =>
      event.type === "puzzle_solved" && event.data.puzzle === 1
    )).toBe(true);
  });

  it("recovers overlapping DTMF prefixes after an incorrect key", async () => {
    const id = await activeSession();
    for (const key of "1197") await engine.submitDtmf(id, key);
    const solved = await engine.submitDtmf(id, "3");
    expect(solved.session?.status).toBe("puzzle_2");
  });

  it("rejects malformed DTMF input without changing puzzle progress", async () => {
    const id = await activeSession();
    const result = await engine.submitDtmf(id, "A");
    expect(result.reason).toBe("invalid_input");
    expect(result.session?.progress.airlockInput).toBe("");
  });

  it("does not accept DTMF input outside puzzle 1", async () => {
    const id = await activeSession();
    for (const key of rules.airlockSequence) await engine.submitDtmf(id, key);
    expect((await engine.submitDtmf(id, "1")).reason).toBe("invalid_state");
  });

  it("normalizes SMS answers but does not accept incorrect answers", async () => {
    const id = await activeSession();
    for (const key of rules.airlockSequence) await engine.submitDtmf(id, key);

    const incorrect = await engine.submitSms(id, "nova-8");
    expect(incorrect.reason).toBe("incorrect_answer");
    expect(incorrect.session?.status).toBe("puzzle_2");

    const correct = await engine.submitSms(id, "  nova-7  ");
    expect(correct.accepted).toBe(true);
    expect(correct.session?.status).toBe("puzzle_3");
  });

  it("rejects empty and oversized SMS bodies", async () => {
    const id = await activeSession();
    for (const key of rules.airlockSequence) await engine.submitDtmf(id, key);

    expect((await engine.submitSms(id, "   ")).reason).toBe("invalid_input");
    expect((await engine.submitSms(id, "x".repeat(1_001))).reason).toBe("invalid_input");
  });

  it("requires the configured navigation decision to win", async () => {
    const id = await activeSession();
    for (const key of rules.airlockSequence) await engine.submitDtmf(id, key);
    await engine.submitSms(id, rules.powerCoreAnswer);

    expect((await engine.submitNavigation(id, "VECTOR A")).reason).toBe("incorrect_answer");
    const won = await engine.submitNavigation(id, " vector b ");
    expect(won.session?.status).toBe("won");
    expect(won.session?.remainingMs).toBeGreaterThan(0);
  });

  it("rejects gameplay input after the mission is won", async () => {
    const id = await activeSession();
    for (const key of rules.airlockSequence) await engine.submitDtmf(id, key);
    await engine.submitSms(id, rules.powerCoreAnswer);
    await engine.submitNavigation(id, rules.navigationAnswer);

    expect((await engine.submitNavigation(id, rules.navigationAnswer)).reason).toBe("already_terminal");
  });

  it("loses the mission at the deadline without requiring player input", async () => {
    const id = await activeSession();
    await vi.advanceTimersByTimeAsync(MISSION_DURATION_MS);

    const session = await engine.getSession(id);
    expect(session?.status).toBe("lost");
    expect(session?.terminalReason).toBe("timeout");
    expect(session?.remainingMs).toBe(0);
  });

  it("rejects an input arriving exactly at the deadline", async () => {
    const id = await activeSession();
    await vi.advanceTimersByTimeAsync(MISSION_DURATION_MS);
    const result = await engine.submitDtmf(id, "1");

    expect(result.reason).toBe("already_terminal");
    expect(result.session?.terminalReason).toBe("timeout");
  });

  it("re-arms timeout delivery if the wall clock moves backwards", async () => {
    const id = await activeSession();
    vi.setSystemTime(new Date(Date.now() - 10_000));

    await vi.advanceTimersByTimeAsync(MISSION_DURATION_MS);
    expect((await engine.getSession(id))?.status).toBe("puzzle_1");

    await vi.advanceTimersByTimeAsync(10_000);
    const session = await engine.getSession(id);
    expect(session?.status).toBe("lost");
    expect(session?.terminalReason).toBe("timeout");
  });

  it("ends an active mission on disconnect", async () => {
    const id = await activeSession();
    const result = await engine.disconnect(id);

    expect(result.session?.status).toBe("lost");
    expect(result.session?.terminalReason).toBe("disconnected");
  });

  it("closes a pre-game session on disconnect without starting the timer", async () => {
    const session = await engine.createSession();
    const result = await engine.disconnect(session.id);

    expect(result.session?.status).toBe("closed");
    expect(result.session?.missionStartedAt).toBeNull();
  });

  it("serializes concurrent inputs for one session", async () => {
    const id = await activeSession();
    const results = await Promise.all(
      [...rules.airlockSequence].map((key) => engine.submitDtmf(id, key))
    );

    expect(results.at(-1)?.session?.status).toBe("puzzle_2");
    const sequenceNumbers = results.at(-1)?.session?.events.map((event) => event.sequence);
    expect(sequenceNumbers).toEqual([...sequenceNumbers!].sort((a, b) => a - b));
  });

  it("keeps concurrent sessions isolated while processing interleaved input", async () => {
    const first = await activeSession();
    const second = await activeSession();

    await Promise.all([
      ...[...rules.airlockSequence].map((key) => engine.submitDtmf(first, key)),
      ...[...rules.airlockSequence].map((key) => engine.submitDtmf(second, key))
    ]);

    expect((await engine.getSession(first))?.status).toBe("puzzle_2");
    expect((await engine.getSession(second))?.status).toBe("puzzle_2");
    expect((await engine.getSession(first))?.events.map((event) => event.sequence))
      .toEqual([...(await engine.getSession(first))!.events.map((event) => event.sequence)].sort((a, b) => a - b));
    expect((await engine.getSession(second))?.events.map((event) => event.sequence))
      .toEqual([...(await engine.getSession(second))!.events.map((event) => event.sequence)].sort((a, b) => a - b));
  });

  it("emits monotonically sequenced domain events", async () => {
    const id = await activeSession();
    for (const key of rules.airlockSequence) await engine.submitDtmf(id, key);

    const sessionEvents = events.filter((event) => event.sessionId === id);
    expect(sessionEvents.map((event) => event.sequence)).toEqual(
      sessionEvents.map((_, index) => index + 1)
    );
    expect(sessionEvents.at(-1)?.type).toBe("puzzle_solved");
  });

  it("returns immutable snapshots", async () => {
    const id = await activeSession();
    const snapshot = await engine.getSession(id);
    expect(snapshot).not.toBeNull();
    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(Object.isFrozen(snapshot?.progress)).toBe(true);
    expect(Object.isFrozen(snapshot?.events)).toBe(true);
  });

  it("rejects duplicate session identifiers", async () => {
    const duplicateIdEngine = new GameEngine({ rules, createId: () => "same-id" });
    await duplicateIdEngine.createSession();
    await expect(duplicateIdEngine.createSession()).rejects.toThrow("collision");
    duplicateIdEngine.dispose();
  });

  it("does not let an event observer failure interrupt a game command", async () => {
    const observerEngine = new GameEngine({
      rules,
      createId: () => "observer-session",
      onEvent: () => { throw new Error("observer failed"); }
    });
    const session = await observerEngine.createSession();
    const selected = await observerEngine.selectLanguage(session.id, "en");
    expect(selected.session?.status).toBe("briefing");
    observerEngine.dispose();
  });
  it("accepts terminal punctuation in spoken navigation transcripts", async () => {
    const id = await activeSession();
    for (const digit of rules.airlockSequence) await engine.submitDtmf(id, digit);
    await engine.submitSms(id, "NOVA-7");
    const result = await engine.submitNavigation(id, "  " + rules.navigationAnswer + ". ");
    expect(result.accepted).toBe(true);
    expect(result.session?.status).toBe("won");
  });

  it("uses a language-specific DTMF sequence when configured", async () => {
    const localizedEngine = new GameEngine({
      rules: {
        airlockSequence: "1111",
        airlockSequenceByLanguage: { en: "2222", fr: "3333" },
        powerCoreAnswer: "NOVA-7",
        navigationAnswer: "VECTOR B"
      },
      createId: (() => { let id = 0; return () => "localized-" + ++id; })()
    });
    const english = await localizedEngine.createSession();
    await localizedEngine.selectLanguage(english.id, "en");
    await localizedEngine.startMission(english.id);
    for (const digit of "3333") await localizedEngine.submitDtmf(english.id, digit);
    expect((await localizedEngine.getSession(english.id))?.status).toBe("puzzle_1");
    for (const digit of "2222") await localizedEngine.submitDtmf(english.id, digit);
    expect((await localizedEngine.getSession(english.id))?.status).toBe("puzzle_2");

    const french = await localizedEngine.createSession();
    await localizedEngine.selectLanguage(french.id, "fr");
    await localizedEngine.startMission(french.id);
    for (const digit of "2222") await localizedEngine.submitDtmf(french.id, digit);
    expect((await localizedEngine.getSession(french.id))?.status).toBe("puzzle_1");
    for (const digit of "3333") await localizedEngine.submitDtmf(french.id, digit);
    expect((await localizedEngine.getSession(french.id))?.status).toBe("puzzle_2");
    localizedEngine.dispose();
  });

  it("rejects invalid language-specific DTMF rules", () => {
    expect(() => new GameEngine({
      rules: {
        airlockSequence: "1111",
        airlockSequenceByLanguage: { fr: "12X4" },
        powerCoreAnswer: "NOVA-7",
        navigationAnswer: "VECTOR B"
      }
    })).toThrow("Game rules must define a valid DTMF sequence");
  });

  it("bounds per-session event history without resetting event sequence numbers", async () => {
    const bounded = new GameEngine({ rules, maxEventsPerSession: 2, createId: () => "bounded-events" });
    try {
      const session = await bounded.createSession();
      await bounded.selectLanguage(session.id, "en");
      const snapshot = await bounded.getSession(session.id);
      expect(snapshot?.events.map((event) => event.sequence)).toEqual([2, 3]);
      expect(snapshot?.events).toHaveLength(2);
    } finally {
      bounded.dispose();
    }
  });

  it("evicts terminal sessions after the configured retention period", async () => {
    const retained = new GameEngine({
      rules, terminalSessionTtlMs: 60_000, createId: (() => { let id = 0; return () => "retained-" + ++id; })()
    });
    try {
      const session = await retained.createSession();
      await retained.selectLanguage(session.id, "en");
      await retained.startMission(session.id);
      for (const digit of rules.airlockSequence) await retained.submitDtmf(session.id, digit);
      await retained.submitSms(session.id, rules.powerCoreAnswer);
      await retained.submitNavigation(session.id, rules.navigationAnswer);
      expect((await retained.getSession(session.id))?.status).toBe("won");
      vi.advanceTimersByTime(60_000);
      await retained.createSession();
      expect(await retained.getSession(session.id)).toBeNull();
    } finally {
      retained.dispose();
    }
  });

  it("expires abandoned pre-mission sessions after the idle retention period", async () => {
    const idle = new GameEngine({
      rules, idleSessionTtlMs: 60_000, createId: () => "idle-session"
    });
    try {
      const session = await idle.createSession();
      vi.advanceTimersByTime(60_000);
      expect(await idle.getSession(session.id)).toBeNull();
    } finally {
      idle.dispose();
    }
  });

  it("rejects new sessions at capacity unless a terminal session can be evicted", async () => {
    const limited = new GameEngine({
      rules, maxSessions: 1, createId: (() => { let id = 0; return () => "limited-" + ++id; })()
    });
    try {
      const first = await limited.createSession();
      await expect(limited.createSession()).rejects.toThrow("Maximum in-memory game session capacity reached");
      await limited.closeSession(first.id);
      const second = await limited.createSession();
      expect(await limited.getSession(first.id)).toBeNull();
      expect((await limited.getSession(second.id))?.status).toBe("created");
    } finally {
      limited.dispose();
    }
  });

  it("supports independent event subscriptions and unsubscribe", async () => {
    const id = await activeSession();
    const received: GameEvent[] = [];
    const unsubscribe = engine.subscribe((event) => received.push(event));
    await engine.submitDtmf(id, "1");
    expect(received.map((event) => event.type)).toContain("dtmf_received");
    unsubscribe();
    const count = received.length;
    await engine.submitDtmf(id, "9");
    expect(received).toHaveLength(count);
  });

});
