# Chronos Signal — Production Deployment

## Runtime contract

Chronos Signal is packaged as one Docker service. The container runs the Fastify API, serves the built React dashboard from the same origin, accepts Twilio HTTPS webhooks, and maintains the ConversationRelay WSS connection.

The hosting provider is intentionally not coupled to the application. Select a platform that supports:

- A long-running Node.js/Docker process without automatic idle suspension during active calls.
- HTTPS ingress and WebSocket upgrades (WSS) on the same public host.
- A configurable runtime port and graceful SIGTERM shutdown.
- Managed PostgreSQL with private networking or TLS, backups, and sufficient connection capacity.
- Deploy logs, health checks, rollback, and predictable pricing.

Render's `render.yaml` is retained as an optional example only. It is not required to build or run the application.

## Required infrastructure

1. One public Docker web service running the repository's root `Dockerfile`.
2. A PostgreSQL 16-compatible database with TLS and backups.
3. A stable public HTTPS origin and its corresponding WSS endpoint.
4. A configured Twilio phone number with inbound Voice and Messaging webhooks.
5. Gemini API credentials and a Twilio account with ConversationRelay access.

Keep the API and database in the same or nearby regions. Start with one API replica for the first real-phone validation. PostgreSQL-backed state, event polling, and one-time dashboard WebSocket tickets are shared across replicas. Raw dashboard tickets are stored only as SHA-256 hashes and consumed atomically, so the authentication request and WebSocket upgrade may land on different instances. Do not scale until connection limits and WebSocket reconnect behavior have been load-tested.

## Build and start

Build from the repository root:

```bash
docker build -t chronos-signal .
```

Run with the platform-provided port and environment variables. The container starts with:

```bash
node apps/api/dist/server.js
```

The API listens on `0.0.0.0:$PORT`. Configure the host to forward HTTPS and WebSocket upgrade traffic to that same service. Do not deploy the dashboard as an independent origin unless the API and dashboard authentication/CORS model is deliberately redesigned.

## Required environment

| Variable | Configuration |
| --- | --- |
| NODE_ENV | `production` |
| HOST | `0.0.0.0` |
| PORT | Platform-provided port (default 3000 in application config) |
| DATABASE_URL | PostgreSQL connection URL; use TLS when required by the provider |
| GEMINI_API_KEY | Gemini API key |
| GEMINI_MODEL | Supported Gemini model configured for the account |
| TWILIO_ACCOUNT_SID | Twilio Account SID |
| TWILIO_AUTH_TOKEN | Twilio Auth Token |
| TWILIO_PUBLIC_BASE_URL | Public HTTPS origin only, e.g. `https://chronos.example.com` |
| TWILIO_WEBSOCKET_URL | WSS endpoint, e.g. `wss://chronos.example.com/twilio/voice/stream` |
| DASHBOARD_ACCESS_TOKEN | Random secret of at least 32 characters |

Set exactly one SMS sender: `TWILIO_FROM_NUMBER` (E.164 Twilio number) or `TWILIO_MESSAGING_SERVICE_SID`. Optional settings include `GEMINI_TIMEOUT_MS`, `LOG_LEVEL`, and `TWILIO_SMS_PUZZLE_CLUE`.

Generate the dashboard token with:

```bash
openssl rand -hex 32
```

Never commit `.env`, database URLs, provider credentials, or access tokens. Configure secrets in the hosting provider's secret manager.

## Twilio Console

Configure the phone number's inbound Voice webhook as:

```
POST https://<public-host>/twilio/voice
```

Configure inbound Messaging as:

```
POST https://<public-host>/twilio/sms/inbound
```

The voice webhook generates `/twilio/voice/complete` as the ConversationRelay Connect completion action. ConversationRelay connects to the configured `TWILIO_WEBSOCKET_URL`.

Do not disable signature validation. The application validates requests using the official Twilio SDK and the exact externally visible HTTPS URL. If a signature fails, verify the configured public origin, HTTP method, form body, and `X-Twilio-Signature`. Never build the signature-validation URL from untrusted `Forwarded` or `X-Forwarded-Host` headers.

## Health and release verification

```bash
curl --fail https://<public-host>/health
curl --fail https://<public-host>/ready
```

- `/health` returns 200 when the process is alive.
- `/ready` returns 200 only when PostgreSQL answers `SELECT 1`; 503 means the instance is not ready.
- The dashboard and its hashed assets load from the same origin.
- Invalid or missing Twilio signatures are rejected.
- A real call creates one durable session; reconnect does not reset its absolute deadline.
- SMS replies correlate to the correct caller and duplicate `MessageSid` retries do not mutate state twice.
- Dashboard authentication and live event delivery work without exposing phone numbers or transcripts.
- Complete at least one English and one French call on real carrier devices; verify outbound/inbound SMS, TTS pronunciation, and caller-perceived latency.

A green health check alone does not certify a playable mission.

## Operations

**Restart:** use the hosting provider's restart action. The process handles SIGTERM/SIGINT, closes Fastify, stops event/deadline polling, and closes PostgreSQL connections. Active WebSockets disconnect; clients must reconnect and hydrate from persisted state. Gemini dialogue history is intentionally ephemeral: after process replacement Elias resumes from the current authoritative game snapshot, without the previous transcript.

**Rollback:** deploy or promote the last known-good image. Keep database changes backward-compatible across the rollback window. Do not reverse an incompatible schema change without a reviewed recovery plan.

**Incident diagnosis:** check `/health` and `/ready`; inspect application/deploy logs; check PostgreSQL availability and connection limits; verify hostname, HTTPS/WSS URLs, Twilio webhook methods and signatures; inspect Twilio call/message error codes while redacting phone numbers and message bodies. If a call was interrupted by restart, reconnect and verify the persisted deadline rather than resetting the mission.

Start with one API replica for the hackathon demo. Although PostgreSQL supports durable state across instances, dashboard WebSocket clients must reconnect after an instance replacement and hydrate from the persisted event log. Scale only after load testing.
