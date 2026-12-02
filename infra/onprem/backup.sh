#!/usr/bin/env bash
# Nightly backup of a customer's server: its database and every stored file, encrypted, onto their backup disk.
#
#   infra/onprem/backup.sh              from the app folder; a systemd timer runs it every night (docs/runbooks/onprem-install.md)
#   BACKUP_PARTS=database ...           one part only (default: "database files")
#   [ENV_FILE=env/onprem.env] [COMPOSE_PROJECT=emithran-onprem] [PG_CONTAINER=<name>] [PG_HOST=postgres] [BACKUP_WORK_DIR=<app>/backup-work]
#
# Settings, in the env file (read as text, never executed):
#   BACKUP_DIR             where the archives go: a folder on their second disk or share. It must exist.
#   BACKUP_AGE_RECIPIENT   the age PUBLIC key every archive is encrypted with. Without it nothing is written.
#   BACKUP_KEEP_DAYS       how many days archives are kept (default 14). The newest of each kind is always kept.
#   BACKUP_HEARTBEAT_URL   optional. Called only after everything succeeded, so a missing call means a missing backup.
#
# One run <stamp> (UTC) writes:
#   db-<stamp>.tar.age      a baseline of the database (backend/scripts/baseline-dump.sh) with its record of applied migrations: the
#                           folder infra/onprem/load-database.sh loads, so a restore is the same proven path as the installation.
#   files-<stamp>.tar.age   every file of the file store. A working copy on this disk (<work>/files-mirror) is first brought up to
#                           date, reading only new or changed files, and is then archived whole.
# An archive carries its name only once it is complete (it is written as .partial-<name> first), and nothing is ever written
# unencrypted to BACKUP_DIR. The private key is not on this server: we hold it, and so does their IT. It is needed only to restore
# (infra/onprem/restore-drill.sh proves a backup restores).
set -Eeuo pipefail
trap 'echo "backup.sh failed at line $LINENO: no backup was completed by this run" >&2' ERR
cd "$(dirname "$0")/../.."

env_file="${ENV_FILE:-env/onprem.env}"
[ -f "$env_file" ] || { echo "missing $env_file" >&2; exit 2; }
setting() { sed -n "s/^$1=//p" "$env_file" | tail -1; }
project="${COMPOSE_PROJECT:-emithran-onprem}"
parts="${BACKUP_PARTS:-database files}"
backup_dir="$(setting BACKUP_DIR)"
recipient="$(setting BACKUP_AGE_RECIPIENT)"
keep_days="$(setting BACKUP_KEEP_DAYS)"; keep_days="${keep_days:-14}"
heartbeat="$(setting BACKUP_HEARTBEAT_URL)"

command -v age >/dev/null || { echo "age is not installed (apt-get install age)" >&2; exit 2; }
printf '%s' "$recipient" | grep -Eq '^age1[0-9a-z]{20,}$' || { echo "BACKUP_AGE_RECIPIENT in $env_file is not an age public key (age1...): backups are never written unencrypted" >&2; exit 2; }
[ -n "$backup_dir" ] && [ -d "$backup_dir" ] && [ -w "$backup_dir" ] || { echo "BACKUP_DIR in $env_file must be an existing folder this user can write to (their backup disk): '$backup_dir'" >&2; exit 2; }
printf '%s' "$keep_days" | grep -Eq '^[1-9][0-9]{0,3}$' || { echo "BACKUP_KEEP_DAYS must be a number of days: '$keep_days'" >&2; exit 2; }
for part in $parts; do case "$part" in database|files) ;; *) echo "BACKUP_PARTS names '$part': only database and files exist" >&2; exit 2 ;; esac; done

work="${BACKUP_WORK_DIR:-$PWD/backup-work}"
mkdir -p "$work"; chmod 700 "$work"
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
enc() { python3 -c 'import sys,urllib.parse;print(urllib.parse.quote(sys.argv[1],safe=""))' "$1"; }

# stdin -> BACKUP_DIR/<name>, encrypted. The name appears only when the whole archive is written.
encrypt_to() {
  local name="$1" partial="$backup_dir/.partial-$1" size
  age -r "$recipient" > "$partial"
  size="$(wc -c < "$partial" | tr -d ' ')"
  [ "$size" -gt 512 ] || { rm -f "$partial"; echo "the archive $name is suspiciously small ($size bytes): not kept" >&2; return 1; }
  mv "$partial" "$backup_dir/$name"
  echo "   $name ($size bytes, encrypted)"
}
rm -f "$backup_dir"/.partial-*   # what a run that died left behind

for part in $parts; do
  if [ "$part" = database ]; then
    echo "== database"
    pg="${PG_CONTAINER:-$(docker ps -q --filter "label=com.docker.compose.project=$project" --filter "label=com.docker.compose.service=postgres")}"
    [ -n "$pg" ] || { echo "no running postgres container in the compose project $project" >&2; exit 2; }
    postgres_password="$(setting POSTGRES_PASSWORD)"
    [ -n "$postgres_password" ] || { echo "POSTGRES_PASSWORD is not set in $env_file" >&2; exit 2; }
    net="${DOCKER_NETWORK:-$(docker inspect "$pg" --format '{{range $name, $_ := .NetworkSettings.Networks}}{{println $name}}{{end}}' | head -1)}"
    rm -rf "$work/db"
    # Dumped with the server's own Postgres version. An older pg_dump copies column options of a newer server into the dump, and
    # then no server of the older version loads it (17.11 against 17.12 did exactly that).
    POSTGRES_IMAGE="$(docker inspect "$pg" --format '{{.Config.Image}}')"; export POSTGRES_IMAGE
    DOCKER_NETWORK="$net" bash backend/scripts/baseline-dump.sh "postgres://postgres:$(enc "$postgres_password")@${PG_HOST:-postgres}:5432/postgres" "$work/db" | tail -1 | sed 's/^/   /'
    # Which migrations this database has: a baseline does not carry that, and load-database.sh needs it (it refuses a folder without).
    docker exec -i "$pg" psql -U postgres -d postgres -v ON_ERROR_STOP=1 -q -c "\\copy (select name, checksum, applied_at from public.schema_migrations order by name) to stdout with (format csv)" > "$work/db/schema_migrations.csv"
    test -s "$work/db/schema_migrations.csv" || { echo "the database has no record of applied migrations: not backed up" >&2; exit 1; }
    (cd "$work/db" && shasum -a 256 schema_migrations.csv >> SHA256SUMS)
    tar -C "$work" -cf - db | encrypt_to "db-$stamp.tar.age"
    rm -rf "$work/db"   # the unencrypted copy does not stay
  fi
  if [ "$part" = files ]; then
    echo "== files"
    mkdir -p "$work/files-mirror"
    # In the backend's own container, as this user (so the working copy is this user's): it sees the store the backend sees.
    docker compose -p "$project" -f docker-compose.prod.yml -f docker-compose.data.yml -f docker-compose.onprem.yml --env-file "$env_file" \
      run --rm --no-deps -T --user "$(id -u):$(id -g)" -v "$work/files-mirror":/mirror backend node dist/cli/file-store-backup.js mirror /mirror | sed 's/^/   /'
    tar -C "$work/files-mirror" -cf - . | encrypt_to "files-$stamp.tar.age"
  fi
done

# Old archives go; the newest of each kind stays whatever its age (a server that was off for a month keeps its last backup).
for kind in db files; do
  newest="$(ls -1 "$backup_dir" | grep -E "^$kind-[0-9]{8}T[0-9]{6}Z\\.tar\\.age$" | sort | tail -1 || true)"
  [ -n "$newest" ] || continue
  find "$backup_dir" -maxdepth 1 -type f -name "$kind-*.tar.age" ! -name "$newest" -mtime +"$keep_days" -print -delete | sed 's/^/   removed (older than '"$keep_days"' days): /'
done

[ -z "$heartbeat" ] || curl -fsS -m 15 "$heartbeat" >/dev/null
echo "backup ok: $stamp ($parts) in $backup_dir"
