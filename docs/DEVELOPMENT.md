# Local Development

## Requirements

- Node.js 22.12 or newer. Node.js 24 LTS is recommended.
- npm 10.8 or newer.

The CI workflow validates both Node.js 22 and 24.

## Install

From the repository root:

~~~bash
npm install
cp .env.example .env
~~~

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

Invalid values fail API startup with a configuration error. Do not commit real credentials or local environment files.

## Dependency reproducibility

The repository does not yet contain a committed `package-lock.json`. Until one is committed, use `npm install`; `npm ci` is intentionally not documented as a supported install command.
