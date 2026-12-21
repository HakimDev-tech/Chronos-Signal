import { createHmac, randomBytes } from "node:crypto";
import { createConnection, type Socket } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import { GameEngine } from "../game-engine/index.js";

const AUTH_TOKEN = "integration-auth-token";
const BASE_URL = "https://chronos.example.test";
const WS_URL = "wss://chronos.example.test/twilio/voice/stream";
const PLAYER = "+15550002222";
const TWILIO = "+15550001111";

function sign(url: string, params: Record<string, string> = {}): string {
  const payload = Object.keys(params).sort().reduce((value, key) => value + key + params[key], url);
  return createHmac("sha1", AUTH_TOKEN).update(payload).digest("base64");
}

async function openSignedWebSocket(port: number): Promise<Socket> {
  const socket = createConnection({ host: "127.0.0.1", port });
  await new Promise<void>((resolve, reject) => {
    socket.once("connect", resolve);
    socket.once("error", reject);
  });
  const key = randomBytes(16).toString("base64");
  const response = new Promise<string>((resolve, reject) => {
    let received = "";
    const timeout = setTimeout(() => reject(new Error("WebSocket handshake timed out")), 2_000);
    const onData = (chunk: Buffer) => {
      received += chunk.toString("latin1");
      if (!received.includes("\r\n\r\n")) return;
      clearTimeout(timeout);
      socket.off("data", onData);
      resolve(received);
    };
    socket.on("data", onData);
    socket.once("error", (error) => {
      clearTimeout(timeout);
      reject(error);
    });
  });
  socket.write([
    "GET /twilio/voice/stream HTTP/1.1",
    "Host: chronos.example.test",
    "Upgrade: websocket",
    "Connection: Upgrade",
    "Sec-WebSocket-Version: 13",
    "Sec-WebSocket-Key: " + key,
    "X-Twilio-Signature: " + sign(WS_URL),
    "",
    ""
  ].join("\r\n"));
  const headers = await response;
  if (!headers.startsWith("HTTP/1.1 101")) {
    socket.destroy();
    throw new Error("Expected signed WebSocket upgrade, received: " + headers.split("\r\n", 1)[0]);
  }
  return socket;
}

function sendWebSocketJson(socket: Socket, value: unknown): void {
  const payload = Buffer.from(JSON.stringify(value));
  if (payload.length >= 126) throw new Error("Test frame unexpectedly exceeds short-frame limit");
  const mask = randomBytes(4);
  const frame = Buffer.alloc(2 + 4 + payload.length);
  frame[0] = 0x81;
  frame[1] = 0x80 | payload.length;
  mask.copy(frame, 2);
  for (let index = 0; index < payload.length; index++) {
    frame[6 + index] = payload[index]! ^ mask[index % 4]!;
  }
  socket.write(frame);
}

async function waitFor(check: () => Promise<boolean>, timeoutMs = 1_500): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("Timed out waiting for the ConversationRelay state transition");
}

describe("Twilio voice HTTP-to-WebSocket integration", () => {
  const apps: Array<Awaited<ReturnType<typeof buildApp>>> = [];
  const engines: GameEngine[] = [];
  const sockets: Socket[] = [];

  afterEach(async () => {
    sockets.splice(0).forEach((socket) => socket.destroy());
    await Promise.all(apps.splice(0).map((app) => app.close()));
    engines.splice(0).forEach((engine) => engine.dispose());
  });

  it("accepts a signed call, upgrades a signed relay socket, applies language DTMF, and completes the call", async () => {
    const engine = new GameEngine({
      rules: { airlockSequence: "1973", powerCoreAnswer: "NOVA-7", navigationAnswer: "VECTOR B" }
    });
    engines.push(engine);
    const connected: string[] = [];
    const app = await buildApp({
      voice: {
        engine,
        authToken: AUTH_TOKEN,
        publicBaseUrl: BASE_URL,
        websocketUrl: WS_URL,
        onSessionConnected: ({ sessionId }) => { connected.push(sessionId); }
      }
    });
    apps.push(app);

    const callSid = "CA-integration-voice-1";
    const voicePath = "/twilio/voice";
    const voiceParams = { CallSid: callSid, From: PLAYER, To: TWILIO };
    const voiceResponse = await app.inject({
      method: "POST",
      url: voicePath,
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "x-twilio-signature": sign(BASE_URL + voicePath, voiceParams)
      },
      payload: new URLSearchParams(voiceParams).toString()
    });
    expect(voiceResponse.statusCode).toBe(200);
    const sessionId = voiceResponse.body.match(/<Parameter name="sessionId" value="([^"]+)"\s*\/>/)?.[1];
    expect(sessionId).toBeTruthy();

    const address = await app.listen({ host: "127.0.0.1", port: 0 });
    const port = Number(new URL(address).port);
    const socket = await openSignedWebSocket(port);
    sockets.push(socket);

    sendWebSocketJson(socket, {
      type: "setup",
      callSid,
      sessionId: "VX-provider-session",
      customParameters: { sessionId }
    });
    await waitFor(async () => connected.includes(sessionId!));

    sendWebSocketJson(socket, { type: "dtmf", digit: "1" });
    await waitFor(async () => (await engine.getSession(sessionId!))?.language === "en");
    expect((await engine.getSession(sessionId!))?.status).toBe("briefing");

    const completionPath = "/twilio/voice/complete";
    const completionParams = { CallSid: callSid };
    const completed = await app.inject({
      method: "POST",
      url: completionPath,
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "x-twilio-signature": sign(BASE_URL + completionPath, completionParams)
      },
      payload: new URLSearchParams(completionParams).toString()
    });
    expect(completed.statusCode).toBe(204);
    expect((await engine.getSession(sessionId!))?.status).toBe("closed");
  });
});
