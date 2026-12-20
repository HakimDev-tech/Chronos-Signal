# CHRONOS SIGNAL

Voice-first audio escape room for the Twilio Voice AI Hackathon — Track 2: Voice-First NPC.

The player calls a phone number and acts as a ground operator guiding flight engineer Elias through a critical 165-second mission. The experience combines a conversational NPC, DTMF keypad input, SMS-based puzzle interaction, and a live operations dashboard.

## Product objectives

- Deliver a complete, replayable phone-call game.
- Make the flight engineer NPC responsive and consistent.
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

See [Architecture](docs/ARCHITECTURE.md), [Roadmap](docs/ROADMAP.md), [Mission Content](docs/MISSION_CONTENT.md), [Development](docs/DEVELOPMENT.md), and [ADR-001: Technology Stack](docs/decisions/ADR-001-technology-stack.md).

## Project status

**Current milestone:** Phase 9 — Hosting-independent production readiness. Docker packaging and PostgreSQL-backed runtime persistence are implemented; public hosting selection, provider configuration, and real-phone verification remain pending.

The repository contains the deterministic game engine, signed Twilio ConversationRelay and SMS adapters, a streaming Gemini dialogue adapter, the bilingual Chronos-7 mission, and an authenticated read-only telemetry dashboard. Production integrations activate only when the complete provider configuration is supplied. Live credentials, public deployment, real phone/SMS verification, and browser verification remain outstanding.

## Local development

See [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) for requirements and commands, and [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) for the hosting-independent production deployment procedure and provider-specific notes.

## License

MIT. See [LICENSE](LICENSE).
