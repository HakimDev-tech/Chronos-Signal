import type { Pool } from "pg";
import type { GameEvent, SessionStatus } from "../game-engine/types.js";

export interface PersistedSession {
  id: string;
  status: SessionStatus;
  language: "en" | "fr" | null;
  createdAt: number;
  missionStartedAt: number | null;
  deadlineAt: number | null;
  terminalReason: "timeout" | "disconnected" | "abandoned" | null;
  airlockInput: string;
  powerCoreSolved: boolean;
  navigationSolved: boolean;
  events: GameEvent[];
  timer: ReturnType<typeof setTimeout> | null;
  timerGeneration: number;
}

function decodeSession(value: unknown): PersistedSession {
  const parsed = typeof value === "string" ? JSON.parse(value) as Omit<PersistedSession, "timer" | "timerGeneration"> : value as Omit<PersistedSession, "timer" | "timerGeneration">;
  return { ...parsed, timer: null, timerGeneration: 0 };
}

function serializable(session: PersistedSession): Omit<PersistedSession, "timer" | "timerGeneration"> {
  const { timer: _timer, timerGeneration: _generation, ...state } = session;
  return state;
}

export class PostgresGameStore {
  constructor(private readonly pool: Pool) {}

  async initialize(): Promise<void> {
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS game_sessions (
        id text PRIMARY KEY,
        status text NOT NULL,
        deadline_at bigint,
        state jsonb NOT NULL,
        created_at bigint NOT NULL,
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS game_sessions_deadline_idx
        ON game_sessions (deadline_at) WHERE status IN ('puzzle_1','puzzle_2','puzzle_3');
      CREATE TABLE IF NOT EXISTS game_events (
        id bigserial PRIMARY KEY,
        session_id text NOT NULL REFERENCES game_sessions(id) ON DELETE CASCADE,
        sequence integer NOT NULL,
        event jsonb NOT NULL,
        UNIQUE (session_id, sequence)
      );
      CREATE INDEX IF NOT EXISTS game_events_session_idx ON game_events (session_id, sequence);
      CREATE TABLE IF NOT EXISTS processed_sms (
        message_sid text PRIMARY KEY,
        session_id text,
        processed_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS twilio_session_bindings (
        call_sid text PRIMARY KEY,
        session_id text NOT NULL UNIQUE,
        player_number text NOT NULL,
        twilio_number text NOT NULL,
        created_at bigint NOT NULL,
        expires_at bigint NOT NULL,
        UNIQUE (player_number, twilio_number)
      );
      CREATE INDEX IF NOT EXISTS twilio_session_bindings_expiry_idx ON twilio_session_bindings (expires_at);
      CREATE TABLE IF NOT EXISTS twilio_sms_responses (
        message_sid text PRIMARY KEY,
        response_body text NOT NULL,
        expires_at bigint NOT NULL
      );
    `);
  }

  async create(session: PersistedSession): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `INSERT INTO game_sessions (id,status,deadline_at,state,created_at) VALUES ($1,$2,$3,$4::jsonb,$5)`,
        [session.id, session.status, session.deadlineAt, JSON.stringify(serializable(session)), session.createdAt]
      );
      for (const event of session.events) {
        await client.query("INSERT INTO game_events (session_id,sequence,event) VALUES ($1,$2,$3::jsonb) ON CONFLICT DO NOTHING", [session.id, event.sequence, JSON.stringify(event)]);
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally { client.release(); }
  }

  async withSession<T>(
    sessionId: string,
    operation: (session: PersistedSession) => T,
    messageSid?: string
  ): Promise<{ found: boolean; duplicate: boolean; value: T | null; events: GameEvent[] }> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const selected = await client.query<{ state: unknown }>(
        "SELECT state FROM game_sessions WHERE id = $1 FOR UPDATE", [sessionId]
      );
      if (!selected.rowCount) {
        await client.query("COMMIT");
        return { found: false, duplicate: false, value: null, events: [] };
      }
      if (messageSid) {
        const inserted = await client.query(
          "INSERT INTO processed_sms (message_sid,session_id) VALUES ($1,$2) ON CONFLICT (message_sid) DO NOTHING RETURNING message_sid",
          [messageSid, sessionId]
        );
        if (!inserted.rowCount) {
          await client.query("COMMIT");
          return { found: true, duplicate: true, value: null, events: [] };
        }
      }
      const session = decodeSession(selected.rows[0]!.state);
      const previousEventCount = session.events.length;
      const value = operation(session);
      const committedEvents = session.events.slice(previousEventCount);
      for (const event of committedEvents) {
        await client.query("INSERT INTO game_events (session_id,sequence,event) VALUES ($1,$2,$3::jsonb) ON CONFLICT DO NOTHING", [sessionId, event.sequence, JSON.stringify(event)]);
      }
      await client.query(
        `UPDATE game_sessions SET status=$2, deadline_at=$3, state=$4::jsonb, updated_at=now() WHERE id=$1`,
        [sessionId, session.status, session.deadlineAt, JSON.stringify(serializable(session))]
      );
      await client.query("COMMIT");
      return { found: true, duplicate: false, value, events: committedEvents };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async get(sessionId: string): Promise<PersistedSession | null> {
    const result = await this.pool.query<{ state: unknown }>("SELECT state FROM game_sessions WHERE id=$1", [sessionId]);
    return result.rows[0] ? decodeSession(result.rows[0].state) : null;
  }


  async latestEventId(): Promise<number> {
    const result = await this.pool.query<{ id: string }>("SELECT COALESCE(MAX(id),0)::text AS id FROM game_events");
    return Number(result.rows[0]?.id ?? 0);
  }

  async listEventsAfter(cursor: number, limit = 500): Promise<Array<{ id: number; event: GameEvent }>> {
    const result = await this.pool.query<{ id: string; event: GameEvent }>(
      "SELECT id::text AS id,event FROM game_events WHERE id>$1 ORDER BY id LIMIT $2", [cursor, limit]
    );
    return result.rows.map((row) => ({ id: Number(row.id), event: row.event }));
  }

  async listIds(): Promise<string[]> {
    const result = await this.pool.query<{ id: string }>("SELECT id FROM game_sessions ORDER BY created_at");
    return result.rows.map((row) => row.id);
  }

  async listDueIds(now: number): Promise<string[]> {
    const result = await this.pool.query<{ id: string }>(
      "SELECT id FROM game_sessions WHERE status IN ('puzzle_1','puzzle_2','puzzle_3') AND deadline_at <= $1 ORDER BY deadline_at LIMIT 500",
      [now]
    );
    return result.rows.map((row) => row.id);
  }

  async registerBinding(input: { callSid: string; sessionId: string; playerNumber: string; twilioNumber: string; ttlMs: number }): Promise<boolean> {
    const result = await this.pool.query(
      `WITH cleanup AS (DELETE FROM twilio_session_bindings WHERE expires_at <= $1 RETURNING call_sid)
       INSERT INTO twilio_session_bindings (call_sid,session_id,player_number,twilio_number,created_at,expires_at)
       VALUES ($2,$3,$4,$5,$1,$1+$6)
       ON CONFLICT DO NOTHING RETURNING call_sid`,
      [Date.now(), input.callSid, input.sessionId, input.playerNumber, input.twilioNumber, input.ttlMs]
    );
    return Boolean(result.rowCount);
  }

  async getBinding(column: "call_sid" | "session_id" | "phone_pair", first: string, second?: string): Promise<{
    callSid: string; sessionId: string; playerNumber: string; twilioNumber: string; createdAt: number; expiresAt: number;
  } | null> {
    const sql = column === "call_sid"
      ? "SELECT * FROM twilio_session_bindings WHERE call_sid=$1 AND expires_at>$2"
      : column === "session_id"
        ? "SELECT * FROM twilio_session_bindings WHERE session_id=$1 AND expires_at>$2"
        : "SELECT * FROM twilio_session_bindings WHERE player_number=$1 AND twilio_number=$2 AND expires_at>$3";
    const values = column === "phone_pair" ? [first, second, Date.now()] : [first, Date.now()];
    const result = await this.pool.query(sql, values);
    const row = result.rows[0];
    return row ? {
      callSid: row.call_sid, sessionId: row.session_id, playerNumber: row.player_number,
      twilioNumber: row.twilio_number, createdAt: Number(row.created_at), expiresAt: Number(row.expires_at)
    } : null;
  }

  async unregisterBinding(callSid: string): Promise<void> {
    await this.pool.query("DELETE FROM twilio_session_bindings WHERE call_sid=$1", [callSid]);
  }


  async claimUnmatchedSms(messageSid: string): Promise<boolean> {
    const result = await this.pool.query(
      "INSERT INTO processed_sms (message_sid,session_id) VALUES ($1,NULL) ON CONFLICT (message_sid) DO NOTHING RETURNING message_sid",
      [messageSid]
    );
    return Boolean(result.rowCount);
  }

  async getSmsResponse(messageSid: string): Promise<string | null> {
    const result = await this.pool.query<{ response_body: string }>(
      "SELECT response_body FROM twilio_sms_responses WHERE message_sid=$1 AND expires_at>$2", [messageSid, Date.now()]
    );
    return result.rows[0]?.response_body ?? null;
  }

  async saveSmsResponse(messageSid: string, responseBody: string, ttlMs: number): Promise<void> {
    await this.pool.query(
      `INSERT INTO twilio_sms_responses (message_sid,response_body,expires_at) VALUES ($1,$2,$3)
       ON CONFLICT (message_sid) DO NOTHING`, [messageSid, responseBody, Date.now() + ttlMs]
    );
  }

  async close(): Promise<void> { await this.pool.end(); }
}


