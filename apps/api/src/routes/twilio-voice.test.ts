import { createHmac } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import { GameEngine } from "../game-engine/index.js";
import { createConversationRelayTwiML, parseRelayMessage } from "../twilio/conversation-relay.js";
import { validateTwilioSignature } from "../twilio/signature.js";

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

  it("aborts stale speech on relay disconnect and resumes the same session after reconnect", async () => {
    const engine = new GameEngine({ rules: RULES });
    engines.push(engine);
    let connectedCount = 0;
    let resolveInterrupted!: () => void;
    const interrupted = new Promise<void>((resolve) => { resolveInterrupted = resolve; });
    const app = await buildApp({
      voice: {
        engine,
        authToken: AUTH_TOKEN,
        publicBaseUrl: BASE_URL,
        websocketUrl: WSS_URL,
        onSessionConnected: async () => { connectedCount += 1; },
        onInterrupt: async () => { resolveInterrupted(); }
      }
    });
    apps.push(app);
    const voiceUrl = BASE_URL + "/twilio/voice";
    const form = { CallSid: "CA-reconnect", From: "+15550002222", To: "+15550001111" };
    const call = await app.inject({
      method: "POST",
      url: "/twilio/voice",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "x-twilio-signature": signature(voiceUrl, form)
      },
      payload: new URLSearchParams(form).toString()
    });
    expect(call.statusCode).toBe(200);
    const session = (await engine.listSessions())[0];
    expect(session).toBeDefined();
    await app.ready();

    const setup = (connectionType: "initial" | "reconnect") => JSON.stringify({
      type: "setup",
      callSid: form.CallSid,
      customParameters: { sessionId: session!.id },
      connectionType
    });
    const firstSocket = await app.injectWS("/twilio/voice/stream", {
      headers: { "x-twilio-signature": signature(WSS_URL) }
    });
    firstSocket.send(setup("initial"));
    for (let attempt = 0; attempt < 20 && connectedCount < 1; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    expect(connectedCount).toBe(1);

    firstSocket.close();
    await interrupted;

    const reconnectSocket = await app.injectWS("/twilio/voice/stream", {
      headers: { "x-twilio-signature": signature(WSS_URL) }
    });
    reconnectSocket.send(setup("reconnect"));
    for (let attempt = 0; attempt < 20 && connectedCount < 2; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    expect(connectedCount).toBe(2);

    reconnectSocket.send(JSON.stringify({ type: "dtmf", digit: "1" }));
    let resumed = await engine.getSession(session!.id);
    for (let attempt = 0; attempt < 20 && resumed?.status !== "briefing"; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      resumed = await engine.getSession(session!.id);
    }
    expect(resumed?.status).toBe("briefing");
    reconnectSocket.close();
  });

  it("keeps Twilio routes absent unless explicitly configured", async () => {
    const app = await buildApp();
    apps.push(app);
    const response = await app.inject({ method: "POST", url: "/twilio/voice" });
    expect(response.statusCode).toBe(404);
  });
});
