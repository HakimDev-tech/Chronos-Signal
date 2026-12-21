import type { FastifyInstance } from "fastify";
import type { GameEngine } from "../game-engine/index.js";
import { createConversationRelayTwiML, languageCode, languageFromSelectionDigit, parseRelayMessage, type RelayTextMessage } from "../twilio/conversation-relay.js";
import { validateTwilioSignature } from "../twilio/signature.js";
import { asTwilioForm } from "../twilio/form.js";
import type { TwilioSessionRegistryLike } from "../twilio/session-registry.js";

export interface TwilioVoiceOptions {
  readonly engine: GameEngine;
  readonly authToken: string;
  readonly publicBaseUrl: string;
  readonly websocketUrl: string;
  readonly onPrompt?: (input: { sessionId: string; callSid: string; text: string; language: string | undefined; sendText: (token: string, last?: boolean) => void }) => void | Promise<void>;
  readonly onInterrupt?: (input: { sessionId: string; callSid: string; utterance: string | undefined; durationMs: number | undefined }) => void | Promise<void>;
  readonly onLanguageSelected?: (input: { sessionId: string; callSid: string; language: "en" | "fr"; sendText: (token: string, last?: boolean) => void }) => void | Promise<void>;
  readonly onDtmfInput?: (input: { sessionId: string; callSid: string; digit: string; language: "en" | "fr"; sendText: (token: string, last?: boolean) => void }) => void | Promise<void>;
  readonly onSessionConnected?: (input: { sessionId: string; callSid: string }) => void | Promise<void>;
  readonly onSessionEnded?: (input: { sessionId: string; callSid: string }) => void | Promise<void>;
  readonly onPuzzleOneSolved?: (input: { sessionId: string; callSid: string; language: "en" | "fr"; sendText: (token: string, last?: boolean) => void }) => void | Promise<void>;
}

interface ActiveRelay { readonly sessionId: string; readonly callSid: string; readonly generation: number; }

export function isCurrentRelay(active: ActiveRelay, current: ActiveRelay | undefined): boolean {
  return current?.callSid === active.callSid && current.sessionId === active.sessionId && current.generation === active.generation;
}

export function attachRelayDisconnectHandlers(
  register: (event: "close" | "error", listener: () => void) => unknown,
  onDisconnect: () => void
): void {
  register("close", onDisconnect);
  register("error", onDisconnect);
}

function publicRequestUrl(base: string, requestUrl: string): string {
  return new URL(requestUrl, base).toString();
}

export async function registerTwilioVoiceRoutes(app: FastifyInstance, options: TwilioVoiceOptions, registry: TwilioSessionRegistryLike): Promise<void> {
  const publicUrl = new URL(options.publicBaseUrl);
  const websocketUrl = new URL(options.websocketUrl);
  if (publicUrl.protocol !== "https:" || publicUrl.pathname !== "/" || publicUrl.search || publicUrl.hash || publicUrl.username || publicUrl.password) {
    throw new Error("Twilio publicBaseUrl must be an HTTPS origin without path, query, or credentials.");
  }
  if (websocketUrl.protocol !== "wss:" || websocketUrl.username || websocketUrl.password) {
    throw new Error("Twilio websocketUrl must be a WSS URL without embedded credentials.");
  }
  if (!options.authToken.trim()) throw new Error("Twilio Auth Token is required.");

  const activeCalls = new Map<string, ActiveRelay>();
  let relayGeneration = 0;
  const baseUrl = publicUrl.origin;

  const verify = (request: { url: string; headers: { [key: string]: unknown } }, parameters: Record<string, string> = {}): boolean => {
    const signature = request.headers["x-twilio-signature"];
    return validateTwilioSignature(options.authToken, typeof signature === "string" ? signature : undefined, publicRequestUrl(baseUrl, request.url), parameters);
  };

  app.post("/twilio/voice", async (request, reply) => {
    const form = asTwilioForm(request.body);
    if (!verify(request, form)) return reply.code(403).send({ error: { code: "INVALID_TWILIO_SIGNATURE", message: "Forbidden" } });
    const callSid = form.CallSid;
    const playerNumber = form.From;
    const twilioNumber = form.To;
    if (!callSid || !playerNumber || !twilioNumber) {
      return reply.code(400).send({ error: { code: "INVALID_TWILIO_CALL", message: "Missing call correlation fields" } });
    }

    let binding = await registry.getByCallSid(callSid);
    if (binding && (binding.playerNumber !== playerNumber || binding.twilioNumber !== twilioNumber)) {
      return reply.code(409).send({ error: { code: "CALL_CORRELATION_CONFLICT", message: "Call already registered" } });
    }
    if (!binding) {
      const session = await options.engine.createSession();
      const registered = await registry.register({
        callSid, sessionId: session.id, playerNumber, twilioNumber
      });
      if (!registered) {
        await options.engine.closeSession(session.id);
        return reply.code(409).send({ error: { code: "ACTIVE_CALL_EXISTS", message: "An active mission already exists for this phone pair" } });
      }
      binding = await registry.getByCallSid(callSid);
    }
    if (!binding) return reply.code(500).send({ error: { code: "SESSION_REGISTRATION_FAILED", message: "Unable to register call" } });

    const xml = createConversationRelayTwiML({
      websocketUrl: options.websocketUrl,
      completionUrl: baseUrl + "/twilio/voice/complete",
      sessionId: binding.sessionId
    });
    return reply.header("content-type", "text/xml; charset=utf-8").code(200).send(xml);
  });

  app.post("/twilio/voice/complete", async (request, reply) => {
    const form = asTwilioForm(request.body);
    if (!verify(request, form)) return reply.code(403).send({ error: { code: "INVALID_TWILIO_SIGNATURE", message: "Forbidden" } });
    const callSid = form.CallSid;
    if (callSid) {
      const active = activeCalls.get(callSid) ?? await registry.getByCallSid(callSid);
      if (active) {
        await options.engine.disconnect(active.sessionId);
        activeCalls.delete(callSid);
        await registry.unregister(callSid);
        await options.onSessionEnded?.({ sessionId: active.sessionId, callSid: active.callSid });
      }
    }
    return reply.code(204).send();
  });

  app.get("/twilio/voice/stream", {
    websocket: true,
    // Reject spoofed upgrades at the HTTP layer before Twilio receives a 101.
    preValidation: async (request, reply) => {
      const signature = request.headers["x-twilio-signature"];
      const websocketRequestUrl = new URL(request.url, options.websocketUrl).toString();
      const valid = validateTwilioSignature(
        options.authToken,
        typeof signature === "string" ? signature : undefined,
        websocketRequestUrl
      );
      if (!valid) return reply.code(403).send({ error: { code: "INVALID_TWILIO_SIGNATURE", message: "Forbidden" } });
    }
  }, (socket, request) => {
    const socketGeneration = ++relayGeneration;
    let active: ActiveRelay | undefined;
    let initialized = false;

    const sendText = (token: string, last = true): void => {
      if (!token.trim() || socket.readyState !== 1) return;
      const message: RelayTextMessage = { type: "text", token, last, interruptible: true, preemptible: true };
      socket.send(JSON.stringify(message));
    };

    let messageChain: Promise<void> = Promise.resolve();
    // ConversationRelay may reconnect after a transient network loss. Abort any
    // in-flight model generation tied to this socket, but preserve the GameEngine
    // session and dialogue history so the replacement socket can resume safely.
    let disconnectHandled = false;
    const interruptPendingSpeech = (): void => {
      if (disconnectHandled || !initialized || !active) return;
      disconnectHandled = true;
      // A reconnect can replace this call socket before the old close event arrives.
      // The old socket must not abort the dialogue generation owned by its replacement.
      if (!isCurrentRelay(active, activeCalls.get(active.callSid))) return;
      activeCalls.delete(active.callSid);
      void Promise.resolve(options.onInterrupt?.({
        sessionId: active.sessionId,
        callSid: active.callSid,
        utterance: undefined,
        durationMs: undefined
      })).catch((error: unknown) => app.log.warn({ err: error }, "ConversationRelay disconnect callback failed"));
    };
    attachRelayDisconnectHandlers((event, listener) => socket.on(event, listener), interruptPendingSpeech);

    socket.on("message", (data: Buffer | ArrayBuffer | Buffer[]) => {
      const raw = Array.isArray(data) ? Buffer.concat(data).toString("utf8") : Buffer.isBuffer(data) ? data.toString("utf8") : Buffer.from(data).toString("utf8");
      const message = parseRelayMessage(raw);
      if (!message) { socket.close(1007, "Malformed ConversationRelay message"); return; }

      // Interrupts must bypass the serialized generation chain so an in-flight
      // Gemini request can be aborted while the current prompt is still pending.
      if (message.type === "interrupt") {
        // Interrupt events bypass messageChain intentionally, so they must
        // perform the same socket-ownership check synchronously. Otherwise a
        // superseded socket can still abort speech generated for its reconnect.
        if (initialized && active && isCurrentRelay(active, activeCalls.get(active.callSid))) {
          void Promise.resolve(options.onInterrupt?.({
            sessionId: active.sessionId, callSid: active.callSid,
            utterance: message.utteranceUntilInterrupt, durationMs: message.durationUntilInterruptMs
          })).catch((error: unknown) => app.log.warn({ err: error }, "ConversationRelay interrupt callback failed"));
        }
        return;
      }

      messageChain = messageChain.then(async () => {
        if (message.type === "setup") {
          const snapshot = await options.engine.getSession(message.sessionId);
          const binding = await registry.getByCallSid(message.callSid);
          if (!snapshot || !binding || binding.sessionId !== message.sessionId || (initialized && active?.sessionId !== message.sessionId) || (active && active.callSid !== message.callSid)) {
            socket.close(1008, "Unknown or mismatched game session");
            return;
          }
          const current = activeCalls.get(message.callSid);
          // A delayed setup from an older socket must never replace a newer
          // reconnect that was accepted later by this API instance.
          if (current && current.generation > socketGeneration) {
            socket.close(1000, "Superseded relay connection");
            return;
          }
          const firstSetup = !initialized;
          active = { sessionId: message.sessionId, callSid: message.callSid, generation: socketGeneration };
          activeCalls.set(message.callSid, active);
          initialized = true;
          if (firstSetup) await options.onSessionConnected?.(active);
          return;
        }
        if (!initialized || !active) { socket.close(1008, "Setup message required"); return; }
        // Once a reconnect replaces this socket, ignore every late prompt/DTMF
        // event from the old connection, not only its eventual close callback.
        if (!isCurrentRelay(active, activeCalls.get(active.callSid))) {
          socket.close(1000, "Relay connection superseded");
          return;
        }

        if (message.type === "dtmf") {
          const snapshot = await options.engine.getSession(active.sessionId);
          if (!snapshot) { socket.close(1008, "Game session no longer exists"); return; }
          if (snapshot.status === "created") {
            const language = languageFromSelectionDigit(message.digit);
            if (language) {
              const result = await options.engine.selectLanguage(active.sessionId, language);
              if (result.accepted) {
                const code = languageCode(language);
                socket.send(JSON.stringify({ type: "language", ttsLanguage: code, transcriptionLanguage: code }));
                await options.onLanguageSelected?.({ sessionId: active.sessionId, callSid: active.callSid, language, sendText });
              }
            }
          } else if (snapshot.status === "puzzle_1") {
            const result = await options.engine.submitDtmf(active.sessionId, message.digit);
            if (result.accepted && result.session?.status === "puzzle_2" && result.session.language) {
              await options.onPuzzleOneSolved?.({
                sessionId: active.sessionId, callSid: active.callSid,
                language: result.session.language, sendText
              });
            } else if (
              result.accepted &&
              result.session?.status === "puzzle_1" &&
              result.session.language &&
              result.session.progress.airlockInput.length === 0
            ) {
              await options.onDtmfInput?.({
                sessionId: active.sessionId,
                callSid: active.callSid,
                digit: message.digit,
                language: result.session.language,
                sendText
              });
            }
          }
          return;
        }

        if (message.type === "prompt" && message.last !== false) {
          await options.onPrompt?.({ sessionId: active.sessionId, callSid: active.callSid, text: message.voicePrompt, language: message.lang, sendText });
        }
      }).catch((error: unknown) => {
        app.log.error({ err: error }, "ConversationRelay message processing failed");
        if (socket.readyState === 1) socket.close(1011, "Internal server error");
      });
    });
  });
}
