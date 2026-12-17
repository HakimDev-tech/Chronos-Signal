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

Invalid values fail API startup with a configuration error. Do not commit real credentials or local environment files.

## Dependency reproducibility

The root `package-lock.json` covers all npm workspaces. Use `npm ci` for clean, deterministic installs in development and CI. Do not hand-edit the lockfile; regenerate it with npm when package manifests change.
