# Deployment and security

How eMithran runs in **stage** (the team's QA and testing environment) and **production**, and why each choice was made.
Everything that can be enforced in code is enforced by a test or a CI job; this page covers the rest (dashboard settings and
procedures). Standards used: OWASP ASVS and Top 10, CIS Docker Benchmark, OpenSSF Scorecard, SLSA. All tooling is open source.

## Shape

```
visitor ──► Cloudflare ──► cloudflared (outbound tunnel) ──► frontend  ─┐   network "edge"    (can reach the internet:
            WAF, rate limits,                              └► backend  ─┤                     Auth0, R2, Cloudflare)
            Access (stage only)                                          │
                                                                         ▼   network "internal" (no internet, no host port)
                                                            cad-engine                ◄── parses untrusted uploaded files
backend ──► PostgREST ──► Postgres for this environment (stage and prd are separate databases)
```

- **The host publishes no ports.** `cloudflared` dials out to Cloudflare, so there is nothing to scan or attack on the host.
- **Engines are private.** They parse untrusted CAD and board files, so they get no internet and cannot be reached from outside.
- **One image set per environment.** `NEXT_PUBLIC_*` values are compiled into the browser bundle, so stage and prd build their own
  frontend from their own env file.
- **Same-origin API.** The browser calls `https://<app host>/api/v1/...`, which is the Next.js BFF (it adds the session's token and
  forwards to the private backend at `/api/v1/...`). No CORS, and one Cloudflare Access login covers it. If the backend is also
  published for direct callers, give it its own host: `/api/v1/*` on the app host is the BFF, so the two cannot share a route.

## Environments and promotion

| | local | stage | prd |
|---|---|---|---|
| Purpose | development | the team's QA and testing | customers |
| Database | local Postgres (`backend/test/local-data`) | its own Postgres | its own Postgres |
| `APP_ENV` | `local` | `stage` | `prd` |
| Reached by | localhost | Cloudflare Access (team only) | public |
| e2e suites may run | yes | yes | **no** (the suites refuse) |

Flow: pull request into `develop` → CI (`ci.yml`, `security.yml`) → squash-merge → deploy `develop` to **stage** → team QA sign-off → release pull request `develop` → `main` (merge commit) → deploy `main` to **prd** → tag. Details: [BRANCHING.md](BRANCHING.md).

```bash
# on the host, per environment (env/<name>.env holds that environment's secrets; see env/README.md)
docker compose -p emithran-stage -f docker-compose.prod.yml --env-file env/stage.env up -d --build
npm run db:migrate -- --env stage --dry-run     # then without --dry-run
npm run db:migrate -- --env prd --confirm       # production needs the flag
```

Rollback: redeploy the previous commit with the same command (images are rebuilt from the repo); migrations are forward-only, so a
bad migration is fixed by a new migration.

**A migration is never edited once it is on `main`.** The runner records each file's checksum and refuses to go on past one that differs (`956_sand_casting_calculators.sql was
changed after it was applied`), so nothing newer is applied until the database is repaired. CI fails a pull request that modifies, renames or deletes a migration `main` has
(`backend/scripts/check-migrations-immutable.sh`). A change is a new migration; a generated calculator migration raises the calculator's `version` in its spec.

To repair a database that applied an earlier version of an edited migration (it must be idempotent: the generated calculator migrations are, which they say in their header):
back it up (`pg_dump`), read the diff of the file since the version that was applied, re-apply the current file with `psql -f`, set that file's `checksum` in
`public.schema_migrations` to the current one (`checksumOf` in `backend/src/common/migrations/migration-plan.ts`), and run `npm run db:migrate -- --env <name> --dry-run` to confirm
that only the genuinely pending migrations remain. A migration numbered at or below `backend/migrations/BASELINE.json`'s `upToNumber` is assumed to be inside the baseline
the database was loaded from and is never run by the runner: a baseline older than such a migration lacks its effects (heat treatment's 907 was missing from the local
baseline), and the migration, if it is idempotent, is applied by hand.

## What is enforced where

| Control | Where | Standard |
|---|---|---|
| Containers read-only, no capabilities, no privilege escalation, memory/CPU/process limits, no published ports | `docker-compose.prod.yml`, checked by `test/deploy/compose-hardening.test.ts` | CIS Docker 5.x |
| Non-root users; pinned base images (digest); supported Node (24); no compilers or package manager at runtime | Dockerfiles, same test | CIS Docker 4.x, SLSA |
| No env file or log ever enters an image | `.dockerignore` files, same test | ASVS V14 |
| Engines isolated on a network with no internet | compose `internal` network, same test | defence in depth |
| A secret key can never reach the browser | No database or storage client in browser code (`npm run check:boundary`); only `NEXT_PUBLIC_*` build arguments reach the frontend image (`test/deploy/compose-hardening.test.ts`); the Auth0 token endpoint is closed (`lib/auth0.ts`) | ASVS V14.3 |
| Production refuses to boot without `APP_ENV` and with the dev auth bypass | `backend/src/config/env.validation.ts` | ASVS V14.1 |
| Data-creating tests refuse to run against production | `backend/src/common/environment-guard.ts`, `playwright.config.ts` | change control |
| Real client IP behind the tunnel and the BFF for rate limiting | `backend/src/common/client-ip.ts` (`TRUST_CLOUDFLARE_HEADERS` for direct `/v1/*`; the BFF forwards the address signed with `BFF_FORWARD_SECRET`; `TRUST_PROXY` never `true`) | ASVS V13 |
| Per-organization rate limit, parse limits, slowloris timeouts | `backend/src/common/throttling/org-throttle.interceptor.ts`, `backend/src/common/resource-limits.ts`, `backend/src/common/heavy-work/` (worker threads with heap caps, concurrency slots) | ASVS V13 |
| Row-level security and no stray service-role use | `npm run check:rls`, `backend/docs/rls-bypass-inventory.md` | ASVS V4 |
| Upload content checks, zip limits, no path traversal | `cad-uploads/check-upload.ts`, `common/archive/expand-archive.ts` | ASVS V12 |
| Secrets in history, vulnerable dependencies, container and config scans, SAST | `.github/workflows/security.yml` | OWASP A06, OpenSSF |
| Actions pinned by commit SHA, read-only token, bumps proposed weekly | `ci.yml`, `security.yml`, `.github/dependabot.yml` | OpenSSF Scorecard |
| Migrations tracked, immutable once applied (CI fails an edit), aimed at the right environment | `backend/scripts/migrate.ts`, `backend/scripts/check-migrations-immutable.sh` | change control |

## Cloudflare setup (dashboard; once per environment)

Zero Trust → Networks → Tunnels → create a tunnel per environment (`emithran-stage`, `emithran-prd`) and put its token in
`TUNNEL_TOKEN` in that environment's env file. Then:

1. **Public hostnames** for the tunnel, in this order (the more specific path first):
   `app.<domain>` + path `/v1/*` → `http://backend:4000`; then `app.<domain>` (no path) → `http://frontend:3000`.
   Set `NEXT_PUBLIC_API_GATEWAY_URL` and `CORS_ORIGIN` to `https://app.<domain>`.
2. **Access (stage only):** an Access application on the stage hostname, policy *Allow* the team (email domain or your SSO group),
   session 24 h. Add a service token for CI smoke tests. Production has no Access application.
3. **WAF:** enable the Cloudflare Managed Ruleset and the OWASP Core Ruleset. Add rate-limiting rules: `POST /api/v1/cad-uploads`
   (about 10 per minute per IP), and a general `/v1/*` limit.
4. **TLS:** minimum TLS 1.2, Always Use HTTPS, HSTS. **Cache:** bypass `/v1/*` and `/api/*`.
5. **Host firewall:** allow outbound only. `cloudflared` needs outbound TCP/UDP 7844 (and 443). No inbound rules at all.

> **Upload size.** One value, `MAX_UPLOAD_MB` in the env file, feeds the backend, the engine and the upload card (default 50).
> Cloudflare's proxy accepts bodies up to 100 MB on Free and Pro, so the default fits with room for multipart overhead; 100 is the most
> that Cloudflare Free/Pro will carry.

## Sign-in, database and file settings

How each environment's Auth0 tenant, Postgres, PostgREST and bucket are set up is in [CUTOVER_AUTH0_POSTGRES.md](CUTOVER_AUTH0_POSTGRES.md);
where each secret lives is in [ops/production.md](ops/production.md). Row-level security is on for every table (`npm run check:rls`), and
the file bucket is private.

## Storage and database housekeeping

- The original zip is deleted once processed (failed ones after 7 days); a part used by many nodes is stored once; a repeat upload stores
  nothing; files are only deleted when `file_paths_in_use()` (migration 918) says nothing references them.
- `prune_old_rows()` (migration 918) bounds the tables that only grow. It is scheduled with `pg_cron` where that extension exists; the
  `postgres:17-alpine` image the compose files run has no `pg_cron`, so there it runs only when called.
- `backend/scripts/db-size.sql` shows what is using the database.

Migrations are tested on a throwaway Postgres: `npm run test:sql` (also a CI job).

## Operations

Production backs itself up every night on the app server (`infra/oracle/backup.sh`; see "Data safety" in
[ops/production.md](ops/production.md)). `.github/workflows/ops.yml` adds two nightly jobs, **stage first, then production**
(production only runs if stage passed):

1. **Backup:** `pg_dump` of the `public` schema and the user directory plus exact row counts, encrypted with `age` to the public key in
   `BACKUP_AGE_RECIPIENT`, kept as a workflow artifact for 7 days (Sundays: 28). Stored files are in the bucket and not part of it.
2. **Schema drift:** a read-only comparison of the live `public` schema with `main`'s baseline and migrations
   ([runbooks/schema-drift.md](runbooks/schema-drift.md)).

An environment is only checked once it is listed in the repository variable `OPS_ENVIRONMENTS` (see "Enabling the nightly checks" in
`docs/runbooks/schema-drift.md`); until then the workflow warns that nothing is backed up and runs nothing.

One-time setup, per GitHub Environment (`stage`, `production`): secrets `MIGRATE_DATABASE_URL`, `BACKUP_AGE_RECIPIENT` and
`SCHEMA_READER_DATABASE_URL`. Make the key pair once on a trusted machine
(`age-keygen -o backup-age.key`), put only the `age1...` public line in the secret, and keep the private file offline. Run the
workflow once by hand (Actions -> Operations -> Run workflow) and confirm the artifact appears.

**Prove a backup restores** (monthly, and after any schema change): download the artifact, then
`AGE_IDENTITY=backup-age.key backend/scripts/restore-check.sh backup-stage.tar.age`. It restores into a throwaway Postgres container
and compares every table's row count with the count taken at dump time; it exits non-zero on any difference.

## Secrets

- Env files live only on the host (`env/<name>.env`, mode `600`, owned by the deploy user) and in GitHub Environments for CI.
  Images contain no secrets (a scan of the built images found none).
- **Rotate on any suspicion**, and always after a move like this one. Rotation, not history rewriting, is the real fix.
- **Known history:** git history contains 39 committed credentials (older `.env.development`/`.env.production`, example files and
  docs: JWTs, an Anthropic key, a Google API key, generic API keys). They are listed, redacted, in `.github/gitleaks-baseline.json`
  so CI fails only on **new** leaks. **Rotate all of them** (Anthropic, Google, the old Supabase project's keys, the engine API
  keys) and then regenerate the baseline.

## GitHub settings (cannot be set from the repo)

Branch protection on `main` and `develop`: the rulesets in `.github/rulesets/`, applied as described in [GOVERNANCE.md](GOVERNANCE.md#branch-protection); GitHub Environments
`stage` and `production` (production with required reviewers); secret scanning with push protection; Dependabot alerts; two-factor
authentication for all members.

## Open items

- **cloudflared** ships CVEs in its vendor image and binary with no upstream fix yet; `.trivyignore.yaml` records each exception with
  its reason and an expiry date, so each is re-checked.
