import { createHmac, randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterEach, describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import { GameEngine } from "../game-engine/index.js";
import { PostgresGameStore } from "../persistence/postgres.js";
import { registerTwilioFormParser } from "../twilio/form.js";
import { TwilioSessionRegistry } from "../twilio/session-registry.js";
import { registerTwilioSmsRoutes } from "./twilio-sms.js";

const AUTH_TOKEN = "sms-test-auth-token";
const BASE_URL = "https://chronos.example.test";
const CALLER = "+213555000001";
const TWILIO_NUMBER = "+15005550006";
const RULES = { airlockSequence: "1973", powerCoreAnswer: "NOVA-7", navigationAnswer: "VECTOR B" } as const;

function signature(url: string, params: Record<string, string>): string {
  const canonical = Object.keys(params).sort().reduce((value, key) => value + key + params[key], url);
  return createHmac("sha1", AUTH_TOKEN).update(canonical).digest("base64");
}

describe("Twilio inbound SMS webhook", () => {
  const apps: Array<Awaited<ReturnType<typeof buildApp>>> = [];
  const engines: GameEngine[] = [];
  afterEach(async () => {
    await Promise.all(apps.splice(0).map((app) => app.close()));
    engines.splice(0).forEach((engine) => engine.dispose());
  });

  async function createPuzzleTwo(onSmsResult?: (input: { language: "en" | "fr"; accepted: boolean }) => string) {
    const engine = new GameEngine({ rules: RULES, createId: () => "sms-session" });
    engines.push(engine);
    const session = await engine.createSession();
    await engine.selectLanguage(session.id, "en");
    await engine.startMission(session.id);
    for (const digit of RULES.airlockSequence) await engine.submitDtmf(session.id, digit);
    const registry = new TwilioSessionRegistry();
    expect(registry.register({
      callSid: "CA-sms-call", sessionId: session.id,
      playerNumber: CALLER, twilioNumber: TWILIO_NUMBER
    })).toBe(true);
    const app = await buildApp();
    registerTwilioFormParser(app);
    await registerTwilioSmsRoutes(app, {
      engine, registry, authToken: AUTH_TOKEN, publicBaseUrl: BASE_URL,
      ...(onSmsResult ? { onSmsResult } : {})
    });
    apps.push(app);
    return { app, engine, sessionId: session.id };
  }

  it("validates the signature and applies an inbound SMS once to its correlated session", async () => {
    const { app, engine, sessionId } = await createPuzzleTwo(({ accepted }) =>
      accepted ? "POWER RESTORED & NAV CHART" : "Not yet"
    );
    const url = BASE_URL + "/twilio/sms/inbound";
    const form = {
      MessageSid: "SM" + "a".repeat(32),
      From: CALLER,
      To: TWILIO_NUMBER,
      Body: "nova-7",
      NumMedia: "0"
    };

    const denied = await app.inject({
      method: "POST", url: "/twilio/sms/inbound",
      headers: { "content-type": "application/x-www-form-urlencoded", "x-twilio-signature": "invalid" },
      payload: new URLSearchParams(form).toString()
    });
    expect(denied.statusCode).toBe(403);

    const accepted = await app.inject({
      method: "POST", url: "/twilio/sms/inbound",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "x-twilio-signature": signature(url, form)
      },
      payload: new URLSearchParams(form).toString()
    });
    expect(accepted.statusCode).toBe(200);
    expect(accepted.headers["content-type"]).toContain("text/xml");
    expect(accepted.body).toContain("POWER RESTORED &amp; NAV CHART");
    expect((await engine.getSession(sessionId))?.status).toBe("puzzle_3");
    const eventCount = (await engine.getSession(sessionId))?.events.length;

    const duplicate = await app.inject({
      method: "POST", url: "/twilio/sms/inbound",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "x-twilio-signature": signature(url, form)
      },
      payload: new URLSearchParams(form).toString()
    });
    expect(duplicate.statusCode).toBe(200);
    expect(duplicate.body).toContain("POWER RESTORED &amp; NAV CHART");
    expect((await engine.getSession(sessionId))?.events.length).toBe(eventCount);
  });

  it("coalesces concurrent provider retries and replays the same SMS reply", async () => {
    const { app, engine, sessionId } = await createPuzzleTwo(({ accepted }) =>
      accepted ? "POWER RESTORED" : "Try again"
    );
    const url = BASE_URL + "/twilio/sms/inbound";
    const form = {
      MessageSid: "SM" + "f".repeat(32),
      From: CALLER,
      To: TWILIO_NUMBER,
      Body: "NOVA-7"
    };
    const request = () => app.inject({
      method: "POST", url: "/twilio/sms/inbound",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "x-twilio-signature": signature(url, form)
      },
      payload: new URLSearchParams(form).toString()
    });
    const [first, second] = await Promise.all([request(), request()]);
    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(200);
    expect(first.body).toContain("POWER RESTORED");
    expect(second.body).toContain("POWER RESTORED");
    expect((await engine.getSession(sessionId))?.events.filter(event => event.type === "sms_received")).toHaveLength(1);
  });

  it("reconstructs the TwiML reply when the process crashed after the game transaction committed", async () => {
    const databaseUrl = process.env.DATABASE_URL;
    if (!databaseUrl) return;
    const pool = new Pool({ connectionString: databaseUrl, max: 2 });
    const store = new PostgresGameStore(pool);
    const sessionId = randomUUID();
    const messageSid = "SM" + randomUUID().replaceAll("-", "").slice(0, 32);
    const engine = new GameEngine({ rules: RULES, store, createId: () => sessionId });
    let app: Awaited<ReturnType<typeof buildApp>> | undefined;
    try {
      await store.initialize();
      const session = await engine.createSession();
      await engine.selectLanguage(session.id, "en");
      await engine.startMission(session.id);
      for (const digit of RULES.airlockSequence) await engine.submitDtmf(session.id, digit);
      const registry = new TwilioSessionRegistry();
      expect(registry.register({
        callSid: "CA-sms-crash", sessionId: session.id,
        playerNumber: CALLER, twilioNumber: TWILIO_NUMBER
      })).toBe(true);

      // Simulate a process crash after the atomic game/idempotency commit,
      // before the webhook can persist its rendered TwiML response.
      const committed = await engine.submitSms(session.id, "NOVA-7", messageSid);
      expect(committed.accepted).toBe(true);
      expect(await store.getSmsResponse(messageSid)).toBeNull();

      app = await buildApp();
      registerTwilioFormParser(app);
      await registerTwilioSmsRoutes(app, {
        engine, registry, idempotencyStore: store, authToken: AUTH_TOKEN,
        publicBaseUrl: BASE_URL, onSmsResult: () => "POWER RESTORED"
      });
      const url = BASE_URL + "/twilio/sms/inbound";
      const form = { MessageSid: messageSid, From: CALLER, To: TWILIO_NUMBER, Body: "NOVA-7" };
      const response = await app.inject({
        method: "POST", url: "/twilio/sms/inbound",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          "x-twilio-signature": signature(url, form)
        },
        payload: new URLSearchParams(form).toString()
      });
      expect(response.statusCode).toBe(200);
      expect(response.body).toContain("POWER RESTORED");
      expect((await engine.getSession(session.id))?.events.filter(event => event.type === "sms_received")).toHaveLength(1);
    } finally {
      await app?.close();
      engine.dispose();
      await pool.query("DELETE FROM processed_sms WHERE message_sid=$1", [messageSid]).catch(() => undefined);
      await pool.query("DELETE FROM game_sessions WHERE id=$1", [sessionId]).catch(() => undefined);
      await pool.end();
    }
  });

  it("does not apply an SMS from an uncorrelated phone number", async () => {
    const { app, engine, sessionId } = await createPuzzleTwo();
    const url = BASE_URL + "/twilio/sms/inbound";
    const form = {
      MessageSid: "SM" + "b".repeat(32),
      From: "+213555000099",
      To: TWILIO_NUMBER,
      Body: "NOVA-7"
    };
    const response = await app.inject({
      method: "POST", url: "/twilio/sms/inbound",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "x-twilio-signature": signature(url, form)
      },
      payload: new URLSearchParams(form).toString()
    });
    expect(response.statusCode).toBe(200);
    expect((await engine.getSession(sessionId))?.status).toBe("puzzle_2");
  });

  it("consumes an incorrect answer once without advancing the game", async () => {
    const { app, engine, sessionId } = await createPuzzleTwo();
    const url = BASE_URL + "/twilio/sms/inbound";
    const form = {
      MessageSid: "SM" + "c".repeat(32),
      From: CALLER,
      To: TWILIO_NUMBER,
      Body: "NOVA-8"
    };
    const response = await app.inject({
      method: "POST", url: "/twilio/sms/inbound",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "x-twilio-signature": signature(url, form)
      },
      payload: new URLSearchParams(form).toString()
    });
    expect(response.statusCode).toBe(200);
    expect((await engine.getSession(sessionId))?.status).toBe("puzzle_2");
    expect((await engine.getSession(sessionId))?.events.filter(event => event.type === "sms_received")).toHaveLength(1);
  });
  it("replies with localized guidance when the SMS answer is incorrect", async () => {
    const { app, engine, sessionId } = await createPuzzleTwo(() => "Not quite: close <K2> & retry");
    const url = BASE_URL + "/twilio/sms/inbound";
    const form = {
      MessageSid: "SM" + "e".repeat(32),
      From: CALLER,
      To: TWILIO_NUMBER,
      Body: "WRONG"
    };
    const response = await app.inject({
      method: "POST", url: "/twilio/sms/inbound",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "x-twilio-signature": signature(url, form)
      },
      payload: new URLSearchParams(form).toString()
    });
    expect(response.statusCode).toBe(200);
    expect(response.body).toContain("Not quite: close &lt;K2&gt; &amp; retry");
    expect((await engine.getSession(sessionId))?.status).toBe("puzzle_2");
  });

  it("ignores delayed SMS after the correlated mission has ended", async () => {
    const { app, engine, sessionId } = await createPuzzleTwo();
    await engine.disconnect(sessionId);
    const url = BASE_URL + "/twilio/sms/inbound";
    const form = {
      MessageSid: "SM" + "d".repeat(32),
      From: CALLER,
      To: TWILIO_NUMBER,
      Body: "NOVA-7"
    };
    const response = await app.inject({
      method: "POST", url: "/twilio/sms/inbound",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "x-twilio-signature": signature(url, form)
      },
      payload: new URLSearchParams(form).toString()
    });
    expect(response.statusCode).toBe(200);
    const snapshot = await engine.getSession(sessionId);
    expect(snapshot?.status).toBe("lost");
    expect(snapshot?.events.some(event => event.type === "sms_received")).toBe(false);
  });

});
