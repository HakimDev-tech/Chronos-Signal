import { afterEach, describe, expect, it } from "vitest";
import { GameEngine } from "../game-engine/index.js";
import { DashboardTelemetryHub } from "./hub.js";

const TOKEN = "dashboard-access-token-with-at-least-32-characters";

describe("DashboardTelemetryHub", () => {
  const engines: GameEngine[] = [];
  const hubs: DashboardTelemetryHub[] = [];
  afterEach(() => {
    hubs.splice(0).forEach((hub) => hub.dispose());
    engines.splice(0).forEach((engine) => engine.dispose());
  });

  function createHub(now: () => number = Date.now) {
    const engine = new GameEngine({
      rules: { airlockSequence: "1973", powerCoreAnswer: "NOVA-7", navigationAnswer: "VECTOR B" }
    });
    engines.push(engine);
    const hub = new DashboardTelemetryHub({ engine, accessToken: TOKEN, now });
    hubs.push(hub);
    return { engine, hub };
  }

  it("issues short-lived one-time tickets only for the configured dashboard token", () => {
    let now = 10_000;
    const { hub } = createHub(() => now);
    expect(hub.issueTicket("wrong-dashboard-token")).toBeNull();
    const issued = hub.issueTicket(TOKEN);
    expect(issued?.expiresAt).toBe(now + 30_000);
    expect(hub.issueTicket(TOKEN)?.ticket).not.toBe(issued?.ticket);
  });

  it("returns live game state without exposing keypad values or raw SMS content", async () => {
    const { engine, hub } = createHub();
    const session = await engine.createSession();
    await engine.selectLanguage(session.id, "en");
    await engine.startMission(session.id);
    await engine.submitDtmf(session.id, "1");
    const snapshot = await hub.snapshot();
    expect(snapshot.totals).toMatchObject({ active: 1, total: 1 });
    expect(snapshot.sessions[0]?.status).toBe("puzzle_1");
    expect(snapshot.sessions[0]?.progress.airlockInputLength).toBe(1);
    expect(snapshot.events.some((event) => event.message === "Keypad input received")).toBe(true);
    expect(JSON.stringify(snapshot)).not.toContain('"key":"1"');
  });

  it("calculates AI and voice latency and counts recent errors", async () => {
    const { hub } = createHub();
    hub.recordSystemEvent({ category: "ai", type: "ai_response_completed", message: "AI response completed", durationMs: 100 });
    hub.recordSystemEvent({ category: "ai", type: "ai_response_completed", message: "AI response completed", durationMs: 300 });
    hub.recordSystemEvent({ category: "voice", type: "voice_turn_completed", message: "Voice turn completed", durationMs: 80 });
    hub.recordSystemEvent({ category: "ai", type: "ai_response_failed", message: "AI response failed" });
    const snapshot = await hub.snapshot();
    expect(snapshot.latency).toMatchObject({ aiSamples: 2, aiAverageMs: 200, aiP95Ms: 300, voiceSamples: 1, voiceAverageMs: 80 });
    expect(snapshot.errorsLast15m).toBe(1);
  });

  it("expires tickets and prevents ticket replay", () => {
    let now = 10_000;
    const { hub } = createHub(() => now);
    const issued = hub.issueTicket(TOKEN)!;
    const accepted = { readyState: 1, send: () => undefined, close: () => undefined, on: () => undefined };
    expect(hub.attach(accepted, issued.ticket)).toBe(true);
    expect(hub.attach(accepted, issued.ticket)).toBe(false);
    const expired = hub.issueTicket(TOKEN)!;
    now += 30_000;
    expect(hub.attach(accepted, expired.ticket)).toBe(false);
  });

  it("does not expose a snapshot to an unauthenticated socket", () => {
    const { hub } = createHub();
    const closed: number[] = [];
    const socket = {
      readyState: 1,
      send: () => { throw new Error("Unauthenticated socket must not receive data"); },
      close: (code?: number) => { if (code !== undefined) closed.push(code); },
      on: () => undefined
    };
    expect(hub.attach(socket, "forged-ticket")).toBe(false);
    expect(closed).toContain(1008);
  });
});
