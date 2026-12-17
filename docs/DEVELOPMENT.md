# Local Development

## Requirements

- Node.js 22.12 or newer. Node.js 24 LTS is recommended.
- npm 10.8 or newer.

The CI workflow validates both Node.js 22 and 24.

## Install

From the repository root:

~~~bash
npm ci
cp .env.example .env
~~~

`npm ci` installs the exact dependency graph recorded in the root `package-lock.json`. It fails if the lockfile and workspace manifests are out of sync; update dependencies intentionally with `npm install` and commit the resulting lockfile.

The API loads the root `.env` file through dotenv when started from the repository root.

## Run the API

~~~bash
npm run dev:api
~~~

Health check:

~~~bash
curl --fail http://localhost:3000/health
~~~

Expected response:

~~~json
{
  "status": "ok",
  "service": "chronos-api"
}
~~~

## Run the dashboard

In another terminal:

~~~bash
npm run dev:dashboard
~~~

Vite prints the local development URL (default: http://localhost:5173).

The current dashboard is a foundation shell. It intentionally does not display fabricated mission telemetry and is not yet connected to the API.

## Quality checks

Run from the repository root:

~~~bash
npm run typecheck
npm test
npm run build
~~~

## Environment variables

| Variable | Default | Description |
|---|---|---|
| NODE_ENV | development | Runtime environment |
| HOST | 0.0.0.0 | API bind address |
| PORT | 3000 | API port |
| LOG_LEVEL | info | Pino log level |
| GEMINI_API_KEY | — | Optional server-side Gemini credential |
| GEMINI_MODEL | gemini-4-hydrogen | Gemini model identifier |
| GEMINI_TIMEOUT_MS | 7000 | Maximum Gemini request time in milliseconds |
| TWILIO_ACCOUNT_SID | — | Optional Twilio account SID |
| TWILIO_AUTH_TOKEN | — | Optional Twilio Auth Token |
| TWILIO_FROM_NUMBER | — | E.164 sender number; mutually exclusive with Messaging Service SID |
| TWILIO_MESSAGING_SERVICE_SID | — | Optional Twilio Messaging Service sender pool |
| TWILIO_PUBLIC_BASE_URL | — | Public HTTPS origin used for signed webhooks |
| TWILIO_WEBSOCKET_URL | — | Public WSS ConversationRelay endpoint |
| TWILIO_SMS_PUZZLE_CLUE | — | Injected outbound schematic/clue text, up to 1600 characters |

Invalid values fail API startup with a configuration error. Twilio and Gemini integrations are composed explicitly through buildApp after production game rules and narrative content are loaded; setting credentials alone does not enable provider routes. Do not commit real credentials or local environment files.

## Dependency reproducibility

The root `package-lock.json` covers all npm workspaces. Use `npm ci` for clean, deterministic installs in development and CI. Do not hand-edit the lockfile; regenerate it with npm when package manifests change.

## Dashboard telemetry

The dashboard is a read-only view of the Game Engine. Compose `buildApp` with a `telemetry` option using the exact same GameEngine instance as Twilio Voice/SMS:

~~~ts
const app = await buildApp({
  voice: { engine, ...voiceOptions },
  sms: { engine, ...smsOptions },
  telemetry: {
    engine,
    accessToken: process.env.DASHBOARD_ACCESS_TOKEN!
  }
});
~~~

Set `DASHBOARD_ACCESS_TOKEN` to a random secret with at least 32 non-whitespace characters. The dashboard exchanges this secret over HTTPS for a 30-second, single-use WebSocket ticket; the long-lived secret is never placed in a URL or browser storage. The stream endpoint is `GET /dashboard/stream?ticket=...`; its request logging is disabled to prevent ticket leakage. The dashboard and API should share an origin in production. For local development, Vite proxies `/dashboard` to the API on port 3000.

At API startup, set all three `GAME_*` variables together to create the authoritative GameEngine. Set `TWILIO_AUTH_TOKEN`, `TWILIO_PUBLIC_BASE_URL`, `TWILIO_WEBSOCKET_URL`, and `GEMINI_API_KEY` to enable the Voice + Gemini runtime. Add `TWILIO_ACCOUNT_SID`, exactly one sender (`TWILIO_FROM_NUMBER` or `TWILIO_MESSAGING_SERVICE_SID`), and `TWILIO_SMS_PUZZLE_CLUE` to enable SMS delivery. `DASHBOARD_ACCESS_TOKEN` enables the telemetry login. Configuration validation rejects partial game rules and incomplete provider combinations. The runtime composition in `apps/api/src/server.ts` wires the same engine into Voice, Gemini, SMS, and telemetry.

The dashboard displays only real Game Engine snapshots and observed provider callbacks. It does not seed sample sessions. Mission oxygen is rendered from the server-issued absolute deadline; the browser clock only interpolates the display and cannot modify game state. AI latency is measured around the configured voice prompt callback; voice interruption, language selection, SMS delivery and failure events are surfaced as observed by the API process.

The current engine, session registry, and telemetry hub are in-memory and single-process. Dashboard telemetry therefore reflects only the API process that owns the active GameEngine. A multi-replica deployment requires shared state and fan-out before it can provide a global view.
