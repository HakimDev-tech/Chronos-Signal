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

The dashboard is a read-only live telemetry client. It authenticates with the configured dashboard access token, exchanges it for a short-lived one-time WebSocket ticket, and consumes backend snapshots, mission events, session updates, and authoritative timer heartbeats. It does not fabricate mission data. For local development, run the API and dashboard in separate terminals; Vite proxies `/dashboard` HTTP and WebSocket requests to `http://localhost:3000`. Live mission telemetry requires the complete integration configuration and PostgreSQL-backed runtime described in `docs/DEPLOYMENT.md`.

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
| DASHBOARD_ACCESS_TOKEN | — | Shared dashboard access token, minimum 32 characters |

Invalid values fail API startup with a configuration error. When no provider credentials are present, the API starts with health routes only. If any mission integration credential is present, the server requires the complete Gemini, Twilio Voice, Twilio SMS sender, public HTTPS/WSS origin, and dashboard configuration; partial configuration fails fast. Exactly one SMS sender must be configured: a phone number or a Messaging Service SID. If `TWILIO_SMS_PUZZLE_CLUE` is unset, the bilingual clue from `apps/api/src/mission/content.ts` is used. Do not commit real credentials or local environment files.

## Dependency reproducibility

The root `package-lock.json` covers all npm workspaces. Use `npm ci` for clean, deterministic installs in development and CI. Do not hand-edit the lockfile; regenerate it with npm when package manifests change.
