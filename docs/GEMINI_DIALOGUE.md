# Gemini dialogue adapter

## Scope and authority

The Gemini adapter generates Elias's spoken dialogue for Twilio ConversationRelay. It does not import Twilio SDK types and has no direct Game Engine mutation API. The model receives the current session status, remaining mission time, localized objective, a curated set of mission facts, and one non-answer hint. It never receives accepted puzzle answers or secret rule values. The briefing prompt and puzzle context are selected from the bilingual mission content module.

The model is intentionally configured without tools or function declarations. Player keypad input, SMS answers, and spoken navigation decisions are routed directly through deterministic backend handlers. In the navigation phase, the final transcript is submitted to the Game Engine, which normalizes case, whitespace, and boundary punctuation before deterministic answer validation; only the returned terminal snapshot can authorize victory dialogue. The model cannot advance puzzles, alter the deadline, or declare outcomes.

## Provider and model

- Gemini Interactions API over HTTPS with server-sent event streaming.
- Default model: `gemini-4-hydrogen`; override with `GEMINI_MODEL`.
- API key: `GEMINI_API_KEY`; keep it server-side.
- Request timeout: `GEMINI_TIMEOUT_MS` (default 7000; accepted range 500–30000).
- Generation uses low thinking and a 180-token output cap to constrain turn length and latency.
- Text deltas are buffered into short speech chunks and sent to ConversationRelay as they arrive.

The Interactions API is used because it is Google's recommended API for new Gemini projects and supports streamed `step.delta` text events. The adapter uses `store: false` and keeps a bounded transcript in process memory. It does not use server-side conversation history, avoiding persistent provider-side storage of call transcripts. A process restart discards in-memory dialogue context.

## Conversation lifecycle

1. Caller selects English or French by DTMF.
2. The server generates Elias's short briefing in the selected language.
3. The Game Engine starts the 165-second mission deadline only after the briefing generation finishes.
4. Final ConversationRelay prompts are passed to Gemini with the current authoritative game snapshot and localized puzzle context. The handler submits spoken navigation decisions to the Game Engine before asking Gemini to narrate the result.
5. Interruption events abort the in-flight Gemini request outside the serialized message-processing chain. Interrupted output is not committed to dialogue history.
6. The signed Twilio Connect completion callback ends the dialogue session and aborts any outstanding request.

Each session has isolated dialogue history, capped at six player/assistant turns. Player utterances over 1000 characters are ignored. The model output is constrained to one or two spoken sentences.

## Failure behavior

Provider HTTP errors, empty streams, and request timeouts are surfaced to the voice handler. The voice handler emits a short deterministic fallback line in the selected language. An interruption is not treated as a provider failure and does not trigger fallback speech.

No automatic retry is performed in the live voice path: retrying a slow or overloaded model can be worse than using the fallback line in a 165-second game. The adapter does not log API keys, transcripts, or response bodies.

## Composition

The server enables the full mission only when the complete Gemini, Twilio, and dashboard environment configuration is present. Partial configuration fails startup; with no provider credentials, the API exposes health routes only:

```ts
const engine = new GameEngine({ rules: PRODUCTION_GAME_RULES });
const telemetry = new DashboardTelemetryHub(engine);
const dialogue = new GeminiDialogue({
  apiKey: environment.GEMINI_API_KEY!,
  model: environment.GEMINI_MODEL,
  timeoutMs: environment.GEMINI_TIMEOUT_MS,
  onTelemetry: telemetry.publish.bind(telemetry)
});
const dialogueHandlers = createGeminiVoiceHandlers({ engine, dialogue });

const app = await buildApp({
  dashboard: { engine, accessToken: environment.DASHBOARD_ACCESS_TOKEN!, telemetry },
  sms: {
    engine,
    accountSid: environment.TWILIO_ACCOUNT_SID!,
    authToken: environment.TWILIO_AUTH_TOKEN!,
    publicBaseUrl: environment.TWILIO_PUBLIC_BASE_URL!,
    ...(environment.TWILIO_FROM_NUMBER
      ? { fromNumber: environment.TWILIO_FROM_NUMBER }
      : { messagingServiceSid: environment.TWILIO_MESSAGING_SERVICE_SID! }),
    puzzleClue: (language) => MISSION_CONTENT[language].smsClue
  },
  voice: {
    engine,
    authToken: environment.TWILIO_AUTH_TOKEN,
    publicBaseUrl: environment.TWILIO_PUBLIC_BASE_URL,
    websocketUrl: environment.TWILIO_WEBSOCKET_URL,
    ...dialogueHandlers
  }
});
```

The production server now composes these adapters from validated environment settings and the production rules in `apps/api/src/mission/content.ts`. The example remains a composition contract; live credentials and a public Twilio deployment are not assumed.

## Validation

Unit tests use a deterministic fake SSE stream. They validate streaming chunk delivery, per-session history isolation, language isolation, interruption cancellation, provider errors, and the fact that no model tools are exposed. A real Gemini API call and real phone call still require project credentials and public Twilio deployment.
