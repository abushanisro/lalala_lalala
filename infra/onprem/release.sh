#!/usr/bin/env bash
# Installs or updates the app on a customer's server to one release. It runs on the server itself (we reach it over SSH), from the
# app folder, which is a git clone of the repository. If the new release does not come up healthy, it puts the previous one back.
#
#   infra/onprem/release.sh <tag>              a release tag (any git ref works; a branch is refused unless RELEASE_ANY_REF=1)
#   DRY_RUN=1 infra/onprem/release.sh <tag>    the checks and the plan; nothing is changed
#   [ENV_FILE=env/onprem.env] [COMPOSE_PROJECT=emithran-onprem] [RELEASE_MIN_FREE_GB=10] [RELEASE_WITHOUT_BACKUP=1]
#
# In this order, and why:
#  1. Checks, changing nothing: the release exists and has what this script needs, this copy has no local change, the disk has
#     room, and what runs now is healthy (a release onto a sick server hides the cause). A first installation has nothing running:
#     the database must be loaded and the organization set (docs/runbooks/onprem-install.md).
#  2. Keeps the images that run now as good-<old>, then builds the new ones while the old release keeps serving.
#  3. Backs up the database (infra/onprem/backup.sh: encrypted, on the backup disk). Not on a first installation.
#  4. Applies the release's own database migrations, each in its own transaction. A failure stops here: nothing was replaced, and
#     the previous files are put back.
#  5. Starts the new images and waits for their health checks. A new server's file store gets its bucket here.
#  6. Checks the app as the health signal does: ready inside, and over HTTPS as a workstation sees it.
#  Any failure in 5 or 6 puts the previous images and files back and says so. The database stays at the new migrations (they are
#  written so that the previous release runs on them); if it cannot, fix forward with a new release.
set -Eeuo pipefail

# Everything is inside main, and main is called on the last line: this file is replaced under the running shell when the release
# is checked out, and a shell reads a script as it goes.
main() {
  local ref="${1:?usage: release.sh <tag>}"
  cd "${RELEASE_APP_DIR:-$(dirname "$0")/../..}"
  export RELEASE_APP_DIR="$PWD"
  local env_file="${ENV_FILE:-env/onprem.env}" project="${COMPOSE_PROJECT:-emithran-onprem}" dry="${DRY_RUN:-}"
  [ -f "$env_file" ] || { echo "missing $env_file" >&2; exit 2; }
  setting() { sed -n "s/^$1=//p" "$env_file" | tail -1; }
  compose() { ENV_FILE="$env_file" COMPOSE_PROJECT="$project" bash infra/onprem/compose.sh "$@"; }
  container() { docker ps -q --filter "label=com.docker.compose.project=$project" --filter "label=com.docker.compose.service=$1" | head -1; }
  healthy() { ENV_FILE="$env_file" COMPOSE_PROJECT="$project" HEALTH_SILENT=1 HEALTH_CHECKS="app site" bash infra/onprem/health-signal.sh; }
  local built=(backend frontend cad-engine)

  GIT_TERMINAL_PROMPT=0 git -c http.lowSpeedLimit=1000 -c http.lowSpeedTime=20 fetch --tags --quiet origin 2>/dev/null || echo "   note: the repository could not be reached; using the releases this copy already has"
  local sha; sha="$(git rev-parse --verify --quiet "$ref^{commit}")" || { echo "unknown release: $ref" >&2; exit 2; }
  if [ "${RELEASE_ANY_REF:-}" != 1 ] && ! git rev-parse --verify --quiet "refs/tags/$ref" >/dev/null; then
    echo "$ref is not a release tag. A server runs releases, never a branch (RELEASE_ANY_REF=1 for a rehearsal)." >&2; exit 2
  fi
  local short="${sha:0:8}" f
  # A release installs itself: its own copy of this script carries it out, so no release depends on the script of the one before
  # it (and a fault in this script is fixed by the next release, not one release later).
  if [ "${RELEASE_OWN_SCRIPT_OF:-}" != "$sha" ]; then
    git cat-file -e "$sha:infra/onprem/release.sh" 2>/dev/null || { echo "release $ref ($short) has no infra/onprem/release.sh: nothing was changed" >&2; exit 2; }
    local own; own="$(mktemp)"
    git show "$sha:infra/onprem/release.sh" > "$own"
    RELEASE_OWN_SCRIPT_OF="$sha" RELEASE_OWN_SCRIPT_FILE="$own" exec bash "$own" "$@"
  fi
  echo "== 1/6 checks (nothing is changed)"
  for f in docker-compose.prod.yml docker-compose.data.yml docker-compose.onprem.yml backend/scripts/migrate.ts infra/onprem/compose.sh infra/onprem/release.sh infra/onprem/health-signal.sh; do
    git cat-file -e "$sha:$f" 2>/dev/null || { echo "release $ref ($short) does not contain $f: nothing was changed" >&2; exit 2; }
  done
  [ -z "$(git status --porcelain --untracked-files=no)" ] || { echo "this copy of the app has local changes (git status): a server runs a release as it is. Nothing was changed." >&2; exit 2; }
  local old; old="$(cat .release-sha 2>/dev/null || true)"
  local oldshort="${old:0:8}" first=""
  [ -n "$old" ] && [ -n "$(container backend)" ] || first=1
  local free; free="$(df -Pk . | awk 'NR == 2 { printf "%d", $4 / 1048576 }')"
  [ "$free" -ge "${RELEASE_MIN_FREE_GB:-10}" ] || { echo "only $free GB free on this disk (a release needs ${RELEASE_MIN_FREE_GB:-10}): free space first (docker image prune)" >&2; exit 2; }
  local pg; pg="$(container postgres)"
  [ -n "$pg" ] || { echo "the database is not running: start the data tier and load the database first (docs/runbooks/onprem-install.md)" >&2; exit 2; }
  [ "$(docker exec -i "$pg" psql -U postgres -d postgres -Atc "select count(*) from information_schema.tables where table_schema = 'public' and table_name = 'schema_migrations'")" = 1 ] \
    || { echo "the database is empty: load it first (infra/onprem/load-database.sh)" >&2; exit 2; }
  printf '%s' "$(setting SINGLE_ORGANIZATION_ID)" | grep -Eq '^[0-9a-f-]{36}$' || { echo "SINGLE_ORGANIZATION_ID is not set in $env_file (infra/onprem/people.sh list prints it)" >&2; exit 2; }
  local backup=1
  if [ -n "$first" ]; then backup=""
  elif [ -z "$(setting BACKUP_DIR)" ] || [ -z "$(setting BACKUP_AGE_RECIPIENT)" ]; then
    [ "${RELEASE_WITHOUT_BACKUP:-}" = 1 ] || { echo "no backup is set up (BACKUP_DIR, BACKUP_AGE_RECIPIENT): a release takes one first. RELEASE_WITHOUT_BACKUP=1 releases without." >&2; exit 2; }
    backup=""
  fi
  if [ -z "$first" ]; then
    healthy >/dev/null 2>&1 || { echo "what runs now ($oldshort) is not healthy: fix that first (infra/onprem/health-signal.sh says what). Nothing was changed." >&2; exit 2; }
    echo "   running now: $oldshort, healthy. Releasing $short ($ref). $free GB free."
    [ "$old" != "$sha" ] || echo "   note: this release is the one running; it is built again and only what changed is replaced"
  else
    echo "   first installation of $short ($ref). $free GB free."
  fi
  if [ "$dry" = 1 ]; then
    echo "DRY RUN. The plan: build ${built[*]}; ${backup:+back up the database; }apply the migrations of $short; start it and wait; check it. $([ -n "$first" ] && echo "A first installation: there is nothing to go back to." || echo "On failure $oldshort is put back.") Nothing was changed."
    rm -f "${RELEASE_OWN_SCRIPT_FILE:-}"
    exit 0
  fi

  echo "== 2/6 build $short (the running release keeps serving)"
  # Not a local: the exit handler runs after main has returned, when a local of main no longer exists.
  local s; work="$(mktemp -d)"
  trap 'rm -rf "${work:-}" "${RELEASE_OWN_SCRIPT_FILE:-}"' EXIT
  if [ -z "$first" ]; then for s in "${built[@]}"; do docker tag "$project-$s:latest" "$project-$s:good-$oldshort" 2>/dev/null || true; done; fi
  local here; here="$(git rev-parse HEAD)"
  # The previous release's files and images, back as they were: the way out of every failure below.
  put_back() {
    git checkout --quiet --detach "$here"
    if [ -z "$first" ]; then for s in "${built[@]}"; do docker tag "$project-$s:good-$oldshort" "$project-$s:latest" 2>/dev/null || true; done; fi
  }
  git checkout --quiet --detach "$sha"
  compose build "${built[@]}" > "$work/build.log" 2>&1 || { tail -30 "$work/build.log" >&2; put_back; echo "the build of $short failed: nothing was replaced, $oldshort keeps running" >&2; exit 1; }

  if [ -n "$backup" ]; then
    echo "== 3/6 backup of the database"
    ENV_FILE="$env_file" COMPOSE_PROJECT="$project" BACKUP_PARTS=database bash infra/onprem/backup.sh | sed 's/^/   /' \
      || { put_back; echo "the backup failed: nothing was replaced, $oldshort keeps running" >&2; exit 1; }
  else
    if [ -n "$first" ]; then echo "== 3/6 backup of the database: not on a first installation"; else echo "== 3/6 backup of the database: skipped (RELEASE_WITHOUT_BACKUP=1)"; fi
  fi

  echo "== 4/6 migrations of $short"
  # In a container of the release's own Node version, on the database's network, from a copy of the release that the container
  # copies into itself: nothing is installed on this server and nothing is written to its disk. The connection is made from the
  # superuser password of the env file.
  mkdir -p "$work/export"; git archive "$sha" backend | tar -x -C "$work/export"
  python3 - "$env_file" "$work/migrate.env" <<'PY'
import sys, urllib.parse
password = [line.rstrip('\n').split('=', 1)[1] for line in open(sys.argv[1]) if line.startswith('POSTGRES_PASSWORD=')][-1]
open(sys.argv[2], 'w').write('APP_ENV=prd\nMIGRATE_DATABASE_URL=postgresql://postgres:%s@postgres:5432/postgres?sslmode=disable\n' % urllib.parse.quote(password, safe=''))
PY
  chmod 600 "$work/migrate.env"
  local node net
  node="$(sed -n 's/^FROM \(node:[^ ]*\) AS runtime$/\1/p' backend/Dockerfile | head -1)"
  net="$(docker inspect "$pg" --format '{{range $name, $_ := .NetworkSettings.Networks}}{{println $name}}{{end}}' | head -1)"
  docker run --rm --network "$net" --user "$(id -u):$(id -g)" -e HOME=/tmp -e npm_config_cache=/tmp/.npm \
    -v "$work/export/backend":/release/backend:ro -v "$work/migrate.env":/release/migrate.env:ro "$node" \
    sh -c 'cp -R /release/backend /tmp/backend && cd /tmp/backend && npm ci --legacy-peer-deps --no-audit --no-fund >/dev/null 2>&1 && npx ts-node -r tsconfig-paths/register scripts/migrate.ts --env prd --env-file /release/migrate.env --confirm' 2>&1 | sed 's/^/   /' \
    || { put_back; echo "a migration of $short failed: the database stays at its last good migration, nothing was replaced, $oldshort keeps running" >&2; exit 1; }
  # The data API learns of new tables and functions when it is told to read the schema again; harmless when nothing changed.
  local api; api="$(container postgrest)"
  [ -z "$api" ] || docker kill -s SIGUSR1 "$api" >/dev/null 2>&1 || true

  echo "== 5/6 start $short and wait for its health checks"
  rollback() {
    echo "!! $short did not come up healthy: putting ${oldshort:-nothing} back" >&2
    put_back
    if [ -z "$first" ]; then
      compose up -d --no-build --wait --wait-timeout 300 >/dev/null 2>&1 || true
      echo "the previous release ($oldshort) is running again. The database stays at the new migrations: if $oldshort cannot run on them, fix forward." >&2
    else
      echo "this was a first installation: nothing to go back to. The containers are left as they are for you to read their logs (infra/onprem/compose.sh logs)." >&2
    fi
    exit 1
  }
  compose up -d --no-build --wait --wait-timeout 300 > "$work/up.log" 2>&1 || { tail -15 "$work/up.log" >&2; rollback; }
  # A new server's file store has no bucket, and the app is not ready without one. Made here when it is missing; nothing otherwise.
  compose run --rm --no-deps -T backend node dist/cli/file-store-backup.js bucket 2>&1 | grep -v 'Container ' | sed 's/^/   /' || rollback

  echo "== 6/6 checks"
  local ok="" i
  for i in $(seq 1 24); do if healthy > "$work/health.log" 2>&1; then ok=1; break; fi; sleep 5; done
  [ -n "$ok" ] || { sed 's/^/   /' "$work/health.log" >&2; rollback; }
  sed 's/^/   /' "$work/health.log"
  printf '%s\n' "$sha" > .release-sha
  # Two generations are enough to go back to: older good-* images are removed.
  local tag
  for s in "${built[@]}"; do
    for tag in $(docker images "$project-$s" --format '{{.Tag}}' | grep '^good-' || true); do
      [ "$tag" = "good-$oldshort" ] || docker image rm "$project-$s:$tag" >/dev/null 2>&1 || true
    done
  done
  echo "DONE: $short ($ref) is running${oldshort:+ (was $oldshort; its images are kept as good-$oldshort)}."
}
main "$@"; exit $?
