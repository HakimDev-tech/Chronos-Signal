import { createHmac, randomBytes } from "node:crypto";
import { createConnection } from "node:net";
import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../app.js";
import { GameEngine } from "../game-engine/index.js";
import { createConversationRelayTwiML, parseRelayMessage } from "../twilio/conversation-relay.js";
import { validateTwilioSignature } from "../twilio/signature.js";
import { attachRelayDisconnectHandlers, isCurrentRelay } from "./twilio-voice.js";

const AUTH_TOKEN = "test-auth-token";
const BASE_URL = "https://chronos.example.test";
const WSS_URL = "wss://chronos.example.test/twilio/voice/stream";
const RULES = { airlockSequence: "1973", powerCoreAnswer: "NOVA-7", navigationAnswer: "VECTOR B" } as const;

function signature(url: string, params: Record<string, string> = {}): string {
  const canonical = Object.keys(params).sort().reduce((value, key) => value + key + params[key], url);
  return createHmac("sha1", AUTH_TOKEN).update(canonical).digest("base64");
}

describe("Twilio ConversationRelay adapter", () => {
  const apps: Array<Awaited<ReturnType<typeof buildApp>>> = [];
  const engines: GameEngine[] = [];
  afterEach(async () => {
    await Promise.all(apps.splice(0).map((app) => app.close()));
    engines.splice(0).forEach((engine) => engine.dispose());
  });

  it("validates signatures with sorted form parameters", () => {
    const url = BASE_URL + "/twilio/voice";
    const params = { To: "+15550001111", CallSid: "CA123", From: "+15550002222" };
    expect(validateTwilioSignature(AUTH_TOKEN, signature(url, params), url, params)).toBe(true);
    expect(validateTwilioSignature(AUTH_TOKEN, "invalid", url, params)).toBe(false);
    expect(validateTwilioSignature(AUTH_TOKEN, undefined, url, params)).toBe(false);
  });

  it("normalizes setup, final prompt and DTMF messages; rejects malformed input", () => {
    expect(parseRelayMessage("{")).toBeNull();
    expect(parseRelayMessage(JSON.stringify({ type: "dtmf", digit: "A" }))).toBeNull();
    expect(parseRelayMessage(JSON.stringify({
      type: "setup", sessionId: "VX-TWILIO-SESSION", callSid: "CA123", customParameters: { sessionId: "game-session-1" }
    }))).toMatchObject({ type: "setup", callSid: "CA123", sessionId: "game-session-1" });
    expect(parseRelayMessage(JSON.stringify({ type: "prompt", voicePrompt: "hello", last: true })))
      .toMatchObject({ type: "prompt", voicePrompt: "hello", last: true });
  });

  it("uses a bilingual default greeting before language selection", () => {
    const xml = createConversationRelayTwiML({
      websocketUrl: WSS_URL,
      completionUrl: BASE_URL + "/twilio/voice/complete",
      sessionId: "language-menu"
    });
    expect(xml).toContain("For English, press 1.");
    expect(xml).toContain("Pour le français, appuyez sur 2.");
  });

  it("builds escaped TwiML with DTMF, interruption, reconnect and correlation settings", () => {
    const xml = createConversationRelayTwiML({
      websocketUrl: WSS_URL,
      completionUrl: BASE_URL + "/twilio/voice/complete?source=voice&x=1",
      sessionId: "session<&1",
      welcomeGreeting: "Welcome & proceed. Pour le français, appuyez sur 2."
    });
    expect(xml).toContain('applicationReconnect="true"');
    expect(xml).toContain('dtmfDetection="true"');
    expect(xml).toContain('interruptible="any"');
    expect(xml).toContain('welcomeGreetingInterruptible="dtmf"');
    expect(xml).toContain("Pour le français, appuyez sur 2.");
    expect(xml).toContain('code="fr-FR"');
    expect(xml).toContain('voice="a5n9pJUnAhX4fn7lx3uo"');
    expect(xml).toContain('name="sessionId" value="session&lt;&amp;1"');
    expect(xml).toContain("source=voice&amp;x=1");
  });

  it("creates a session only after a valid signed webhook", async () => {
    const engine = new GameEngine({ rules: RULES });
    engines.push(engine);
    const app = await buildApp({
      voice: { engine, authToken: AUTH_TOKEN, publicBaseUrl: BASE_URL, websocketUrl: WSS_URL }
    });
    apps.push(app);
    const url = BASE_URL + "/twilio/voice";
    const body = { CallSid: "CA123", From: "+15550002222", To: "+15550001111" };

    const denied = await app.inject({
      method: "POST", url: "/twilio/voice",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams(body).toString()
    });
    expect(denied.statusCode).toBe(403);
    expect(await engine.listSessions()).toHaveLength(0);

    const accepted = await app.inject({
      method: "POST", url: "/twilio/voice",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "x-twilio-signature": signature(url, body)
      },
      payload: new URLSearchParams(body).toString()
    });
    expect(accepted.statusCode).toBe(200);
    expect(accepted.headers["content-type"]).toContain("text/xml");
    expect(accepted.body).toContain("<ConversationRelay");
    expect(await engine.listSessions()).toHaveLength(1);

    const retried = await app.inject({
      method: "POST", url: "/twilio/voice",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "x-twilio-signature": signature(url, body)
      },
      payload: new URLSearchParams(body).toString()
    });
    expect(retried.statusCode).toBe(200);
    expect(retried.body).toBe(accepted.body);
    expect(await engine.listSessions()).toHaveLength(1);
  });

  it("rejects an invalid WebSocket signature before upgrading the HTTP connection", async () => {
    const engine = new GameEngine({ rules: RULES });
    engines.push(engine);
    const app = await buildApp({
      voice: { engine, authToken: AUTH_TOKEN, publicBaseUrl: BASE_URL, websocketUrl: WSS_URL }
    });
    apps.push(app);
    const address = await app.listen({ host: "127.0.0.1", port: 0 });
    const port = Number(new URL(address).port);
    const response = await new Promise<string>((resolve, reject) => {
      const socket = createConnection({ host: "127.0.0.1", port });
      let received = "";
      const timeout = setTimeout(() => { socket.destroy(); reject(new Error("WebSocket handshake timed out")); }, 2_000);
      socket.on("connect", () => {
        socket.write([
          "GET /twilio/voice/stream HTTP/1.1",
          "Host: chronos.example.test",
          "Upgrade: websocket",
          "Connection: Upgrade",
          "Sec-WebSocket-Version: 13",
          "Sec-WebSocket-Key: " + randomBytes(16).toString("base64"),
          "X-Twilio-Signature: invalid",
          "",
          ""
        ].join("\r\n"));
      });
      socket.on("data", (chunk) => {
        received += chunk.toString("utf8");
        if (received.includes("\r\n\r\n")) {
          clearTimeout(timeout);
          socket.destroy();
          resolve(received);
        }
      });
      socket.on("error", (error) => { clearTimeout(timeout); reject(error); });
    });
    expect(response.split("\r\n", 1)[0]).toMatch(/HTTP\/1\.1 403/);
    expect(response).not.toContain("101 Switching Protocols");
  });

  it("does not let an old relay socket disconnect a replacement session after reconnect", () => {
    const previous = { callSid: "CA-reconnect", sessionId: "game-session", generation: 1 };
    const replacement = { callSid: "CA-reconnect", sessionId: "game-session", generation: 2 };
    const otherCall = { callSid: "CA-other", sessionId: "game-session", generation: 1 };
    expect(isCurrentRelay(previous, replacement)).toBe(false);
    expect(isCurrentRelay(replacement, replacement)).toBe(true);
    expect(isCurrentRelay(previous, otherCall)).toBe(false);
    expect(isCurrentRelay(previous, undefined)).toBe(false);
  });

  it("interrupts pending speech on relay close/error while preserving reconnectable game state", async () => {
    const engine = new GameEngine({ rules: RULES });
    engines.push(engine);
    const session = await engine.createSession();
    await engine.selectLanguage(session.id, "en");
    await engine.startMission(session.id);

    const socket = new EventEmitter();
    const onDisconnect = vi.fn();
    attachRelayDisconnectHandlers((event, listener) => socket.on(event, listener), onDisconnect);
    socket.emit("close");
    socket.emit("error", new Error("network dropped"));
    expect(onDisconnect).toHaveBeenCalledTimes(2);

    const reconnect = parseRelayMessage(JSON.stringify({
      type: "setup",
      callSid: "CA-reconnect",
      customParameters: { sessionId: session.id },
      connectionType: "reconnect"
    }));
    expect(reconnect).toMatchObject({
      type: "setup",
      callSid: "CA-reconnect",
      sessionId: session.id,
      connectionType: "reconnect"
    });
    const resumed = await engine.getSession(session.id);
    expect(resumed?.status).toBe("puzzle_1");
    expect(resumed?.remainingMs).toBeGreaterThan(0);
  });

  it("keeps Twilio routes absent unless explicitly configured", async () => {
    const app = await buildApp();
    apps.push(app);
    const response = await app.inject({ method: "POST", url: "/twilio/voice" });
    expect(response.statusCode).toBe(404);
  });
});
