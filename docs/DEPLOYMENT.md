# Chronos Signal — Production Deployment

## Target architecture

Render paid Web Service in Frankfurt, running the multi-stage Docker image. One Node.js process serves the Fastify API, Twilio WebSockets, and the built React dashboard from the same origin. PostgreSQL is a separate Render-managed database in the same region.

A free Render web service sleeps after inactivity and is unsuitable for a live phone demo. WebSocket connections can close during restarts or deploys; clients must reconnect and hydrate from PostgreSQL. The service starts in production only when the database and complete Gemini/Twilio/dashboard configuration are present.

The Blueprint intentionally does not create billable PostgreSQL infrastructure. Provision the database explicitly and provide its internal connection URL as DATABASE_URL.

## Deploy procedure

1. Connect HakimDev-tech/Chronos-Signal to Render and create a Blueprint from render.yaml.
2. Create a managed PostgreSQL database in Frankfurt on a production-capable plan with backups.
3. Set DATABASE_URL to the database's internal connection URL.
4. Set all provider secrets listed below. The service deliberately fails startup when production configuration is incomplete.
5. Deploy the chronos-signal web service and wait for /ready to return HTTP 200.
6. Copy the exact generated Render hostname and configure TWILIO_PUBLIC_BASE_URL and TWILIO_WEBSOCKET_URL with that hostname.
7. Configure the Twilio webhooks and perform the real-device tests before declaring the release complete.

The container runs node apps/api/dist/server.js on 0.0.0.0:$PORT. Render terminates TLS and forwards HTTP/WebSocket upgrade traffic to the same service port.

## Required environment

| Variable | Configuration |
| --- | --- |
| NODE_ENV | production |
| HOST | 0.0.0.0 |
| PORT | 10000 |
| DATABASE_URL | Render PostgreSQL internal URL |
| GEMINI_API_KEY | Gemini API key |
| GEMINI_MODEL | gemini-4-hydrogen, unless a supported model is deliberately selected |
| TWILIO_ACCOUNT_SID | Twilio Account SID |
| TWILIO_AUTH_TOKEN | Twilio Auth Token |
| TWILIO_PUBLIC_BASE_URL | https://<exact-render-hostname> (origin only) |
| TWILIO_WEBSOCKET_URL | wss://<exact-render-hostname>/twilio/voice/stream |
| DASHBOARD_ACCESS_TOKEN | Random secret, at least 32 characters |

Set exactly one sender: TWILIO_FROM_NUMBER (E.164 Twilio number) or TWILIO_MESSAGING_SERVICE_SID. Optional settings are GEMINI_TIMEOUT_MS, LOG_LEVEL, and TWILIO_SMS_PUZZLE_CLUE.

Generate the dashboard token with openssl rand -hex 32. Never commit .env, database URLs, provider credentials, or access tokens.

## Twilio Console

Configure the phone number's inbound voice webhook as POST https://<host>/twilio/voice. Configure inbound messaging as POST https://<host>/twilio/sms/inbound.

The voice webhook generates the /twilio/voice/complete URL as the TwiML Connect completion action; it is not a separate phone-number status callback. ConversationRelay connects to wss://<host>/twilio/voice/stream.

Do not disable signature validation. If a signature fails, verify the exact external URL, HTTP method, form body, and X-Twilio-Signature. Keep the public HTTPS origin and WSS URL consistent with the deployed hostname.

## Release verification

~~~bash
curl --fail https://<host>/health
curl --fail https://<host>/ready
~~~

- /health returns 200 when the process is alive.
- /ready returns 200 only when PostgreSQL answers SELECT 1; 503 means the instance is not ready.
- The dashboard and its hashed assets load from the same origin.
- Invalid/missing Twilio signatures are rejected.
- A real call creates one durable session; reconnect does not reset its absolute deadline.
- SMS replies correlate to the correct caller and duplicate MessageSid retries do not mutate state twice.
- Dashboard authentication and live event delivery work without exposing phone numbers or transcripts.
- Complete at least one English and one French call on real carrier devices; verify outbound/inbound SMS, TTS pronunciation, and caller-perceived latency.

A green health check alone does not certify a playable mission.

## Operations

**Restart:** use Render's restart action. The process handles SIGTERM/SIGINT, closes Fastify, stops polling/reconciliation timers, and closes PostgreSQL connections. Active WebSockets disconnect; clients reconnect and restore durable state.

**Rollback:** use Render's rollback to the last known-good image. Keep database changes backward-compatible across the rollback window. Do not reverse an incompatible schema change without a reviewed recovery plan.

**Incident diagnosis:** check /health and /ready; inspect Render startup/deploy logs; check PostgreSQL availability and connection limits; verify hostname, HTTPS/WSS URLs, Twilio webhook methods and signatures; inspect Twilio call/message error codes while redacting phone numbers and message bodies. If a call was interrupted by restart, reconnect and verify the persisted deadline rather than resetting the mission.

Start with one paid instance for the hackathon demo. PostgreSQL supports durable state across instances, but dashboard WebSocket clients must reconnect after an instance replacement and hydrate from the persisted event log. Scale only after load testing.
