# CHRONOS SIGNAL

Voice-first audio escape room for the Twilio Voice AI Hackathon — Track 2: Voice-First NPC.

The player calls a phone number and acts as a ground operator guiding an astronaut through a critical 165-second mission. The experience combines a conversational NPC, DTMF keypad input, SMS-based puzzle interaction, and a live operations dashboard.

## Product objectives

- Deliver a complete, replayable phone-call game.
- Make the astronaut character responsive and consistent.
- Keep all game rules and outcomes authoritative on the backend.
- Support English and French.
- Expose real operational telemetry in the dashboard.

## Architecture principles

1. The backend is the sole authority for game state, puzzle validation, oxygen time, and outcomes.
2. The language model is a dialogue component, never the game authority.
3. Twilio is the telephony and messaging transport.
4. The dashboard is a read-only operational view.
5. Provider integrations are isolated behind adapters.
6. Critical behavior is tested independently of external providers.

See [Architecture](docs/ARCHITECTURE.md), [Roadmap](docs/ROADMAP.md), [Development](docs/DEVELOPMENT.md), and [ADR-001: Technology Stack](docs/decisions/ADR-001-technology-stack.md).

## Project status

**Current milestone:** Phase 4 — Gemini dialogue adapter.

The repository contains the deterministic game engine, a signed Twilio ConversationRelay transport adapter, and a streaming Gemini dialogue adapter. Real provider credentials, public deployment, SMS integration, and dashboard telemetry remain outstanding.

Phase 1 is not considered complete until dependency installation, lockfile generation, type checks, tests, and production builds have been verified in CI.

## Local development

See [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) for requirements and commands.

## License

MIT. See [LICENSE](LICENSE).
