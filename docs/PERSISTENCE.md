# Durable runtime state

The production Twilio runtime requires a shared PostgreSQL database. Set `DATABASE_URL` to a PostgreSQL connection string in every API replica. The API initializes the schema on startup; the schema contains:

- `game_sessions`: authoritative mission state and absolute mission deadline.
- `game_events`: append-only, ordered mission events used by telemetry consumers across replicas.
- `twilio_session_bindings`: CallSid/session/phone-pair correlation with a bounded TTL and unique constraints.
- `processed_sms`: atomic MessageSid reservations made in the same transaction as the corresponding game-state mutation, retained for 24 hours and pruned in bounded batches.
- Expired SMS response cache entries, Twilio call bindings, and unused dashboard tickets are pruned in bounded batches every 15 minutes.

Event inserts acquire a transaction-scoped PostgreSQL advisory lock before allocating `game_events.id`. This serializes event-writer commits so a polling cursor cannot advance past an event that was assigned a lower sequence ID but committed later.
- `twilio_sms_responses`: cached TwiML responses for provider retries.
- `dashboard_tickets`: SHA-256 hashes of short-lived, one-time dashboard WebSocket tickets, shared across API replicas; raw tickets are never stored.

Each state-changing engine command acquires a PostgreSQL row lock (`SELECT ... FOR UPDATE`), applies domain rules, persists the new snapshot and event rows, and commits as one transaction. The 165-second deadline is stored as an absolute timestamp; API replicas reconcile overdue sessions from PostgreSQL and every command/read also checks the deadline under the row lock. No local timer is authoritative in database mode.

The dashboard telemetry hub receives committed events through a short database polling loop, so a call handled by one replica remains observable from another. Gemini conversation turns are intentionally ephemeral and are not written to PostgreSQL; after a process replacement or reconnect to another replica, Elias is reinitialized from the authoritative game snapshot without the previous transcript. Keep `DATABASE_URL` private and use a managed PostgreSQL service with TLS, backups, connection limits, and a pooled endpoint for serverless deployments.

Twilio `MessageSid` idempotency and the original game-command result are committed in the same PostgreSQL transaction. If the process stops before rendering or caching the webhook's TwiML response, a retry reconstructs the same localized reply from the durable result without applying the SMS twice. The rendered response cache is an optimization; the transactionally stored command result is the recovery source of truth.

CI starts an isolated PostgreSQL 16 service and runs the persistence integration tests, including concurrent mutation, MessageSid idempotency, restart/state restoration, cross-instance event delivery, and Twilio call correlation.

The in-memory engine and registry remain available only for isolated unit tests and local adapter tests. Do not enable live Twilio mission integrations without `DATABASE_URL`.
