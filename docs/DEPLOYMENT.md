# Chronos Signal â€” Production Deployment

## Hosting decision

Chronos Signal requires a long-running Node.js process: Twilio ConversationRelay and the dashboard both use WebSockets, while the mission engine runs deadline reconciliation and polls durable events. The production target is a Render paid Web Service in Frankfurt, packaged as a Docker image. The API and Vite dashboard are served from one origin so the browser dashboard uses same-origin HTTP and WSS without CORS or a second public service.

Do not use a sleeping/free instance for a live phone demo. Render free web services can spin down after inactivity; this adds cold-start delay and can interrupt the experience. Render Web Services support inbound public WebSockets, but connections are closed when an instance is replaced. Clients must reconnect and restore state from PostgreSQL.

PostgreSQL is a separate managed service in the same Render region. The Blueprint intentionally does not create a database automatically: provisioning a paid database requires an explicit account-level decision. Supply its internal connection URL as DATABASE_URL.

## Deploy

1. Push the reviewed main branch to GitHub.
2. In Render, create a new Blueprint from HakimDev-tech/Chronos-Signal and select render.yaml.
3. Create a Render PostgreSQL database in Frankfurt. Use a production-capable plan with backups; do not use an ephemeral/local database.
4. Copy the database's internal connection URL into the web service's DATABASE_URL environm¶»§q«^