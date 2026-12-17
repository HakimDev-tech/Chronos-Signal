# Dashboard telemetry

## Data flow

The dashboard is a read-only projection of the Game Engine and provider adapters. It does not create, mutate, or validate a game session.

- GameEngine exposes isolated event subscriptions. Observer failures cannot change a command result.
- DashboardTelemetryHub keeps the latest 500 telemetry events in process memory and broadcasts domain events plus refreshed session snapshots.
- A one-second server heartbeat sends the authoritative remaining mission time for every session.
- The shared wire contract lives in packages/contracts.
- The React dashboard consumes snapshots, session updates, events, and heartbeats. It does not inject sample sessions or fake metrics.

The hub sanitizes event detail keys containing phone, body, token, secret, transcript, CallSid, MessageSid, or number. Raw SMS bodies, phone numbers, call SIDs, provider credentials, and voice transcripts are not exposed to the browser. Gemini telemetry records only request duration, input/output length, and event type.

## Authentication and transport

1. The operator enters the shared DASHBOARD_ACCESS_TOKEN in the dashboard UI.
2. The browser calls POST /dashboard/session with an Authorization: Bearer header over HTTPS.
3. The API compares the token in constant time and rate-limits authentication attempts to 10 per minute per IP.
4. The API returns a cryptographically random, single-use WebSocket ticket with a 30-second lifetime.
5. The browser opens WSS /dashboard/stream and sends the ticket in the WebSocket subprotocol header, not in the URL.
6. The server consumes the ticket once and starts a read-only stream. Client messages close the socket.

The shared access token must contain at least 32 characters. It is held in browser memory only and is not written to localStorage or sessionStorage. Tickets are one-time and short-lived. The WebSocket is read-only.

The dashboard is intended to be served from the same origin as the API. The Vite development server proxies /dashboard HTTP and WebSocket requests to localhost:3000.

## Telemetry events

The hub receives:
- Game Engine events: session creation, language selection, mission start, DTMF input, SMS receipt, puzzle completion, navigation, win/loss/close.
- Voice lifecycle: connected and disconnected.
- SMS lifecycle: outbound started/sent/failed and inbound accepted/rejected/ignored/unmatched.
- Gemini lifecycle: request started/completed/failed/interrupted, with durationMs and character lengths only.

To include Gemini latency, create a hub externally and pass its bound publish method to GeminiDialogue, then pass the same hub to buildApp:

~~~ts
const telemetry = new DashboardTelemetryHub(engine);
const dialogue = new GeminiDialogue({
  apiKey: environment.GEMINI_API_KEY,
  model: environment.GEMINI_MODEL,
  timeoutMs: environment.GEMINI_TIMEOUT_MS,
  onTelemetry: telemetry.publish.bind(telemetry)
});
const geminiHandlers = createGeminiVoiceHandlers({ engine, dialogue });

const app = await buildApp({
  voice: { engine, authToken, publicBaseUrl, websocketUrl, ...geminiHandlers },
  sms: { engine, accountSid, authToken, publicBaseUrl, fromNumber, puzzleClue },
  dashboard: { engine, accessToken: environment.DASHBOARD_ACCESS_TOKEN, telemetry }
});
~~~

If no external hub is supplied, buildApp creates and owns one. Game, voice, and SMS telemetry still work; Gemini latency samples require the shared external hub configuration above.

## Runtime constraints

The hub, ticket store, event buffer, and game sessions are process-local. The current implementation is for one API replica and does not provide cross-instance fan-out, durable event history, or recovery after process restart. A multi-replica deployment requires shared session storage and a pub/sub transport before scaling horizontally.

No sample data is fabricated. With no active or historical sessions, the UI displays an explicit empty state. Network loss triggers bounded exponential reconnect attempts; the browser requests a new ticket for each reconnect.

## Validation

Automated tests cover engine subscriptions, telemetry sanitization and retention, heartbeat snapshots, ticket single-use/expiry, token authorization, rate limiting configuration, and dashboard builds. The browser UI and WebSocket handshake still require a deployed same-origin environment and a real operator token for end-to-end verification.
