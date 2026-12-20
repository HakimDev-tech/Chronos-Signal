# Chronos Signal — System Architecture

**Status:** Phase 0 baseline  
**Scope:** MVP for the Twilio Voice AI Hackathon  
**Architecture rule:** game authority remains in the backend.

## 1. System context

A player interacts through a phone call. Twilio handles call and SMS transport. ConversationRelay connects voice interaction to the backend. The backend coordinates the game engine, AI dialogue service, messaging adapter, and telemetry. The dashboard consumes telemetry and displays the current mission state.

~~~mermaid
flowchart TD
  Player[Player phone]
  TwilioVoice[Twilio Voice]
  Relay[ConversationRelay]
  TwilioSMS[Twilio Messaging]
  API[Fastify API]
  Game[Game Engine]
  AI[Gemini Adapter]
  SMS[SMS Adapter]
  Telemetry[Telemetry Service]
  Dashboard[React Dashboard]

  Player --> TwilioVoice --> Relay
  Relay <--> API
  Player <--> TwilioSMS
  TwilioSMS <--> SMS
  SMS <--> API
  API --> Game
  API <--> AI
  Game --> Telemetry
  API --> Telemetry
  Telemetry --> Dashboard
~~~

## 2. Runtime boundaries

### Backend API
- HTTP endpoints for Twilio webhooks and health checks.
- WebSocket endpoint for ConversationRelay, following the provider's documented protocol.
- WebSocket endpoint for authenticated dashboard telemetry.
- Session lifecycle and provider-event normalization.
- Request validation, signature verification, structured logging, and error handling.

HTTP handlers remain thin. They validate and translate transport input, then call application services.

### Game Engine
- Owns authoritative session state.
- Enforces legal state transitions.
- Owns puzzle definitions and answer validation.
- Starts and ends the 165-second mission timer.
- Determines win, loss, and terminal outcomes.
- Emits domain events after accepted state changes.

The engine must not depend on Twilio SDK types, Gemini SDK types, or UI components.

### AI Dialogue Service
- Generates Elias's spoken dialogue in the selected session language.
- Receives a minimal, current game-context snapshot.
- Has no tools and cannot invoke game actions. Player speech is normalized by the voice adapter and submitted to the deterministic Game Engine.

The model cannot set or extend the timer, validate puzzle answers, mutate session state, or declare a win/loss. Every proposed action is validated and executed by backend application logic.

The Gemini model identifier is configuration, not a hard-coded architectural assumption. The exact model and API behavior must be checked against current provider documentation during Phase 4.

### Twilio adapters
Separate adapters encapsulate voice/ConversationRelay event handling, DTMF normalization, outbound SMS, and inbound SMS webhooks. Provider payloads are converted into internal application events at the boundary. Twilio payload shapes must not leak into the Game Engine.

### Telemetry and dashboard
The backend publishes structured domain and operational events. The dashboard is a read-only projection of those events and the current session snapshot.

The dashboard cannot decide puzzle outcomes, adjust oxygen time, advance mission state, or simulate production telemetry. Dashboard access must be restricted before exposing real session data publicly.

## 3. Session lifecycle

Initial state model:

~~~text
CREATED
  -> LANGUAGE_SELECTION
  -> BRIEFING
  -> PUZZLE_1
  -> PUZZLE_2
  -> PUZZLE_3
  -> WON | LOST
  -> CLOSED
~~~

The exact transition graph and failure paths are specified and tested in Phase 2.

The mission timer begins at the explicit transition from briefing into active gameplay. Language selection and pre-game briefing do not consume the 165-second puzzle window. The timer cannot be reset by reconnects, model output, DTMF input, or SMS input.

Sessions are isolated by an internal session ID and associated provider identifiers. A call identifier is a correlation key, not an authorization mechanism.

## 4. Time model

- Store an authoritative server-side start timestamp and deadline.
- Compute remaining time as max(0, deadline minus current server time).
- Never decrement a counter as the source of truth.
- A scheduler may trigger expiry handling, but deadline calculation remains authoritative.
- Re-check the deadline when processing every gameplay action so late input cannot win due to scheduler delay.
- Serialize event processing per session to avoid races between DTMF, SMS, AI tool requests, and timeout events.

## 5. Puzzle interaction model

| Puzzle | Player interaction | Authority |
|---|---|---|
| 1 — Airlock | DTMF keypad sequence | Game Engine |
| 2 — Power Core | SMS clue and response | Game Engine |
| 3 — Navigation | Voice-guided decision and/or keypad input | Game Engine |

Puzzle content, accepted answers, hints, retry rules, and transitions are defined in Phase 2. The AI may explain clues but cannot alter accepted-answer rules.

## 6. Data and persistence baseline

The production runtime uses PostgreSQL as the durable session and event store. State-changing commands lock the session row, apply the deterministic domain operation, and persist the updated snapshot and emitted events in one transaction. The absolute mission deadline is persisted and reconciled by the runtime, so process restarts do not reset the 165-second timer. Twilio call bindings, processed SMS identifiers, and cached webhook responses are also persisted to preserve correlation and idempotency across restarts and replicas.

The in-memory store and registry remain available for isolated unit and adapter tests. Production Twilio integrations require DATABASE_URL; the server refuses to start the complete mission without it. PostgreSQL is a runtime dependency, not a reason to make the game engine depend on SQL.

No credentials belong in source control. Phone numbers and message contents must be excluded or redacted from routine logs.

## 7. Security requirements

- Verify Twilio webhook signatures using the official Twilio SDK validator and the exact externally visible HTTPS URL; never derive the validation host from untrusted proxy headers.
- Validate inbound payloads at the transport boundary.
- Treat inbound SMS as untrusted input.
- Correlate inbound messages to active sessions without relying only on sender phone number.
- Deduplicate provider retries using provider message/event identifiers where available.
- Keep Gemini and Twilio credentials server-side.
- Authenticate dashboard telemetry and avoid exposing phone numbers or raw message content.
- Apply bounded timeouts and error handling to external API calls.

Exact signature-validation and ConversationRelay requirements will be verified against current Twilio documentation during integration.

## 8. Reliability and observability

Record structured events for session lifecycle, state transitions, puzzle validation, DTMF, SMS, AI request lifecycle, WebSocket lifecycle, timer expiry, and terminal outcomes.

Measure latency by stage. Do not label model generation time as end-to-end voice latency.

## 9. Deployment topology

Production target:
- A long-running Node.js API process with public HTTPS and WSS ingress; the selected host must support WebSocket upgrades and must not suspend active mission connections because of idle HTTP traffic.
- The built React dashboard and API are served from the same origin by the packaged container.
- Managed PostgreSQL provides durable sessions, ordered domain events, Twilio call correlation, and SMS idempotency. The database should be in the same or a nearby region and use TLS, backups, and appropriate connection limits.
- Twilio webhooks point to the public HTTPS origin; ConversationRelay connects to the corresponding WSS endpoint.
- The runtime supports shared PostgreSQL-backed state across API replicas, but production replica count and connection pooling must be load-tested before scaling.
- Hosting provider selection is deliberately independent of the application architecture. Evaluate WebSocket support, process lifetime, region/latency, database networking, observability, deployment rollback, and total cost.

## 10. Explicit non-goals for the MVP

Multi-region deployment, multi-replica active-session coordination, user accounts, persistent player profiles, analytics warehouse, elaborate animation, and autonomous AI agents are out of scope unless a demonstrated requirement justifies them.
