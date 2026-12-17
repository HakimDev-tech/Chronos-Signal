# ADR-001 — Initial Technology Stack

- **Status:** Accepted for MVP baseline
- **Date:** 2026-12-17
- **Decision owners:** Chronos Signal project

## Context

Chronos Signal requires a real-time backend for Twilio voice WebSockets and webhooks, an authoritative game engine, AI provider integration, SMS processing, and a browser dashboard. The repository has no existing application code or stack constraints.

## Decision

| Area | Decision | Rationale |
|---|---|---|
| Runtime | Node.js LTS available at implementation time | Mature ecosystem for WebSockets, HTTP APIs, and Twilio |
| Language | TypeScript with strict compiler settings | Shared language and safer domain contracts |
| HTTP server | Fastify | Lightweight plugin model and schema-friendly request handling |
| Voice transport | Twilio ConversationRelay | Required voice-first interaction path |
| Messaging | Twilio Programmable Messaging | SMS puzzle interaction |
| AI | Gemini behind an internal adapter | Provider code stays outside game logic |
| Dashboard | React + Vite + TypeScript | Focused client app with static build |
| Validation | Zod at external/data boundaries | Runtime validation and inferred types |
| Tests | Vitest | Unit and integration testing |
| Logging | Pino via Fastify | Structured operational logs |
| Package manager | npm workspaces | Native workspace support |
| Styling | CSS variables and component-level CSS initially | Deliberate visual system without unnecessary UI dependencies |

## Repository organization

Use a small npm-workspaces repository:

~~~text
apps/
  api/
    src/
      app/
      domain/
      infrastructure/
      integrations/
      presentation/
      config/
      tests/
  dashboard/
    src/
      app/
      components/
      features/
      styles/
packages/
  contracts/
    src/
docs/
~~~

Boundary intent:
- domain: game rules, state machine, puzzles, timer semantics; no provider SDK imports.
- app: use cases and orchestration.
- integrations: Twilio and Gemini adapters.
- infrastructure: session storage, telemetry transport, logging, external dependencies.
- presentation: HTTP routes, WebSocket handlers, webhook controllers.
- contracts: small shared event and telemetry contracts only.

## Consequences

Positive:
- One language across the product.
- Provider SDKs are isolated from game rules.
- Backend and dashboard can be built/deployed independently.
- Core game behavior can be tested without Twilio or Gemini credentials.

Trade-offs:
- Two application workspaces add setup compared with a single process.
- Shared contracts must remain intentionally small.
- The initial in-memory session store requires one backend replica.

## Deferred decisions

- Exact Node.js LTS version and package versions.
- Exact Gemini model ID and API mode.
- Exact ConversationRelay message/event handling based on current Twilio documentation.
- Hosting provider and region.
- Whether a durable session store is required for final deployment.

## Rejected alternatives

### Python backend
Viable, but not selected because TypeScript across server and dashboard reduces language/context switching and fits the WebSocket/event-driven workload.

### Next.js dashboard
Not selected because the dashboard does not require server-side rendering, SEO, or a content-driven application. React + Vite is a smaller and more explicit client build.

### Database from day one
Rejected because the initial game is short-lived and the MVP can run on one instance. The session-store boundary preserves the option to add persistence if required.
