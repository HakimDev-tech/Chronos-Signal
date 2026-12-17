# Twilio Voice — ConversationRelay adapter

## Scope

This module is the transport boundary between Twilio Programmable Voice / ConversationRelay and Chronos Signal. It does not import Twilio SDK types into the Game Engine and does not grant the model authority over game state.

The adapter is registered explicitly with buildApp({ voice }). The API does not expose Twilio endpoints unless the application supplies a configured GameEngine and Twilio credentials/URLs.

## Routes

- POST /twilio/voice: validates the signed Twilio form webhook, creates a game session, and returns ConversationRelay TwiML.
- GET /twilio/voice/stream: validates the X-Twilio-Signature WebSocket handshake and handles ConversationRelay JSON messages.
- POST /twilio/voice/complete: validates the signed Connect action callback and closes the correlated session.

The public base URL is explicit configuration. Do not build the signature-validation URL from the incoming Host header or an untrusted forwarded header. Configure the exact externally visible HTTPS URL in Twilio and the application.

## Protocol behavior

- TwiML enables DTMF detection, caller interruption, preemptible speech, and ConversationRelay application reconnect. It declares English and French language profiles using Twilio's documented ElevenLabs defaults.
- DTMF language selection sends a ConversationRelay language-switch message so both STT and TTS move to the selected language.
- The internal game session ID is passed through a Parameter and recovered from setup.customParameters.
- callSid is retained as a provider correlation key, not used as an authorization token.
- prompt messages are forwarded only when last is not false. Partial transcript messages are ignored until a final turn is received.
- dtmf accepts only one key from 0-9, * and #. During created, keys 1 and 2 select English and French. During puzzle_1, keys are passed to the Game Engine.
- interrupt is surfaced to an optional callback so a future dialogue provider can discard interrupted output from its turn history.
- Reconnect setup messages reuse the session ID parameter. The WebSocket close event does not immediately mark the game as disconnected because Twilio may reconnect the same call. The signed Connect action callback is the terminal call signal.

## Security

The adapter validates Twilio's legacy X-Twilio-Signature HMAC-SHA1 signature using the exact configured public URL and all received form parameters. HTTP callbacks are validated against the configured HTTPS origin; the WebSocket handshake is validated against the exact WSS URL (including its WSS scheme). The comparison is constant-time. A missing or invalid signature fails closed.

Twilio also documents shared-key signing with HMAC-SHA256. This adapter currently implements the legacy Auth Token HMAC-SHA1 scheme only. If shared-key signing is enabled for the account, extend the validator before enabling the integration.

Do not log caller numbers, raw transcripts, or raw message bodies. Keep the Auth Token in a secret manager/environment variable.

## Integration boundary

The adapter accepts an existing GameEngine. It does not construct production puzzle rules. This is intentional: accepted puzzle content remains injected configuration and must not be replaced with fixture answers.

The optional onLanguageSelected, onPrompt, and onInterrupt callbacks are integration seams for the dialogue layer. Phase 4 will connect Gemini. Until then, the adapter can receive/normalize the voice protocol and apply language/DTMF inputs, but it does not synthesize Elias dialogue.

## Local integration

Construct the engine with final server-owned rules, then pass it to buildApp({ voice: { ... } }) with:

- authToken: Twilio Auth Token (or a compatible secret for the supported signature scheme).
- publicBaseUrl: exact public HTTPS origin.
- websocketUrl: public WSS endpoint.

The Twilio number/TwiML App Voice URL must target POST /twilio/voice. The endpoint must be reachable over HTTPS/WSS. ConversationRelay must be enabled for the Twilio account under Voice privacy/security settings.
