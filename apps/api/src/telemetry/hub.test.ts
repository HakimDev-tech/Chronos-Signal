import { afterEach, describe, expect, it } from "vitest";
import { GameEngine } from "../game-engine/index.js";
import { DashboardTelemetryHub } from "./hub.js";

describe("DashboardTelemetryHub", () => {
  const engines: GameEngine[] = [];
  const hubs: DashboardTelemetryHub[] = [];
  afterEach(() => {
    hubs.splice(0).forEach((hub) => hub.close());
    engines.splice(0).forEach((engine) => engine.dispose());
  });

  function createHub(maxEvents = 500) {
    const engine = new GameEngine({
      rules: { airlockSequence: "1973", powerCoreAnswer: "NOVA-7", navigationAnswer: "VECTOR B" },
      createId: () => "telemetry-session"
    });
    const hub = new DashboardTelemetryHub(engine, maxEvents);
    engines.push(engine);
    hubs.push(hub);
    return { engine, hub };
  }

  it("publishes domain events and sends a current session snapshot", async () => {
    const { engine, hub } = createHub();
    const messages: unknown[] = [];
    hub.subscribe((message) => messages.push(message));
    const session = await engine.createSession();
    await engine.selectLanguage(session.id, "fr");
    const snapshot = await hub.snapshot();

    expect(snapshot.type).toBe("snapshot");
    if (snapshot.type !== "snapshot") return;
    expect(snapshot.sessions).toHaveLength(1);
    expect(snapshot.sessions[0]?.status).toBe("briefing");
    expect(snapshot.sessions[0]?.language).toBe("fr");
    expect(snapshot.events.map((event) => event.type)).toContain("language_selected");
    expect(messages.some((message) => (message as { type?: string }).type === "event")).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(messages.some((message) => (message as { type?: string }).type === "session_update")).toBe(true);
  });

  it("filters phone numbers, message bodies, tokens and transcripts from event details", () => {
    const { hub } = createHub();
    const event = hub.publish({
      type: "provider_event",
      sessionId: "telemetry-session",
      details: {
        durationMs: 320,
        phoneNumber: "+213555000001",
        messageBody: "secret puzzle answer",
        accessToken: "private",
        transcript: "private words",
        phase: "briefing"
      }
    });
    expect(event.details).toEqual({ durationMs: 320, phase: "briefing" });
  });

  it("redacts identifiers embedded in otherwise safe detail values", () => {
    const { hub } = createHub();
    const event = hub.publish({
      type: "provider_event",
      details: { reason: "failure for +213555000001, SID AC" + "a".repeat(32) }
    });
    expect(event.details.reason).toBe("failure for [redacted], SID [redacted]");
  });

  it("bounds the in-memory event history", async () => {
    const { hub } = createHub(20);
    for (let index = 0; index < 25; index += 1) {
      hub.publish({ type: "sample", details: { index } });
    }
    const snapshot = await hub.snapshot();
    expect(snapshot.type).toBe("snapshot");
    if (snapshot.type !== "snapshot") return;
    expect(snapshot.events).toHaveLength(20);
    expect(snapshot.events[0]?.sequence).toBe(6);
    expect(snapshot.events.at(-1)?.details).toEqual({ index: 24 });
  });

  it("publishes authoritative remaining time in heartbeat messages", async () => {
    const { engine, hub } = createHub();
    const session = await engine.createSession();
    await engine.selectLanguage(session.id, "en");
    await engine.startMission(session.id);
    const heartbeat = await hub.heartbeat();
    expect(heartbeat.type).toBe("heartbeat");
    if (heartbeat.type !== "heartbeat") return;
    expect(heartbeat.sessions[0]?.id).toBe(session.id);
    expect(heartbeat.sessions[0]?.remainingMs).toBeGreaterThan(0);
  });
});
