# Reliability and failure-mode validation

**Scope:** Phase 8 automated reliability checks for the single-process MVP.
**Authority:** GameEngine remains the sole authority for mission state and the 165-second deadline.

## Automated scenarios

| Area | Scenario | Expected invariant | Coverage |
|---|---|---|---|
| Game sessions | Interleaved concurrent DTMF input in separate sessions | No state or event sequence crosses session boundaries | GameEngine unit test |
| Game session queue | Concurrent inputs targeting one session | Commands are serialized and event sequence remains monotonic | GameEngine unit test |
| Mission deadline | Input at the exact deadline | Deadline wins; late input cannot complete a puzzle | GameEngine fake-clock test |
| Clock adjustment | Wall clock moves backwards before timeout callback | Timer is re-armed against the absolute deadline | GameEngine fake-clock test |
| Voice WebSocket | Relay socket closes during a call | Pending speech generation is interrupted; mission state is preserved | ConversationRelay integration test |
| Voice WebSocket | Twilio reconnects with the same call/session correlation | Existing mission resumes without creating a new session | ConversationRelay integration test |
| Gemini | Provider request exceeds configured timeout | Abort signal fires, failure is surfaced, no unbounded request remains | Gemini adapter test |
| SMS | Concurrent duplicate MessageSid deliveries | One engine command; all retries receive the same TwiML response | SMS webhook integration test |
| SMS | Delayed SMS after mission termination | No puzzle mutation or late win | SMS webhook integration test |

## Latency interpretation

The Gemini adapter records ai_request_started, ai_request_completed, and ai_request_failed with provider request duration. The Twilio SMS adapter records outbound provider duration. These are stage-level measurements, not end-to-end voice latency.

True end-to-end voice latency must be measured after Phase 9 deployment using a real phone call and synchronized timestamps for:
1. End of caller speech / final ConversationRelay prompt.
2. Backend request start.
3. First Gemini text delta.
4. Final generated text.
5. First audible TTS playback, measured from the caller side.

Do not report Gemini generation duration as voice response latency. A repeatable phone-device measurement requires live Twilio/Gemini credentials, a public WSS endpoint, and a real caller-side recording or measurement harness.

## Operational limits

- Active sessions, Twilio call correlation, and SMS MessageSid deduplication are process-local and in-memory.
- A process restart loses active sessions and deduplication history.
- The MVP supports one API replica only. Horizontal scaling requires shared session state, distributed idempotency, and coordinated event fan-out.
- WebSocket reconnect preserves the in-memory mission session only while the API process remains alive and the Twilio correlation binding has not expired.
- These tests validate adapter and domain behavior; they do not establish carrier delivery guarantees, provider availability, French TTS pronunciation, or real-device playability.

## Phase 9 release gates

Before public launch:
- Run a complete English and French call on physical phones.
- Verify Twilio webhook signatures against the externally visible HTTPS/WSS URLs.
- Measure caller-perceived end-to-end voice latency and set an explicit target.
- Exercise a real network drop/reconnect during briefing and active gameplay.
- Verify SMS delivery, delayed delivery, duplicate provider retries, and carrier-specific behavior.
- Document restart and rollback procedures.