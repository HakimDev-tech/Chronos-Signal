import type { FastifyInstance, FastifyReply } from "fastify";
import type { GameEngine } from "../game-engine/index.js";
import type { Language } from "../game-engine/types.js";
import { asTwilioForm } from "../twilio/form.js";
import type { TwilioSessionRegistryLike } from "../twilio/session-registry.js";
import type { PostgresGameStore } from "../persistence/postgres.js";
import { validateTwilioSignature } from "../twilio/signature.js";

export interface TwilioSmsWebhookOptions {
  readonly engine: GameEngine;
  readonly registry: TwilioSessionRegistryLike;
  readonly idempotencyStore?: PostgresGameStore;
  readonly authToken: string;
  readonly publicBaseUrl: string;
  readonly deduplicationTtlMs?: number;
  readonly maxDeduplicationEntries?: number;
  readonly onTelemetry?: (input: { type: string; sessionId: string | null; details: Readonly<Record<string, string | number | boolean>> }) => void;
  readonly onSmsResult?: (input: { language: Language; accepted: boolean }) => string | undefined;
}

const EMPTY_TWIML = '<?xml version="1.0" encoding="UTF-8"?><Response/>';

interface ProcessedMessage {
  readonly expiresAt: number;
  readonly responseBody: string;
}

function escapeXml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

function messageTwiml(message: string): string {
  return '<?xml version="1.0" encoding="UTF-8"?><Response><Message>' +
    escapeXml(message) + '</Message></Response>';
}

function sendTwiml(reply: FastifyReply, body: string) {
  return reply.header("content-type", "text/xml; charset=utf-8").code(200).send(body);
}

export async function registerTwilioSmsRoutes(app: FastifyInstance, options: TwilioSmsWebhookOptions): Promise<void> {
  const publicUrl = new URL(options.publicBaseUrl);
  if (
    publicUrl.protocol !== "https:" || publicUrl.pathname !== "/" ||
    publicUrl.search || publicUrl.hash || publicUrl.username || publicUrl.password
  ) throw new Error("Twilio SMS publicBaseUrl must be an HTTPS origin without path, query, or credentials.");
  if (!options.authToken.trim()) throw new Error("Twilio Auth Token is required.");

  const deduplicationTtlMs = options.deduplicationTtlMs ?? 24 * 60 * 60_000;
  const maxDeduplicationEntries = options.maxDeduplicationEntries ?? 20_000;
  if (!Number.isInteger(deduplicationTtlMs) || deduplicationTtlMs < 60_000) {
    throw new Error("SMS deduplication TTL must be at least one minute.");
  }
  if (!Number.isInteger(maxDeduplicationEntries) || maxDeduplicationEntries < 100) {
    throw new Error("SMS deduplication capacity must be at least 100 entries.");
  }

  const processed = new Map<string, ProcessedMessage>();
  const inFlight = new Map<string, Promise<string>>();

  app.post("/twilio/sms/inbound", async (request, reply) => {
    const form = asTwilioForm(request.body);
    const signature = request.headers["x-twilio-signature"];
    const requestUrl = new URL(request.url, publicUrl.origin).toString();
    const valid = validateTwilioSignature(
      options.authToken,
      typeof signature === "string" ? signature : undefined,
      requestUrl,
      form
    );
    if (!valid) return reply.code(403).send({ error: { code: "INVALID_TWILIO_SIGNATURE", message: "Forbidden" } });

    const messageSid = form.MessageSid;
    const from = form.From;
    const to = form.To;
    const body = form.Body;
    if (!messageSid || !from || !to || !/^\+[1-9]\d{7,14}$/.test(from) || !/^\+[1-9]\d{7,14}$/.test(to) || typeof body !== "string" || body.length > 1_600) {
      return reply.code(400).send({ error: { code: "INVALID_SMS_PAYLOAD", message: "Invalid request" } });
    }

    const now = Date.now();
    for (const [sid, entry] of processed) {
      if (entry.expiresAt <= now) processed.delete(sid);
    }
    const durableCached = await options.idempotencyStore?.getSmsResponse(messageSid);
    if (durableCached) return sendTwiml(reply, durableCached);
    const cached = processed.get(messageSid);
    if (cached) return sendTwiml(reply, cached.responseBody);

    const pending = inFlight.get(messageSid);
    if (pending) {
      try { return sendTwiml(reply, await pending); }
      catch { return reply.code(500).send({ error: { code: "SMS_PROCESSING_FAILED", message: "Temporary processing failure" } }); }
    }
    if (inFlight.size >= 1_000) {
      return reply.code(503).send({ error: { code: "SMS_PROCESSING_BUSY", message: "Temporary processing capacity reached" } });
    }

    const processing = (async (): Promise<string> => {
      let replyMessage: string | undefined;
      const binding = await options.registry.getByPhonePair(from, to);
      if (!binding) {
        if (options.idempotencyStore && !(await options.idempotencyStore.claimUnmatchedSms(messageSid))) return EMPTY_TWIML;
        options.onTelemetry?.({ type: "sms_inbound_unmatched", sessionId: null, details: { bodyLength: body.length } });
      } else {
        const snapshot = await options.engine.getSession(binding.sessionId);
        // The command outcome is committed in the same transaction as the game
        // mutation. Rebuild the TwiML reply from that durable outcome if the
        // process crashed before it could cache the rendered response.
        const persistedResult = await options.idempotencyStore?.getProcessedSmsResult(messageSid);
        if (persistedResult) {
          const language = persistedResult.session?.language;
          if (language) replyMessage = options.onSmsResult?.({ language, accepted: persistedResult.accepted });
        } else if (snapshot?.status === "puzzle_2") {
          // The engine is the sole validator. Wrong answers are still consumed
          // exactly once; provider retries must not duplicate domain events.
          const result = await options.engine.submitSms(binding.sessionId, body, options.idempotencyStore ? messageSid : undefined);
          if (result.reason === "duplicate_message") return EMPTY_TWIML;
          options.onTelemetry?.({
            type: result.accepted ? "sms_inbound_accepted" : "sms_inbound_rejected",
            sessionId: binding.sessionId,
            details: { bodyLength: body.length, reason: result.reason ?? "accepted" }
          });
          const language = result.session?.language ?? snapshot.language;
          if (language) replyMessage = options.onSmsResult?.({ language, accepted: result.accepted });
        } else {
          if (options.idempotencyStore && !(await options.idempotencyStore.claimUnmatchedSms(messageSid))) return EMPTY_TWIML;
          options.onTelemetry?.({
            type: "sms_inbound_ignored", sessionId: binding.sessionId,
            details: { status: snapshot?.status ?? "missing_session" }
          });
        }
      }

      const responseBody = replyMessage ? messageTwiml(replyMessage) : EMPTY_TWIML;
      if (options.idempotencyStore) await options.idempotencyStore.saveSmsResponse(messageSid, responseBody, deduplicationTtlMs);
      processed.set(messageSid, { expiresAt: Date.now() + deduplicationTtlMs, responseBody });
      while (processed.size > maxDeduplicationEntries) {
        const oldest = processed.keys().next().value;
        if (oldest === undefined) break;
        processed.delete(oldest);
      }
      return responseBody;
    })();

    inFlight.set(messageSid, processing);
    try {
      return sendTwiml(reply, await processing);
    } catch (error) {
      app.log.error({ err: error }, "Inbound Twilio SMS processing failed");
      return reply.code(500).send({ error: { code: "SMS_PROCESSING_FAILED", message: "Temporary processing failure" } });
    } finally {
      inFlight.delete(messageSid);
    }
  });
}
