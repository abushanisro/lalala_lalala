#!/usr/bin/env bash
# Builds the database a customer's own server starts from: every reference table whole, ONE organization's own rows (its projects,
# BOMs, parts and costs), and nothing of anyone else. The result is a baseline (backend/scripts/baseline-load.sh loads it on their server).
#
#   infra/onprem/customer-database.sh <source-connection-url> <organization-id> <output-dir>
#   SOURCE_DOCKER_NETWORK=<net> ...     only when the source database is another container
#
# It is safe to point at a live database: the source is only read (a baseline is taken of it). Everything that removes rows happens
# inside a throwaway Postgres container that this run creates and deletes, with no published port; no other database is ever written.
#
# What each table keeps is in customer-database-tables.tsv. A table that is not listed there stops the run before anything is
# removed, and so does a result that still holds another organization's row, a second organization, or a row whose parent is gone.
# People: only the organization's active members keep their email and name; everyone else keeps an id and nothing else (rows they
# own stay valid), and is on no list that lets them sign in.
#
# Two things are written: <output-dir> (what goes to the customer) and <output-dir>.report.txt (what was removed, table by table).
# The report stays with us: its row counts are about the other organizations of the source.
# <output-dir>/files.txt lists the files the kept rows name (organization-files.sql). The files themselves are not in a database:
# `npm run organization-files -- export <output-dir>` (backend/) copies them from the file store into <output-dir>/files.
set -Eeuo pipefail
source_url="${1:?usage: customer-database.sh <source-connection-url> <organization-id> <output-dir>}"
organization="${2:?usage: customer-database.sh <source-connection-url> <organization-id> <output-dir>}"
out="${3:?usage: customer-database.sh <source-connection-url> <organization-id> <output-dir>}"
printf '%s' "$organization" | grep -Eq '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' || { echo "not an organization id: $organization" >&2; exit 2; }
[ ! -e "$out" ] && [ ! -e "$out.report.txt" ] || { echo "refusing: $out or $out.report.txt already exists" >&2; exit 2; }

here="$(cd "$(dirname "$0")" && pwd)"
scripts="$here/../../backend/scripts"
IMAGE="${POSTGRES_IMAGE:-postgres:17-alpine@sha256:266d3c257594e195b309ae9d1805e54c788f1d7b375f56bf6c367aac6c917e7b}"
name="customer-database-$$"
work="$(mktemp -d)"
# A run that stops while it writes leaves no half-made folder behind: what is there is complete, or is not there.
writing=""; finished=""
trap 'docker rm -f "$name" >/dev/null 2>&1 || true; docker network rm "$name" >/dev/null 2>&1 || true; rm -rf "$work"; if [ -n "$writing" ] && [ -z "$finished" ]; then rm -rf "$out" "$out.report.txt"; fi' EXIT
# Known only to this run, for a container nothing else can reach.
password="$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')"
inside="postgres://postgres:$password@$name:5432/postgres"

echo "== 1/5 a copy of the source (the source is only read)"
DOCKER_NETWORK="${SOURCE_DOCKER_NETWORK:-}" bash "$scripts/baseline-dump.sh" "$source_url" "$work/source" | tail -1

echo "== 2/5 a throwaway database, loaded with that copy"
docker network create "$name" >/dev/null
docker run -d --rm --name "$name" --network "$name" -e POSTGRES_PASSWORD="$password" --tmpfs "${POSTGRES_DATA_MOUNT:-/var/lib/postgresql/data}" "$IMAGE" >/dev/null
for _ in $(seq 1 60); do docker exec "$name" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1 && break; sleep 1; done
DOCKER_NETWORK="$name" bash "$scripts/baseline-load.sh" "$work/source" "$inside" | tail -1

echo "== 3/5 keep the reference data and organization $organization; remove everyone else's rows"
{
  echo "create temp table classes(name text primary key, class text not null check (class in ('reference', 'tenant', 'empty', 'special'))) on commit preserve rows;"
  echo "copy classes from stdin;"
  grep -v '^#' "$here/customer-database-tables.tsv" | grep -v '^[[:space:]]*$'
  echo '\.'
  cat "$here/keep-one-organization.sql"
} | docker exec -i "$name" psql -U postgres -d postgres -v ON_ERROR_STOP=1 -At -q -v keep="$organization" > "$work/report.txt" 2>&1 || { cat "$work/report.txt" >&2; echo "nothing was written to $out" >&2; exit 1; }
sed 's/^/   /' "$work/report.txt"

echo "== 4/5 checks on what is left"
check() { grep -Fqx "$1" "$work/report.txt" || { echo "FAILED: expected the line \"$1\"; nothing was written to $out" >&2; exit 1; }; echo "   ok: $1"; }
check "organizations: 1"
check "rows stamped with another organization: 0"
check "rows with no parent in all: 0"

echo "== 5/5 the customer's baseline"
writing=1
DOCKER_NETWORK="$name" bash "$scripts/baseline-dump.sh" "$inside" "$out" | tail -1
cp "$work/report.txt" "$out.report.txt"
# The files the kept rows name, read from the reduced copy itself: nothing of another organization can be on the list.
docker exec -i "$name" psql -U postgres -d postgres -v ON_ERROR_STOP=1 -At -q < "$here/organization-files.sql" > "$out/files.txt" 2> "$work/files.err" \
  || { cat "$work/files.err" >&2; echo "nothing was written to $out" >&2; exit 1; }
# Which migrations the source has applied. A baseline does not carry that record, and without it the customer's server would replay
# every migration since the first baseline onto a schema that already has them (old ones fail on it). load-database.sh restores it,
# so a release applies only what is newer.
net=(); [ -z "${SOURCE_DOCKER_NETWORK:-}" ] || net=(--network "$SOURCE_DOCKER_NETWORK")
docker run --rm -i ${net[@]+"${net[@]}"} -e SRC="$source_url" "$IMAGE" sh -c 'psql "$SRC" -v ON_ERROR_STOP=1 -q -c "\\copy (select name, checksum, applied_at from public.schema_migrations order by name) to stdout with (format csv)"' > "$out/schema_migrations.csv"
test -s "$out/schema_migrations.csv" || { echo "the source has no migration record: $out is not usable" >&2; exit 1; }
(cd "$out" && shasum -a 256 schema_migrations.csv files.txt >> SHA256SUMS)
echo "   files named by the kept rows: $(wc -l < "$out/files.txt" | tr -d ' ') (the list is files.txt; copy them with: npm run organization-files -- export $out)"
echo "   migration record: $(wc -l < "$out/schema_migrations.csv" | tr -d ' ') migrations, the newest $(cut -d, -f1 "$out/schema_migrations.csv" | sort -n | tail -1)"
finished=1
echo "done: $out (load it on their server with infra/onprem/load-database.sh). What was removed: $out.report.txt (keep it here, not on their server)."
