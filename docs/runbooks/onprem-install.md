# Install on a customer's own server

For a customer who uses only part of eMithran (for example: New, Dashboard, Projects, BOM and Master Data). The stack is production's (`docker-compose.prod.yml` + `docker-compose.data.yml`) with `docker-compose.onprem.yml` on top:
no Cloudflare tunnel, one TLS reverse proxy (Caddy) in front of the app and of the file store.

## What the customer provides
- A Linux server: 4 CPU, 12 GB RAM, 100 GB disk, Docker with Compose v2. Inbound 443 (and 80, which only redirects) from their network.
- Outbound HTTPS to Auth0 (sign-in), and to `api.anthropic.com` for the AI features. AI spend is capped by `AI_MONTHLY_BUDGET_USD` (required); with `ANTHROPIC_API_KEY` left blank the AI features answer "unavailable" and nothing is sent out.
- Two host names: the app (`SITE_ADDRESS`) and the file store (`FILES_ADDRESS`, where browsers fetch models and drawings from).
  One certificate naming both, in one folder (`TLS_CERT_DIR`): `fullchain.pem`, `privkey.pem`, and `ca.pem` (the authority that issued it;
  the backend and the frontend fetch files over HTTPS too and must trust it). From their own CA or a public one. Workstations must
  trust that authority for both names, or the 3D viewer cannot load a model.

## Install
1. `git clone` the release tag (never a branch) and `cp env/prd.env.example env/onprem.env`, then append `env/onprem.env.example` and fill every `REPLACE_ME`.
   Secrets: `openssl rand -hex 32` for `AUTH0_SECRET`, `BFF_FORWARD_SECRET`, `CAD_ENGINE_API_KEY`, `DB_JWT_SECRET`, `POSTGRES_PASSWORD`,
   the password inside `POSTGREST_DB_URI`, `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY`.
   Keep `env/onprem.env` mode 600 and out of git (already ignored).
2. Auth0 (the production tenant): an application with callback `https://<SITE_ADDRESS>/auth/callback` and logout `https://<SITE_ADDRESS>`;
   sign-ups off. Create the customer's user in the Auth0 dashboard and set the password there. Never write it in a file, ticket or chat;
   require a change at first login. The database connection must be named in `AUTH0_TRUSTED_CONNECTIONS`.
3. Start the data tier alone:
   `docker compose -p emithran-onprem -f docker-compose.prod.yml -f docker-compose.data.yml --env-file env/onprem.env up -d postgres storage`
   (without `docker-compose.onprem.yml`: the full stack does not start until step 4 has given it its organization).
   Then load the database, one of two ways:
   - **A database prepared for this customer** (every reference table, plus one organization's own projects, BOMs, parts and costs,
     and nothing of anyone else): see "The customer's starting database" below.
   - **An empty installation:** `docs/SELF-HOSTED.md` (baseline load, `authenticator` password).
4. Make the organization and its people. This server serves one organization: nobody can create one in the app, and only its
   active members can sign in, so both are made here.
   `infra/onprem/people.sh create-organization "<organization name>" <owner email>` prints `SINGLE_ORGANIZATION_ID=...`: put that
   line in `env/onprem.env`. Then one line per person: `infra/onprem/people.sh add <email> [admin|member|viewer]`.
   Each person signs in with the Auth0 account of the same email address (step 2).
   A database delivered with its organization already in it: `infra/onprem/people.sh list` prints the id for that line, and the
   first `people.sh add` sets the rule that no second organization can exist.
5. Set `AI_MONTHLY_BUDGET_USD` in `env/onprem.env` (required), then start everything:
   `docker compose -p emithran-onprem -f docker-compose.prod.yml -f docker-compose.data.yml -f docker-compose.onprem.yml --env-file env/onprem.env up -d --build`
6. `infra/onprem/people.sh list` shows everyone, their role, and who has signed in.

Later: `people.sh add` for a new person or another role, `people.sh remove <email>` when someone leaves (their work stays; access ends
within `AUTH_DECISION_CACHE_SECONDS`). The owner can also remove a member in Settings, which ends that person's access the same way.

`DISABLED_MODULES` and `PROCESS_GROUPS` are read at image build time (the browser bundle) and at backend boot. Change them, then re-run
step 5 with `--build`.

## The customer's starting database
Made on our side, loaded on theirs. Use it when the customer starts with work that already exists (a demo workspace, a pilot).
The database comes first (steps 1 to 5), then the files its rows name (steps 6 and 7).

1. **On our side**, against the database the organization lives in:
   `infra/onprem/customer-database.sh <source-connection-url> <organization-id> <folder>`
   The source is only read. Rows are removed in a throwaway Postgres container that the run creates and deletes (no published port).
   What each table keeps is in `infra/onprem/customer-database-tables.tsv`: reference tables whole, the organization's own rows,
   other modules' data, logs and chats not carried. Of the people, only the organization's active members keep their email and name.
   The run stops and writes nothing if a table has no class in that list (classify it, run again), or if the result holds a second
   organization, a row of another organization, or a row whose parent is gone.
2. Copy `<folder>` to their server over SSH. `<folder>.report.txt` (what was removed, table by table) stays with us: its row counts
   are about the other organizations of the source.
3. **On their server**, with the data tier up (step 3 of Install): `infra/onprem/load-database.sh <folder>`
   It verifies the checksums, loads only an empty database (one that holds tables is left as it is), restores the record of the
   migrations the database already contains, and sets the `authenticator` password from `env/onprem.env`.
4. Apply the migrations of the release that are newer than the database (`docs/SELF-HOSTED.md`: `npm run db:migrate`). The record
   restored in step 3 is what lets it apply only those: without it every migration since the first baseline would be replayed
   onto a schema that already has them.
5. `infra/onprem/people.sh list` prints the organization's id for `SINGLE_ORGANIZATION_ID` and its people; continue with step 4 of Install.
6. **The files, our side.** Models, drawings and previews are in the file store, not in the database. `<folder>/files.txt` lists the
   ones the kept rows name (never another organization's: the list is read from the reduced copy). Pack them, before step 2:
   `cd backend && DOTENV_CONFIG_PATH=<env file of the source> npm run organization-files -- export <folder> --apply`
   It only reads the source store. It writes `<folder>/files` and their hashes (`files.sha256`); a listed file the store does not
   hold is named in `<folder>/files-missing.txt`. Without `--apply` it only counts.
7. **The files, their server**, once the stack is up (step 5 of Install):
   `docker compose -p emithran-onprem -f docker-compose.prod.yml -f docker-compose.data.yml -f docker-compose.onprem.yml --env-file env/onprem.env run --rm --no-deps -v <folder>:/pack:ro backend node dist/cli/organization-files.js import /pack --apply`
   It uses the backend's own file store settings, so a file lands where the backend looks for it. It makes the bucket on a new
   store (until then `/api/health/ready` reports the file store as down), refuses the whole folder if a file changed on the way,
   sends only listed files, deletes nothing, and can be repeated: a second run sends nothing.
   Run it even when `files.txt` is empty: it is what makes the bucket.
   Files go through the proxy like every upload, so one file larger than its 60 MB limit is refused and counted as failed.

## Check it (before handing over)
- `scripts/smoke.sh https://<SITE_ADDRESS>`: health, login redirect, home page, security headers, auth wall.
- Signed in: only New, Dashboard, Projects and Master Data (Raw Materials, HR Rates, Process) show. `/vave`, `/vendors`, `/benchmarks` give 404, and so do their API routes.
- HR Rates and Process list every process group, and a part of any process is costed (the template sets no `PROCESS_GROUPS` limit; naming groups there limits both).
- Create a project and a BOM, cost a machined part and a forged part.
- Sign in from a second browser with email and password.
- Sign in with an Auth0 account that `people.sh list` does not show: refused ("not invited"). Settings > Organization shows no "New organization", "Invite member" or "Delete organization".
- `curl -I http://<SITE_ADDRESS>` redirects to https; `nmap` from outside shows only 80 and 443.
- Open a part with a 3D model: the model shows. In the browser's network tab the file comes from `https://<FILES_ADDRESS>/...` with status 200.
- `curl -I https://<FILES_ADDRESS>/` answers 403 (the store refuses a request that is not signed), not a certificate error.

## Run it
- **Rate limits:** the app's own limits apply (100 requests a minute per caller and route, 3000 per organization, 20 AI calls a minute). The proxy adds no limit of its own; Auth0 throttles repeated wrong passwords itself.
- **Backups:** every night, the database and every stored file, encrypted, on their backup disk: see "Backup and restore" below.
- **Update:** pull the next release tag, re-run step 5 with `--build`, run the smoke check. Roll back by checking out the previous tag and repeating it.
- **Logs:** `docker compose ... logs -f backend`; every container keeps 3 x 10 MB.
- **Health signal:** every five minutes the server checks itself and reports outward: see "Health signal" below. It is how we
  learn of a failure, since the server cannot be reached from outside.
- **Failure:** every service restarts on its own. `GET /api/health/ready` answers 503 when a dependency is down, and the backend refuses requests (503, not a sign-out) if it cannot check the session.
- **Sand casting's own analysis** (draw direction, cores) needs one more container, which this stack does not start: add `--profile sand-casting` to the compose command and set `CASTING_WORKER_SOCKET` (`docs/runbooks/sand-casting.md`). Without it those analyses stay queued. No other process depends on it.
- **Rotate secrets:** `docs/runbooks/rotate-secrets.md`. Rotate the customer's first password after handover.

## Backup and restore
What a night writes into `BACKUP_DIR` (their second disk or share), both encrypted with the age public key `BACKUP_AGE_RECIPIENT`:
`db-<stamp>.tar.age` (the database, in the form `load-database.sh` loads) and `files-<stamp>.tar.age` (every stored file).
Archives older than `BACKUP_KEEP_DAYS` (14) are removed; the newest of each kind always stays.

**The key.** Make the pair off the server: `age-keygen -o emithran-backup.key`. The line `# public key: age1...` goes into
`env/onprem.env` as `BACKUP_AGE_RECIPIENT`. The file itself is the private key: one copy with us, one with their IT (so they can
restore without us), none on the server. Without it no archive can be opened, by anyone.

**Set it up** (once, on their server): `sudo apt-get install age`, set `BACKUP_DIR` (an existing folder on the backup disk),
then `infra/onprem/install-backup-timer.sh` (02:30 by default; `install-backup-timer.sh 01:15` for another time).
Run one now and read the result: `sudo systemctl start emithran-backup.service; journalctl -u emithran-backup.service -n 30`.
The last line is `backup ok: ...`. With `BACKUP_HEARTBEAT_URL` set, that address is called only after a complete backup, so
a missed call means a missed backup.
The backup keeps a working copy of the stored files in `backup-work/` beside the app (mode 700), so a night reads only new or
changed files: the server's own disk holds the files twice.

**Prove it restores** (before go-live, then monthly): bring the private key, run `infra/onprem/restore-drill.sh <key file>`,
take the key away again. It loads the newest database archive into a throwaway Postgres of the server's own version (never the
server's database), compares every table's row count, checks every file against the backup's record, and ends with
`restore drill ok`. It fails if the newest backup is older than two days.

**Restore after a loss** (a new disk, or a new server installed as above up to step 3 of Install, with an empty database):
1. `mkdir restore && age -d -i <key file> <BACKUP_DIR>/db-<stamp>.tar.age | tar -C restore -xf -`
2. `infra/onprem/load-database.sh restore/db` (it refuses a database that already holds tables), then the release's migrations.
3. Start the stack (step 5 of Install).
4. `mkdir restore/store && age -d -i <key file> <BACKUP_DIR>/files-<stamp>.tar.age | tar -C restore/store -xf -`, then
   `docker compose -p emithran-onprem -f docker-compose.prod.yml -f docker-compose.data.yml -f docker-compose.onprem.yml --env-file env/onprem.env run --rm --no-deps -v "$PWD/restore/store":/restore:ro backend node dist/cli/file-store-backup.js restore /restore --apply`
5. `rm -rf restore`: it holds the data unencrypted. Take the key away.
People sign in as before: each account is found again by its verified email. What was made after the night of the backup is lost.

A backup is taken and restored with the server's own Postgres version (the scripts read it from the running database). After a
Postgres upgrade, run the drill again.

## Health signal
The server is inside their network, so nothing outside can ask it how it is. It tells us itself.

**What it checks, every five minutes** (`infra/onprem/health-signal.sh`):
- **app**: the readiness address answers inside the backend (the database, the file store and the CAD engine answer);
- **site**: the app answers over HTTPS through the proxy, with a certificate their workstations trust;
- **certificate**: at least 21 days left (`HEALTH_CERT_MIN_DAYS`);
- **disk**: at least 5 GB free on the server's disk and on the backup disk (`HEALTH_DISK_MIN_FREE_GB`);
- **backup**: the newest database archive and the newest files archive are younger than 36 hours (`HEALTH_BACKUP_MAX_AGE_HOURS`).

**What it sends.** All well: one call to `HEALTH_HEARTBEAT_URL`. Something not: one call to `<that address>/fail`, with a line per
failed check (a name and numbers; no host name, no value of the env file). Server off, internet cut, timer dead: nothing, and the
monitor alerts on the silence. Set the monitor to expect a call every five minutes and to alert after fifteen without one.

**Set it up** (once, on their server): make a check at the heartbeat monitor we use, put its address in `env/onprem.env` as
`HEALTH_HEARTBEAT_URL`, allow that host in their outgoing firewall, then `infra/onprem/install-health-timer.sh`.
Run it by hand at any time: `infra/onprem/health-signal.sh` prints every check and what it found.

**When it reports a failure**
| It says | Do |
|---|---|
| app: readiness answered 503 | `docker compose ... ps` and `logs backend`: a dependency is down (the readiness answer names it) |
| site: answered 000 | the proxy is down, or the certificate is not the one `ca.pem` vouches for: `docker compose ... logs proxy` |
| certificate: N days left | replace `fullchain.pem`, `privkey.pem` (and `ca.pem` if the authority changed) in `TLS_CERT_DIR`, then `docker compose ... restart proxy backend frontend` |
| disk: N GB free | `docker image prune`, old `good-*` images; on the backup disk, lower `BACKUP_KEEP_DAYS` |
| backup: N hours old | `journalctl -u emithran-backup.service -n 50`; run `infra/onprem/backup.sh` by hand |

