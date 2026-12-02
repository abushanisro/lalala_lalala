# Install on a customer's own server

For a customer who uses only part of eMithran (for example Bharat Forge: New, Dashboard, Projects, BOM, Master Data for Machining and
Forging). The stack is production's (`docker-compose.prod.yml` + `docker-compose.data.yml`) with `docker-compose.onprem.yml` on top:
no Cloudflare tunnel, one TLS reverse proxy (Caddy) in front of the app.

## What the customer provides
- A Linux server: 4 CPU, 12 GB RAM, 100 GB disk, Docker with Compose v2. Inbound 443 (and 80, which only redirects) from their network.
- Outbound HTTPS to Auth0 (sign-in) and nothing else the app needs at run time. Anthropic is only for AI features: leave `ANTHROPIC_API_KEY` blank to keep them off.
- A host name (`SITE_ADDRESS`) and its certificate: `fullchain.pem` and `privkey.pem` in one folder (`TLS_CERT_DIR`), from their own CA or a public one.

## Install
1. `git clone` the release tag (never a branch) and `cp env/prd.env.example env/onprem.env`, then append `env/onprem.env.example` and fill every `REPLACE_ME`.
   Secrets: `openssl rand -hex 32` for `AUTH0_SECRET`, `BFF_FORWARD_SECRET`, `CAD_ENGINE_API_KEY`, `DB_JWT_SECRET`, `POSTGRES_PASSWORD`.
   Keep `env/onprem.env` mode 600 and out of git (already ignored).
2. Auth0 (the production tenant): an application with callback `https://<SITE_ADDRESS>/auth/callback` and logout `https://<SITE_ADDRESS>`;
   sign-ups off. Create the customer's user in the Auth0 dashboard and set the password there. Never write it in a file, ticket or chat;
   require a change at first login. The database connection must be named in `AUTH0_TRUSTED_CONNECTIONS`.
3. Start the data tier, then load the schema and reference data: `docs/SELF-HOSTED.md` (baseline load, `authenticator` password).
4. Start everything:
   `docker compose -p emithran-onprem -f docker-compose.prod.yml -f docker-compose.data.yml -f docker-compose.onprem.yml --env-file env/onprem.env up -d --build`
5. Invite the customer's account (it must be allow-listed before it can sign in):
   `PG_CONTAINER=<postgres container> ENV_FILE=env/onprem.env infra/oracle/authorize-user.sh <email>`
   Then they sign in once and create their organization.

`DISABLED_MODULES` and `PROCESS_GROUPS` are read at image build time (the browser bundle) and at backend boot. Change them, then re-run
step 4 with `--build`.

## Check it (before handing over)
- `scripts/smoke.sh https://<SITE_ADDRESS>`: health, login redirect, home page, security headers, auth wall.
- Signed in: only New, Dashboard, Projects and Master Data (Raw Materials, HR Rates, Process) show. `/vave`, `/vendors`, `/benchmarks` give 404, and so do their API routes.
- HR Rates and Process list only the Machining and Forging groups.
- Create a project and a BOM, cost a machined part and a forged part.
- Sign in from a second browser with email and password.
- `curl -I http://<SITE_ADDRESS>` redirects to https; `nmap` from outside shows only 80 and 443.

## Run it
- **Rate limits:** the app's own limits apply (100 requests a minute per caller and route, 3000 per organization, 20 AI calls a minute). The proxy adds no limit of its own; Auth0 throttles repeated wrong passwords itself.
- **Backups:** nightly `pg_dump` of `pgdata` (`backend/scripts/baseline-dump.sh`) and a snapshot of `storage-data`; test one restore before go-live.
- **Update:** pull the next release tag, re-run step 4 with `--build`, run the smoke check. Roll back by checking out the previous tag and repeating it.
- **Logs:** `docker compose ... logs -f backend`; every container keeps 3 x 10 MB.
- **Failure:** every service restarts on its own. `GET /api/health/ready` answers 503 when a dependency is down, and the backend refuses requests (503, not a sign-out) if it cannot check the session.
- **Rotate secrets:** `docs/runbooks/rotate-secrets.md`. Rotate the customer's first password after handover.
