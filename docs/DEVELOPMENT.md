# Local Development

## Requirements

- Node.js 22.12 or newer (Node.js 24 LTS is recommended).
- npm 10.8 or newer.

## Install

From the repository root:

~~~bash
npm install
cp .env.example apps/api/.env
~~~

The API loads its environment from the process environment and the API workspace's local `.env` file.

## Run the API

~~~bash
npm run dev:api
~~~

Health check:

~~~bash
curl http://localhost:3000/health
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

Do not commit real credentials or local environment files.
