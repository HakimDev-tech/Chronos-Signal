import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";
import { PostgresGameStore } from "./postgres.js";
import { PostgresDashboardTicketStore } from "../routes/dashboard.js";
import { GameEngine } from "../game-engine/index.js";
import { PostgresTwilioSessionRegistry } from "../twilio/session-registry.js";

const databaseUrl = process.env.DATABASE_URL;

describe.skipIf(!databaseUrl)("PostgresGameStore integration", () => {
  const pool = new Pool({ connectionString: databaseUrl, max: 5 });
  const store = new PostgresGameStore(pool);
  beforeAll(async () => { await store.initialize(); });
  afterAll(async () => { await pool.end(); });

  it("serializes concurrent idempotent schema initialization", async () => {
    await Promise.all(Array.from({ length: 4 }, () => new PostgresGameStore(pool).initialize()));
    const result = await pool.query(
      "SELECT to_regclass('public.game_sessions') AS sessions, to_regclass('public.game_events') AS events"
    );
    expect(result.rows[0]).toMatchObject({ sessions: "game_sessions", events: "game_events" });
  });

  it("persists session state across store instances and serializes concurrent mutations", async () => {
    const id = randomUUID();
    await store.create({
      id, status: "created", language: null, createdAt: Date.now(), missionStartedAt: null,
      deadlineAt: null, terminalReason: null, airlockInput: "", powerCoreSolved: false,
      navigationSolved: false, events: [], timer: null, timerGeneration: 0
    });
    const secondInstance = new PostgresGameStore(pool);
    const mutate = () => secondInstance.withSession(id, (session) => {
      const current = Number(session.airlockInput || "0");
      session.airlockInput = String(current + 1);
      return session.airlockInput;
    });
    await Promise.all(Array.from({ length: 12 }, mutate));
    const persisted = await secondInstance.get(id);
    expect(persisted?.airlockInput).toBe("12");
    await pool.query("DELETE FROM game_sessions WHERE id=$1", [id]);
  });

  it("restores engine state and relays committed events between instances", async () => {
    const rules = { airlockSequence: "12", powerCoreAnswer: "NOVA", navigationAnswer: "VECTOR" } as const;
    const first = new GameEngine({ rules, store });
    const session = await first.createSession();
    await first.selectLanguage(session.id, "en");
    const second = new GameEngine({ rules, store });
    await second.initializeEventCursor();
    const received: string[] = [];
    second.subscribe((event) => received.push(event.type));
    await first.startMission(session.id);
    await second.pollPersistedEvents();
    const restored = await second.getSession(session.id);
    expect(restored?.status).toBe("puzzle_1");
    expect(received).toContain("mission_started");
    first.dispose();
    second.dispose();
    await pool.query("DELETE FROM game_sessions WHERE id=$1", [session.id]);
  });

  it("consumes dashboard tickets once across independent API instances", async () => {
    const first = new PostgresDashboardTicketStore(store);
    const second = new PostgresDashboardTicketStore(new PostgresGameStore(pool));
    const ticket = await first.issue();
    expect(await second.consume(ticket)).toBe(true);
    expect(await first.consume(ticket)).toBe(false);
  });

  it("shares Twilio call and phone-pair correlation across registry instances", async () => {
    const first = new PostgresTwilioSessionRegistry(store);
    const second = new PostgresTwilioSessionRegistry(store);
    const callSid = `CA${randomUUID().replaceAll("-", "").slice(0, 32)}`;
    const ticketHash = randomUUID().replaceAll("-", "");
    await pool.query(
      "INSERT INTO dashboard_tickets (ticket_hash,expires_at) VALUES ($1,$2)",
      [ticketHash, now - 1]
    );
    const sessionId = randomUUID();
    const input = { callSid, sessionId, playerNumber: "+15550001111", twilioNumber: "+15550002222" };
    expect(await first.register(input)).toBe(true);
    expect(await second.getByCallSid(callSid)).toMatchObject({ sessionId });
    expect(await second.getByPhonePair(input.playerNumber, input.twilioNumber)).toMatchObject({ callSid });
    expect(await second.register({ ...input, callSid: `${callSid}X`, sessionId: randomUUID() })).toBe(false);
    await first.unregister(callSid);
  });

  it("prunes expired SMS idempotency, response, and call-binding records", async () => {
    const now = Date.now();
    const messageSid = `SM${randomUUID().replaceAll("-", "").slice(0, 32)}`;
    const responseSid = `SM${randomUUID().replaceAll("-", "").slice(0, 32)}`;
    const callSid = `CA${randomUUID().replaceAll("-", "").slice(0, 32)}`;
    await pool.query(
      "INSERT INTO processed_sms (message_sid,session_id,expires_at) VALUES ($1,NULL,$2)",
      [messageSid, now - 1]
    );
    await pool.query(
      "INSERT INTO twilio_sms_responses (message_sid,response_body,expires_at) VALUES ($1,$2,$3)",
      [responseSid, "<Response/>", now - 1]
    );
    await pool.query(
      "INSERT INTO twilio_session_bindings (call_sid,session_id,player_number,twilio_number,created_at,expires_at) VALUES ($1,$2,$3,$4,$5,$6)",
      [callSid, randomUUID(), "+15550001111", "+15550002222", now - 10, now - 1]
    );

    const pruned = await store.pruneExpiredRecords(now);
    expect(pruned.processedSms).toBeGreaterThanOrEqual(1);
    expect(pruned.smsResponses).toBeGreaterThanOrEqual(1);
    expect(pruned.sessionBindings).toBeGreaterThanOrEqual(1);
    expect(pruned.dashboardTickets).toBeGreaterThanOrEqual(1);
    expect(await pool.query("SELECT 1 FROM dashboard_tickets WHERE ticket_hash=$1", [ticketHash]).then((result) => result.rowCount)).toBe(0);
    expect(await store.getSmsResponse(responseSid)).toBeNull();
    expect(await store.getBinding("call_sid", callSid)).toBeNull();
  });

  it("replays the original SMS command result after a committed retry", async () => {
    const id = randomUUID();
    const messageSid = `SM${randomUUID().replaceAll("-", "").slice(0, 32)}`;
    const rules = { airlockSequence: "12", powerCoreAnswer: "NOVA", navigationAnswer: "VECTOR" } as const;
    const first = new GameEngine({ rules, store, createId: () => id });
    const session = await first.createSession();
    await first.selectLanguage(session.id, "en");
    await first.startMission(session.id);
    await first.submitDtmf(session.id, "1");
    await first.submitDtmf(session.id, "2");
    const original = await first.submitSms(session.id, "NOVA", messageSid);
    expect(original.accepted).toBe(true);
    first.dispose();

    const replacement = new GameEngine({ rules, store });
    const replayed = await replacement.submitSms(session.id, "NOVA", messageSid);
    expect(replayed).toEqual(original);
    expect(replayed.session?.status).toBe("puzzle_3");
    replacement.dispose();
    await pool.query("DELETE FROM processed_sms WHERE message_sid=$1", [messageSid]);
    await pool.query("DELETE FROM game_sessions WHERE id=$1", [id]);
  });

  it("reserves a Twilio MessageSid atomically with the session mutation", async () => {
    const id = randomUUID();
    await store.create({
      id, status: "puzzle_2", language: "en", createdAt: Date.now(), missionStartedAt: Date.now(),
      deadlineAt: Date.now() + 165_000, terminalReason: null, airlockInput: "", powerCoreSolved: false,
      navigationSolved: false, events: [], timer: null, timerGeneration: 0
    });
    const sid = `SM${randomUUID().replaceAll("-", "").slice(0, 32)}`;
    const mutate = () => store.withSession(id, (session) => {
      session.airlockInput += "x";
      return true;
    }, sid);
    const results = await Promise.all([mutate(), mutate()]);
    expect(results.filter((result) => result.duplicate)).toHaveLength(1);
    expect((await store.get(id))?.airlockInput).toBe("x");
    await pool.query("DELETE FROM processed_sms WHERE message_sid=$1", [sid]);
    await pool.query("DELETE FROM game_sessions WHERE id=$1", [id]);
  });
});
