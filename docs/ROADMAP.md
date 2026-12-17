# Chronos Signal — Implementation Roadmap

A phase is complete only when its exit criteria are met and recorded. Writing code alone does not constitute phase completion.

## Phase 0 — Audit and architecture baseline
- [x] Confirm repository ownership, visibility, default branch, and current tree.
- [x] Confirm application repository is empty apart from the MIT license.
- [x] Select the MVP technology baseline.
- [x] Define system boundaries and backend authority.
- [x] Define session lifecycle and timer semantics.
- [x] Record security, observability, persistence, and deployment constraints.
- [x] Review and merge the Phase 0 documentation baseline.

**Status:** Complete. Architecture baseline merged into `main` in commit `fc8ff0620e223114ebffd65360c67b7bf494866f`.

## Phase 1 — Backend and frontend foundation
- [x] Create npm workspace structure for API, dashboard, and shared contracts.
- [x] Configure strict shared TypeScript settings.
- [x] Configure Fastify application and health endpoint.
- [x] Configure environment parsing and startup validation.
- [x] Configure structured logging and graceful shutdown.
- [x] Register WebSocket infrastructure without provider-specific behavior.
- [x] Add Vitest health and application lifecycle tests.
- [x] Add environment parsing and validation tests.
- [x] Add React + Vite dashboard shell with explicit no-mock-data policy.
- [x] Add shared API response contracts.
- [x] Add local development documentation.
- [x] Add GitHub Actions validation for Node.js 22 and 24.
- [ ] Generate and commit a root `package-lock.json`.
- [x] Run typecheck, tests, and production builds in GitHub Actions on Node.js 24.
- [ ] Confirm the expanded Node.js 22/24 CI matrix passes.

**Status:** The existing foundation passed all checks on Node.js 24 in GitHub Actions run [50089854672](https://github.com/HakimDev-tech/Chronos-Signal/actions/runs/50089854672). This hardening change adds environment validation tests and expands CI to Node.js 22 and 24. Phase 1 remains open until the matrix passes and the dependency lockfile is committed.

**Exit criteria:** clean reproducible install, supported Node.js matrix green, API health check, passing tests, and production builds.

## Phase 2 — Game Engine
- [ ] Define domain types and legal state transitions.
- [ ] Implement session creation and lifecycle.
- [ ] Implement server-authoritative 165-second deadline.
- [ ] Implement serialized per-session event processing.
- [ ] Implement puzzle 1 DTMF validation.
- [ ] Implement puzzle 2 SMS validation.
- [ ] Implement puzzle 3 navigation decision.
- [ ] Implement win, loss, timeout, and disconnect behavior.
- [ ] Add unit and scenario tests.

**Exit criteria:** full game can be played through deterministic tests without Twilio or Gemini.

## Phase 3 — Twilio Voice
- [ ] Verify current ConversationRelay requirements and supported events.
- [ ] Configure Twilio voice webhook and public WSS endpoint.
- [ ] Implement provider adapter and event normalization.
- [ ] Implement call/session correlation and cleanup.
- [ ] Implement language selection and DTMF input.
- [ ] Implement barge-in and interruption handling.
- [ ] Test using real Twilio calls.

**Exit criteria:** a real phone call can start a session and deliver normalized player input reliably.

## Phase 4 — Gemini dialogue
- [ ] Verify current Gemini API/model availability and streaming behavior.
- [ ] Implement provider adapter and timeout/error handling.
- [ ] Implement Elias system prompt and per-session language context.
- [ ] Define minimal context payload.
- [ ] Implement narrow, server-validated tool/action interface.
- [ ] Test consistency, interruption, invalid tool requests, and provider failure.

**Exit criteria:** Elias is conversational and immersive without having authority over game state.

## Phase 5 — SMS puzzle
- [ ] Implement outbound clue delivery.
- [ ] Verify inbound Twilio webhook signature.
- [ ] Correlate inbound messages to active sessions.
- [ ] Deduplicate provider retries.
- [ ] Validate responses through the Game Engine.
- [ ] Test invalid, delayed, duplicate, and out-of-session messages.

**Exit criteria:** SMS puzzle works end to end under normal and retry conditions.

## Phase 6 — Dashboard telemetry
- [ ] Define telemetry event contract.
- [ ] Implement authenticated dashboard WebSocket.
- [ ] Build mission/session overview.
- [ ] Display authoritative oxygen time and puzzle state.
- [ ] Display DTMF/SMS/AI/connection events.
- [ ] Display latency and error metrics.
- [ ] Implement loading, disconnected, empty, and error states.

**Exit criteria:** dashboard shows real backend state and events, with no production mock data.

## Phase 7 — Narrative and bilingual experience
- [ ] Finalize English and French dialogue.
- [ ] Validate language selection and language isolation per session.
- [ ] Tune dialogue length, pacing, and turn-taking.
- [ ] Review hints and puzzle clarity.
- [ ] Review audio transitions and sound design where supported.

**Exit criteria:** both language paths are complete and playable without narrative or language-state defects.

## Phase 8 — Reliability
- [ ] Test concurrent sessions and session isolation.
- [ ] Test WebSocket disconnect/reconnect behavior.
- [ ] Test Gemini timeout and failure.
- [ ] Test duplicate and delayed SMS.
- [ ] Test timer boundary conditions and race handling.
- [ ] Measure end-to-end voice latency.
- [ ] Fix all known critical and high-severity defects.

**Exit criteria:** no known critical defect in documented end-to-end scenarios.

## Phase 9 — Deployment
- [ ] Select hosting based on WebSocket and uptime requirements.
- [ ] Configure production secrets and environment.
- [ ] Deploy API and dashboard.
- [ ] Configure public HTTPS/WSS URLs and Twilio webhooks.
- [ ] Validate webhook signatures in production.
- [ ] Run real-device end-to-end tests.
- [ ] Document restart, rollback, and incident diagnosis.

**Exit criteria:** an external tester can complete a game through a public phone number.

## Phase 10 — Hackathon submission
- [ ] Prepare repeatable live demo.
- [ ] Record demo video.
- [ ] Complete README and architecture explanation.
- [ ] Document Twilio and Gemini integration.
- [ ] Verify submission requirements and deadline.
- [ ] Submit and verify the public entry.

**Exit criteria:** submission is complete and the demo is reproducible.

## Change control

A change to an accepted architectural decision requires:
1. A concrete problem or new requirement.
2. A short impact analysis.
3. An ADR update explaining the decision and trade-offs.
4. Relevant regression tests.

Do not introduce infrastructure, abstractions, or dependencies without a demonstrated requirement.
