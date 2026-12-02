#!/usr/bin/env bash
# Loads a customer's baseline (made by customer-database.sh) into the EMPTY database of their server, restores the record of the
# migrations it already contains, and sets the data API's role password. Run once on their server, after the data tier is up and
# before the stack starts (docs/runbooks/onprem-install.md).
#
#   infra/onprem/load-database.sh <baseline-dir>
#   [PG_CONTAINER=<name>] [COMPOSE_PROJECT=emithran-onprem] [ENV_FILE=env/onprem.env] [PG_HOST=postgres]
#
# It never empties anything: a database that already holds tables is left exactly as it is (only the role password is set again,
# so a changed password in the env file takes effect). The baseline's checksums are verified before a row is loaded.
set -Eeuo pipefail
dir="${1:?usage: load-database.sh <baseline-dir>}"
[ -f "$dir/SHA256SUMS" ] && [ -f "$dir/schema_migrations.csv" ] || { echo "$dir is not a customer baseline (no SHA256SUMS or no schema_migrations.csv)" >&2; exit 2; }
dir="$(cd "$dir" && pwd)"
here="$(cd "$(dirname "$0")" && pwd)"
env_file="${ENV_FILE:-env/onprem.env}"
[ -f "$env_file" ] || { echo "missing $env_file" >&2; exit 2; }
project="${COMPOSE_PROJECT:-emithran-onprem}"
pg="${PG_CONTAINER:-$(docker ps -q --filter "label=com.docker.compose.project=$project" --filter "label=com.docker.compose.service=postgres")}"
[ -n "$pg" ] || { echo "no running postgres container in the compose project $project (is the data tier started?)" >&2; exit 2; }

# Two values of the env file, read as text: the file is never executed.
setting() { sed -n "s/^$1=//p" "$env_file" | tail -1; }
postgres_password="$(setting POSTGRES_PASSWORD)"
authenticator_password="$(python3 -c 'import sys,urllib.parse as u; print(u.unquote(u.urlsplit(sys.argv[1]).password or ""))' "$(setting POSTGREST_DB_URI)")"
[ -n "$postgres_password" ] || { echo "POSTGRES_PASSWORD is not set in $env_file" >&2; exit 2; }
[ -n "$authenticator_password" ] || { echo "POSTGREST_DB_URI in $env_file names no password for the authenticator role" >&2; exit 2; }
enc() { python3 -c 'import sys,urllib.parse;print(urllib.parse.quote(sys.argv[1],safe=""))' "$1"; }
psql_() { docker exec -i "$pg" psql -U postgres -d postgres -v ON_ERROR_STOP=1 -q "$@"; }

(cd "$dir" && shasum -a 256 -c SHA256SUMS >/dev/null) || { echo "refusing: the baseline files do not match SHA256SUMS" >&2; exit 1; }

if [ "$(psql_ -Atc "select count(*) from information_schema.tables where table_schema = 'public'")" != "0" ]; then
  echo "the database already holds tables: left as it is"
else
  net="${DOCKER_NETWORK:-$(docker inspect "$pg" --format '{{range $name, $_ := .NetworkSettings.Networks}}{{println $name}}{{end}}' | head -1)}"
  echo "loading the baseline..."
  # With the tools of the server's own Postgres version (the baseline scripts' default is the version they were written against).
  POSTGRES_IMAGE="${POSTGRES_IMAGE:-$(docker inspect "$pg" --format '{{.Config.Image}}')}"; export POSTGRES_IMAGE
  DOCKER_NETWORK="$net" bash "$here/../../backend/scripts/baseline-load.sh" "$dir" "postgres://postgres:$(enc "$postgres_password")@${PG_HOST:-postgres}:5432/postgres" | tail -1
  echo "restoring the record of applied migrations..."
  # The same table the migration runner creates (backend/scripts/migrate.ts): invisible to the API roles.
  psql_ -c "CREATE TABLE public.schema_migrations (name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())" \
        -c "ALTER TABLE public.schema_migrations ENABLE ROW LEVEL SECURITY"
  psql_ -c "\\copy public.schema_migrations (name, checksum, applied_at) from stdin with (format csv)" < "$dir/schema_migrations.csv"
fi

echo "setting the data API role password..."
psql_ -v pw="$authenticator_password" >/dev/null <<'SQL'
select format('alter role authenticator with login password %L', :'pw') \gexec
SQL
echo "database ready: $(psql_ -Atc 'select count(*) from public.organizations') organization(s), $(psql_ -Atc 'select count(*) from public.schema_migrations') migrations recorded. Next: run the release's migrations, then infra/onprem/people.sh list."
