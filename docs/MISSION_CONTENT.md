# Chronos-7 mission content

## Scenario

The player is the ground-control operator. Elias Voss is the flight engineer aboard Chronos-7, an orbital research station in low Earth orbit. A micrometeoroid strike has disabled the main power bus. Elias is alive, but life support is running on reserve.

The operator must guide Elias through three deterministic tasks in a 165-second mission window. The countdown starts after the language-specific briefing has finished, not while the caller selects a language or listens to the briefing.

The initial ConversationRelay greeting is bilingual. DTMF 1 selects English; DTMF 2 selects French. All subsequent generated speech and SMS clues use the selected language.

## Puzzle 1 — Airlock keypad (DTMF)

The keypad code is derived from the number of letters in four panel labels, in the displayed order.

| Language | Labels | Letter counts | DTMF sequence |
|---|---|---|---|
| English | OXYGEN, AIRLOCK, POWER, CREW | 6, 7, 5, 4 | 6754 |
| French | OXYGENE, SAS, ENERGIE, EQUIPE | 7, 3, 7, 6 | 7376 |

The model may explain the rule or offer a hint, but it is not given either accepted sequence. The Game Engine selects the correct sequence from the session language. An invalid sequence receives a deterministic retry line.

## Puzzle 2 — Power relay (SMS)

After the DTMF sequence is accepted, the API sends the localized electrical schematic.

English:

~~~text
CHRONOS-7 / POWER SCHEMATIC
MAIN BUS -- FUSE A [OK] -- RELAY K2 [OPEN] --> LIFE SUPPORT
AUX BUS  -- RELAY K3 [CLOSED] --> BACKUP BUS
Which relay must be CLOSED to reconnect MAIN BUS to LIFE SUPPORT?
Reply with the relay ID only.
~~~

French:

~~~text
CHRONOS-7 / SCHEMA ALIMENTATION
BUS PRINCIPAL -- FUSIBLE A [OK] -- RELAIS K2 [OUVERT] --> SYSTEME DE SURVIE
BUS AUXILIAIRE -- RELAIS K3 [FERME] --> BUS SECOURS
Quel relais faut-il FERMER pour reconnecter le BUS PRINCIPAL au SYSTEME SURVIE ?
Reponds uniquement avec l'identifiant du relais.
~~~

The accepted answer is **K2**: it is the open relay interrupting the main-bus path. K3 is on the separate closed backup path and is not the target.

The inbound webhook submits the raw message only to GameEngine.submitSms. A wrong answer receives a localized SMS hint. A correct answer advances the session and returns a second SMS containing the navigation chart. If outbound SMS delivery fails, Elias reads the schematic aloud so the player can still reply by SMS; if the active call cannot be correlated to a player number, the mission is terminated rather than pretending the clue was delivered.

## Puzzle 3 — Navigation decision (spoken)

After the power relay is accepted, the player receives this chart in the SMS response:

~~~text
NAV CHART
REQUIRED APPROACH: 040 DEGREES
ORION 315 DEGREES / DEBRIS
VEGA 040 DEGREES / CLEAR
LYRA 180 DEGREES / POWER ANOMALY
Which beacon matches 040 degrees and the clear corridor?
~~~

The accepted spoken answer is **VEGA**. The navigation chart itself is delivered to the player by SMS; Gemini's curated context contains the required bearing and task but not the beacon names or accepted answer. The final transcript is submitted to GameEngine.submitNavigation. Only an accepted engine result can produce won.

## Answer key (server-side only)

- English DTMF: 6754
- French DTMF: 7376
- SMS relay: K2
- Navigation beacon: VEGA

These values are defined in PRODUCTION_GAME_RULES in apps/api/src/mission/content.ts. They are never sent as answer fields to Gemini or the dashboard. The clues are separate from the answer rules.

## Narrative constraints

- Elias is a flight engineer, not the ground operator and not an omniscient narrator.
- The operator can advise but cannot directly manipulate station controls.
- Elias is urgent, concise, human, and technically credible; he should not ramble.
- Gemini is not allowed to state or calculate accepted answers. It may provide the currently configured hint.
- The backend alone determines puzzle acceptance, oxygen deadline, and win/loss.
- No success line may be spoken before the engine returns won.
- No failure line may imply rescue.
- The French content uses ASCII transliteration in SMS to reduce encoding expansion and preserve segment efficiency. Spoken French is generated in normal French by the language-constrained dialogue prompt.

## Scope

The mission currently uses ConversationRelay speech synthesis. Custom sound effects, recorded voice acting, and persistent session recovery are not included. The production answers are server-side gameplay configuration, not credentials.
