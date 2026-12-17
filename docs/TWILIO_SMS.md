# Twilio Programmable SMS adapter

## Scope

Phase 5 adds the SMS transport around the existing deterministic Game Engine. The electrical schematic/clue is injected as configuration (puzzleClue); this adapter does not invent final puzzle content or accepted answers.

## Outbound clue delivery

When the final DTMF input transitions the Game Engine from puzzle_1 to puzzle_2, the voice adapter emits one onPuzzleOneSolved callback. The app composition then sends the configured clue to the caller's E.164 phone number through Twilio's Messages resource.

The sender supports exactly one of:
- a Twilio long-code fromNumber in E.164 format; or
- a messagingServiceSid sender pool.

The REST client uses HTTP Basic authentication, URL-encoded form parameters, a 5-second default timeout, and a 1,600-character body limit. Provider response bodies and message content are not written to logs. On provider failure, the player receives a short voice fallback rather than losing the active call.

## Inbound answer

Configure the Twilio number's inbound Messaging webhook to:

POST https://<public-host>/twilio/sms/inbound

The handler:
1. Parses the complete application/x-www-form-urlencoded parameter set.
2. Validates X-Twilio-Signature against the externally visible HTTPS URL and all received parameters.
3. Requires a Message SID and E.164 sender/recipient numbers.
4. Correlates the exact From + To pair to one active voice session.
5. Reads the current Game Engine snapshot and only submits SMS when the session is in puzzle_2.
6. Passes the body unchanged to GameEngine.submitSms; the engine performs normalization and exact answer validation.
7. Returns empty TwiML with HTTP 200 for accepted, incorrect, duplicate, or uncorrelated messages. Invalid signatures are rejected with 403.

Incorrect answers are consumed once but do not advance the state. The raw SMS body is not copied into domain events; the Game Engine records only body length.

## Correlation and idempotency

TwilioSessionRegistry binds:
- Twilio CallSid;
- internal Game Engine session ID;
- caller phone number;
- Twilio receiving phone number.

Bindings are held in memory for up to 10 minutes and are removed on the signed voice completion callback. A repeated initial voice webhook with the same Call SID reuses the existing session. Only one active call is allowed for a given caller/receiving-number pair, avoiding ambiguous SMS routing.

Inbound MessageSid values are deduplicated for 24 hours, with a 20,000-entry cap and an in-flight guard for concurrent provider retries. The registry and deduplication cache are process-local, consistent with the current single-replica in-memory Game Engine. They do not provide cross-replica coordination or survive process restarts.

## Composition

Voice and SMS must share the same Game Engine, Twilio Auth Token, and public HTTPS origin:

~~~ts
const app = await buildApp({
  voice: {
    engine,
    authToken: environment.TWILIO_AUTH_TOKEN,
    publicBaseUrl: environment.TWILIO_PUBLIC_BASE_URL,
    websocketUrl: environment.TWILIO_WEBSOCKET_URL,
    ...geminiVoiceHandlers
  },
  sms: {
    engine,
    accountSid: environment.TWILIO_ACCOUNT_SID,
    authToken: environment.TWILIO_AUTH_TOKEN,
    publicBaseUrl: environment.TWILIO_PUBLIC_BASE_URL,
    fromNumber: environment.TWILIO_FROM_NUMBER,
    puzzleClue: productionPuzzleClue
  }
});
~~~

Use messagingServiceSid instead of fromNumber when using a Messaging Service. The example illustrates dependency composition; production credentials, clue content, and phone-number configuration are not committed to the repository.

## Security and provider notes

Twilio signs inbound webhook requests with X-Twilio-Signature. This implementation reuses the repository's tested HMAC-SHA1 validator and supplies the full parsed parameter set. Twilio recommends its official SDK RequestValidator for production integrations because provider parameter sets can evolve; replacing the existing custom validator with the SDK remains a pre-launch hardening item.

The Messages API can segment long SMS bodies. Keep the production schematic concise and verify its segment count and language-specific encoding before release.

## Validation boundary

Automated tests cover signature rejection, phone-pair correlation, duplicate inbound Message SID handling, wrong-answer behavior, outbound form encoding, Basic authentication, sender configuration, API errors, and registry expiry. Provider HTTP calls are mocked. A real Twilio account, phone number, live inbound SMS, and carrier delivery have not been tested.
