# Game Engine — Domain Contract

**Status:** Phase 2 implementation  
**Location:** `apps/api/src/game-engine`  
**Provider dependencies:** None

## Authority and boundary

The Game Engine is the sole authority for session state, puzzle progression, mission deadlines, and terminal outcomes. It imports no Twilio, Gemini, Fastify, or dashboard types.

Transport adapters must validate and normalize provider payloads, identify the internal session, and call the corresponding engine method. AI-generated text is never accepted as a state mutation. The engine receives only explicit player inputs and configured answer rules.

## Lifecycle

```text
created
  -> briefing                  (selectLanguage)
  -> puzzle_1                  (startMission; deadline starts)
  -> puzzle_2                  (correct DTMF sequence)
  -> puzzle_3                  (correct SMS answer)
  -> won                       (correct navigation decision)

Any active puzzle --deadline--> lost(timeout)
Any active puzzle --disconnect--> lost(disconnected)
created/briefing --disconnect--> closed
won/lost --closeSession--> closed
```

Language selection is captured before briefing. The 165-second clock begins only in `startMission`; language selection and briefing do not consume mission time.

## Deadline semantics

- The engine stores an absolute server-side deadline: `missionStartedAt + 165000`.
- Remaining time is derived from `max(0, deadlineAt - now())`; no decrementing counter is authoritative.
- A server timer emits timeout even if the player sends no further input; if a wall-clock adjustment causes an early callback, the timer is re-armed for the remaining interval.
- Every command and session read re-checks the absolute deadline. Input at or after the deadline cannot solve a puzzle even if the timeout callback is delayed.
- Timer callbacks and player commands are serialized through the same per-session queue.
- Winning, losing, disconnecting, or closing clears the timer.

The clock and ID generator are injectable for deterministic tests. Production defaults use the Node.js system clock and cryptographically random UUIDs.

## Puzzle input rules

Puzzle answer content is supplied through immutable `GameRules` at engine construction. The engine deliberately does not invent production puzzle codes or couple the domain to narrative copy.

| Method | Valid phase | Validation |
|---|---|---|
| `submitDtmf(sessionId, key)` | `puzzle_1` | One DTMF character (0–9, *, #); language-specific sequence selection with incremental matching and overlapping-prefix recovery |
| `submitSms(sessionId, body)` | `puzzle_2` | Non-empty body up to 1,000 characters; trim, collapse whitespace, case-insensitive exact match |
| `submitNavigation(sessionId, decision)` | `puzzle_3` | Non-empty decision up to 120 characters; trim, collapse whitespace, case-insensitive exact match |

Incorrect answers do not advance the state. Invalid input is rejected without mutating puzzle progress. A wrong but syntactically valid DTMF key resets progress to the longest suffix that remains a valid sequence prefix.

## API

- `createSession()`: creates an unselected session.
- `selectLanguage(id, "en" | "fr")`: selects the language and enters briefing.
- `startMission(id)`: enters puzzle 1 and starts the deadline.
- `submitDtmf(id, key)`, `submitSms(id, body)`, `submitNavigation(id, decision)`: submit puzzle inputs.
- `disconnect(id)`: loses an active mission; closes a pre-game session.
- `closeSession(id)`: closes a session and marks an active mission abandoned.
- `getSession(id)`, `listSessions()`: return immutable snapshots.
- `dispose()`: clears timers and in-memory sessions during process shutdown.

Commands return an explicit accepted/rejected result and a snapshot. Unknown IDs return `session_not_found`. Invalid state, invalid input, incorrect answer, and terminal-session attempts have distinct rejection reasons.

## Events and observability

Each session has an append-only in-memory event sequence. Events have a monotonic per-session sequence number, server timestamp, type, and small structured data object. SMS and navigation event payloads record body length only; raw player message content is not copied into the event stream.

The constructor event observer and the `subscribe(listener)` API receive domain events. Subscriptions return an unsubscribe function. Observer exceptions are isolated from game state transitions; an optional error observer can report observer failures.

## Concurrency and storage

All commands and reads for one session are serialized. Separate sessions have independent queues and can progress concurrently. Snapshots and nested progress/event collections are frozen before returning to callers.

The domain engine supports both an in-memory store for isolated tests and an optional PostgreSQL persistence adapter for the production runtime. PostgreSQL mutations lock the session row and commit the updated snapshot, domain events, and SMS idempotency result atomically. A persisted absolute deadline is restored and reconciled after process restart. The production server requires PostgreSQL whenever the full Twilio/Gemini mission is enabled.

Twilio call/session bindings and dashboard one-time tickets are also stored in PostgreSQL. The deployment target starts with one API replica; multi-replica active ConversationRelay socket ownership has not been load-tested and must not be assumed safe merely because game state and tickets are durable.

## Current limitations

- Production answer rules are defined outside the engine in `apps/api/src/mission/content.ts`. English and French use different keypad sequences; SMS and navigation answers are language-neutral.
- The engine remains provider-independent. Twilio, Gemini, and dashboard adapters live in the API composition layer.
- Game state and the absolute deadline survive process restart. Gemini dialogue transcript history remains ephemeral and is reconstructed from the current mission snapshot after a reconnect.
- A single API replica is the validated deployment target. Cross-replica active WebSocket ownership and caller-perceived reconnect behavior remain release/load-test concerns.
- The mission uses speech synthesis through ConversationRelay. Custom sound effects and recorded voice assets are not part of the current implementation.
