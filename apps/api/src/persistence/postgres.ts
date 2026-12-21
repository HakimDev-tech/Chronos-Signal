import type { Pool } from "pg";
import type { GameCommandResult, GameEvent, SessionStatus } from "../game-engine/types.js";

const PROCESSED_SMS_TTL_MS = 24 * 60 * 60_000;
const EVENT_WRITER_LOCK = [1_128_813_135, 1_397_703_987] as const;
const SCHEMA_INITIALIZATION_LOCK = [1_128_813_135, 1_397_703_986] as const;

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
    const schemaSql = `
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
        processed_at timestamptz NOT NULL DEFAULT now(),
        expires_at bigint NOT NULL,
        result jsonb
      );
      ALTER TABLE processed_sms ADD COLUMN IF NOT EXISTS expires_at bigint;
      ALTER TABLE processed_sms ADD COLUMN IF NOT EXISTS result jsonb;
      UPDATE processed_sms
        SET expires_at = (extract(epoch FROM processed_at) * 1000)::bigint + 86400000
        WHERE expires_at IS NULL;
      ALTER TABLE processed_sms ALTER COLUMN expires_at SET NOT NULL;
      CREATE INDEX IF NOT EXISTS processed_sms_expiry_idx ON processed_sms (expires_at);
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
      CREATE TABLE IF NOT EXISTS dashboard_tickets (
        ticket_hash text PRIMARY KEY,
        expires_at bigint NOT NULL
      );
      CREATE INDEX IF NOT EXISTS dashboard_tickets_expiry_idx ON dashboard_tickets (expires_at);
    `;

    // Avoid replaying DDL on every API/test-store initialization. DDL takes
    // relation locks that can deadlock with live session writes even when the
    // bootstrap advisory lock itself is correctly serialized.
    const schemaReadySql = `
      SELECT
        to_regclass('public.game_sessions') IS NOT NULL
        AND to_regclass('public.game_events') IS NOT NULL
        AND to_regclass('public.processed_sms') IS NOT NULL
        AND to_regclass('public.twilio_session_bindings') IS NOT NULL
        AND to_regclass('public.twilio_sms_responses') IS NOT NULL
        AND to_regclass('public.dashboard_tickets') IS NOT NULL
        AND EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid=to_regclass('public.processed_sms') AND attname='expires_at' AND NOT attisdropped)
        AND EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid=to_regclass('public.processed_sms') AND attname='result' AND NOT attisdropped)
      AS ready
    `;
    const existingSchema = await this.pool.query<{ ready: boolean }>(schemaReadySql);
    if (existingSchema.rows[0]?.ready) return;

    // Serialize competing bootstraps, then retry the whole transaction if a
    // live writer causes a PostgreSQL DDL lock deadlock. Retrying is safe:
    // every statement is idempotent and the transaction rolls back atomically.
    const maxAttempts = 4;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      const client = await this.pool.connect();
      try {
        await client.query("BEGIN");
        await client.query("SELECT pg_advisory_xact_lock($1, $2)", [...SCHEMA_INITIALIZATION_LOCK]);
        // Another initializer may have completed while this one waited.
        // Recheck under the advisory lock before taking any DDL relation locks.
        const ready = await client.query<{ ready: boolean }>(schemaReadySql);
        if (ready.rows[0]?.ready) {
          await client.query("COMMIT");
          return;
        }
        await client.query(schemaSql);
        await client.query("COMMIT");
        return;
      } catch (error) {
        await client.query("ROLLBACK").catch(() => undefined);
        const code = error && typeof error === "object" && "code" in error
          ? String((error as { code?: unknown }).code)
          : "";
        if (!["40P01", "40001", "55P03"].includes(code) || attempt === maxAttempts) throw error;
      } finally {
        client.release();
      }
      await new Promise((resolve) => setTimeout(resolve, 25 * 2 ** (attempt - 1)));
    }
  }

  async create(session: PersistedSession): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `INSERT INTO game_sessions (id,status,deadline_at,state,created_at) VALUES ($1,$2,$3,$4::jsonb,$5)`,
        [session.id, session.status, session.deadlineAt, JSON.stringify(serializable(session)), session.createdAt]
      );
      if (session.events.length > 0) {
        // Sequence values are allocated before commit. Serialize event-writing
        // transactions so a later committed ID can never leapfrog an earlier
        // still-uncommitted ID and make polling cursors skip an event.
        await client.query("SELECT pg_advisory_xact_lock($1, $2)", [...EVENT_WRITER_LOCK]);
      }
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
    const maxAttempts = 4;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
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
            "INSERT INTO processed_sms (message_sid,session_id,expires_at) VALUES ($1,$2,$3) ON CONFLICT (message_sid) DO NOTHING RETURNING message_sid",
            [messageSid, sessionId, Date.now() + PROCESSED_SMS_TTL_MS]
          );
          if (!inserted.rowCount) {
            const previous = await client.query<{ result: unknown }>(
              "SELECT result FROM processed_sms WHERE message_sid=$1 AND session_id=$2",
              [messageSid, sessionId]
            );
            const stored = previous.rows[0]?.result;
            const value = stored === null || stored === undefined
              ? null
              : (typeof stored === "string" ? JSON.parse(stored) : stored) as T;
            await client.query("COMMIT");
            return { found: true, duplicate: true, value, events: [] };
          }
        }
        const session = decodeSession(selected.rows[0]!.state);
        const previousEventCount = session.events.length;
        const value = operation(session);
        const committedEvents = session.events.slice(previousEventCount);
        if (committedEvents.length > 0) {
          // Keep the global bigserial event ID order consistent with commit order.
          await client.query("SELECT pg_advisory_xact_lock($1, $2)", [...EVENT_WRITER_LOCK]);
        }
        for (const event of committedEvents) {
          await client.query("INSERT INTO game_events (session_id,sequence,event) VALUES ($1,$2,$3::jsonb) ON CONFLICT DO NOTHING", [sessionId, event.sequence, JSON.stringify(event)]);
        }
        await client.query(
          `UPDATE game_sessions SET status=$2, deadline_at=$3, state=$4::jsonb, updated_at=now() WHERE id=$1`,
          [sessionId, session.status, session.deadlineAt, JSON.stringify(serializable(session))]
        );
        if (messageSid) {
          await client.query(
            "UPDATE processed_sms SET result=$2::jsonb WHERE message_sid=$1 AND session_id=$3",
            [messageSid, JSON.stringify(value), sessionId]
          );
        }
        await client.query("COMMIT");
        return { found: true, duplicate: false, value, events: committedEvents };
      } catch (error) {
        await client.query("ROLLBACK").catch(() => undefined);
        const code = error && typeof error === "object" && "code" in error
          ? String((error as { code?: unknown }).code)
          : "";
        if (!["40P01", "40001", "55P03"].includes(code) || attempt === maxAttempts) throw error;
      } finally {
        client.release();
      }
      await new Promise((resolve) => setTimeout(resolve, 25 * 2 ** (attempt - 1)));
    }
    throw new Error("PostgreSQL session transaction exhausted retry attempts.");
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
      "INSERT INTO processed_sms (message_sid,session_id,expires_at) VALUES ($1,NULL,$2) ON CONFLICT (message_sid) DO NOTHING RETURNING message_sid",
      [messageSid, Date.now() + PROCESSED_SMS_TTL_MS]
    );
    return Boolean(result.rowCount);
  }

  async getProcessedSmsResult(messageSid: string): Promise<GameCommandResult | null> {
    const result = await this.pool.query<{ result: unknown }>(
      "SELECT result FROM processed_sms WHERE message_sid=$1 AND expires_at>$2 AND result IS NOT NULL",
      [messageSid, Date.now()]
    );
    const value = result.rows[0]?.result;
    if (value === undefined || value === null) return null;
    return (typeof value === "string" ? JSON.parse(value) : value) as GameCommandResult;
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

  async createDashboardTicket(ticketHash: string, expiresAt: number): Promise<void> {
    await this.pool.query(
      "INSERT INTO dashboard_tickets (ticket_hash,expires_at) VALUES ($1,$2)",
      [ticketHash, expiresAt]
    );
  }

  async consumeDashboardTicket(ticketHash: string, now = Date.now()): Promise<boolean> {
    const result = await this.pool.query(
      "DELETE FROM dashboard_tickets WHERE ticket_hash=$1 AND expires_at>$2 RETURNING ticket_hash",
      [ticketHash, now]
    );
    return Boolean(result.rowCount);
  }

  async pruneExpiredRecords(now = Date.now(), batchSize = 1_000): Promise<{
    processedSms: number;
    smsResponses: number;
    sessionBindings: number;
    dashboardTickets: number;
  }> {
    if (!Number.isSafeInteger(now) || now < 0) throw new Error("Prune timestamp must be a non-negative safe integer.");
    if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 10_000) {
      throw new Error("Prune batch size must be between 1 and 10000.");
    }
    const deleteBatch = async (table: "processed_sms" | "twilio_sms_responses" | "twilio_session_bindings" | "dashboard_tickets"): Promise<number> => {
      const result = await this.pool.query(
        `WITH expired AS (
          SELECT ctid FROM ${table} WHERE expires_at <= $1 LIMIT $2
        )
        DELETE FROM ${table} AS target USING expired
        WHERE target.ctid = expired.ctid`,
        [now, batchSize]
      );
      return result.rowCount ?? 0;
    };
    const [processedSms, smsResponses, sessionBindings, dashboardTickets] = await Promise.all([
      deleteBatch("processed_sms"),
      deleteBatch("twilio_sms_responses"),
      deleteBatch("twilio_session_bindings"),
      deleteBatch("dashboard_tickets")
    ]);
    return { processedSms, smsResponses, sessionBindings, dashboardTickets };
  }

  async close(): Promise<void> { await this.pool.end(); }
}


