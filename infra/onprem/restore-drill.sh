#!/usr/bin/env bash
# Proves that a backup of a customer's server restores, without touching the server's database or its file store.
#
#   infra/onprem/restore-drill.sh <age-identity-file> [<stamp>]      default: the newest archive of each kind
#   BACKUP_PARTS=database ...                                        one part only (default: "database files")
#   [ENV_FILE=env/onprem.env]   where BACKUP_DIR is read from, unless BACKUP_DIR is given
#   [COMPOSE_PROJECT=emithran-onprem] [POSTGRES_IMAGE=<image>]
#
# The identity file is the PRIVATE key. It is brought for the drill and taken away again: it never stays on the server.
#   database  decrypted, checked against its checksums, and loaded by infra/onprem/load-database.sh into a throwaway Postgres
#             container this run creates and deletes (no published port). The load compares every table's row count with the backup's list.
#   files     decrypted and unpacked; every file is compared with the record the backup keeps of it (present, and of the recorded size).
# It says what the backup holds and ends with "restore drill ok" and exit code 0 only if every part restored. Without a <stamp>, a
# newest backup older than BACKUP_MAX_AGE_DAYS (default 2) fails the drill: the nightly backup has stopped.
# What is decrypted lives in a temporary folder that is removed when the run ends, however it ends.
set -Eeuo pipefail
identity="${1:?usage: restore-drill.sh <age-identity-file> [<stamp>]}"
wanted="${2:-}"
[ -r "$identity" ] || { echo "cannot read the identity file $identity" >&2; exit 2; }
identity="$(cd "$(dirname "$identity")" && pwd)/$(basename "$identity")"
command -v age >/dev/null || { echo "age is not installed (apt-get install age)" >&2; exit 2; }
cd "$(dirname "$0")/../.."

parts="${BACKUP_PARTS:-database files}"
backup_dir="${BACKUP_DIR:-}"
if [ -z "$backup_dir" ]; then
  env_file="${ENV_FILE:-env/onprem.env}"
  [ -f "$env_file" ] || { echo "missing $env_file (or give BACKUP_DIR)" >&2; exit 2; }
  backup_dir="$(sed -n 's/^BACKUP_DIR=//p' "$env_file" | tail -1)"
fi
[ -d "$backup_dir" ] || { echo "BACKUP_DIR is not a folder: '$backup_dir'" >&2; exit 2; }

# The Postgres the backup is loaded into is the one this server runs (or, with the stack down, the one its compose file names): a
# backup must restore on the version that made it, and a drill on another version proves nothing about this server.
running="$(docker ps -q --filter "label=com.docker.compose.project=${COMPOSE_PROJECT:-emithran-onprem}" --filter "label=com.docker.compose.service=postgres" | head -1)"
if [ -n "${POSTGRES_IMAGE:-}" ]; then IMAGE="$POSTGRES_IMAGE"
elif [ -n "$running" ]; then IMAGE="$(docker inspect "$running" --format '{{.Config.Image}}')"
else IMAGE="$(sed -n '/^  postgres:/,/^  [a-z]/s/^ *image: *//p' docker-compose.data.yml | head -1)"; fi
[ -n "$IMAGE" ] || { echo "cannot tell which Postgres this server runs (give POSTGRES_IMAGE)" >&2; exit 2; }
export POSTGRES_IMAGE="$IMAGE"
name="restore-drill-$$"
work="$(mktemp -d)"
trap 'docker rm -f "$name" >/dev/null 2>&1 || true; docker network rm "$name" >/dev/null 2>&1 || true; rm -rf "$work"' EXIT
fail() { echo "RESTORE DRILL FAILED: $1" >&2; exit 1; }

# The archive of a kind to try: the one of the given stamp, or the newest. Its age is checked only when none was asked for.
archive_of() {
  local kind="$1" file
  if [ -n "$wanted" ]; then file="$kind-$wanted.tar.age"; else file="$(ls -1 "$backup_dir" | grep -E "^$kind-[0-9]{8}T[0-9]{6}Z\\.tar\\.age$" | sort | tail -1 || true)"; fi
  [ -n "$file" ] && [ -f "$backup_dir/$file" ] || fail "no $kind archive${wanted:+ of $wanted} in $backup_dir"
  if [ -z "$wanted" ]; then
    python3 - "$file" "${BACKUP_MAX_AGE_DAYS:-2}" <<'PY' || fail "the newest $kind archive ($file) is older than ${BACKUP_MAX_AGE_DAYS:-2} days: the nightly backup has stopped"
import datetime, re, sys
stamp = re.search(r'-(\d{8}T\d{6})Z\.tar\.age$', sys.argv[1]).group(1)
made = datetime.datetime.strptime(stamp, '%Y%m%dT%H%M%S').replace(tzinfo=datetime.timezone.utc)
sys.exit(0 if datetime.datetime.now(datetime.timezone.utc) - made <= datetime.timedelta(days=float(sys.argv[2])) else 1)
PY
  fi
  printf '%s' "$file"
}
unpack() { # unpack <archive> <folder>: decrypts and unpacks; a wrong key or a damaged archive stops here
  mkdir -p "$2"
  age -d -i "$identity" "$backup_dir/$1" 2>"$work/age.err" | tar -C "$2" -xf - 2>"$work/tar.err" \
    || fail "$1 cannot be decrypted and unpacked ($(cat "$work/age.err" "$work/tar.err" 2>/dev/null | grep -v '^$' | head -1))"
}

for part in $parts; do
  case "$part" in
    database)
      file="$(archive_of db)"
      echo "== database: $file (into $(printf '%s' "$IMAGE" | cut -d@ -f1), as this server runs)"
      unpack "$file" "$work/database"
      [ -f "$work/database/db/SHA256SUMS" ] || fail "$file holds no database baseline"
      password="$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')"
      docker network create "$name" >/dev/null
      docker run -d --rm --name "$name" --network "$name" -e POSTGRES_PASSWORD="$password" --tmpfs "${POSTGRES_DATA_MOUNT:-/var/lib/postgresql/data}" "$IMAGE" >/dev/null
      for _ in $(seq 1 60); do docker exec "$name" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1 && break; sleep 1; done
      printf 'POSTGRES_PASSWORD=%s\nPOSTGREST_DB_URI=postgres://authenticator:%s@%s:5432/postgres\n' "$password" "$password" "$name" > "$work/drill.env"
      # The real restore path: the same loader that installs a server.
      PG_CONTAINER="$name" PG_HOST="$name" DOCKER_NETWORK="$name" ENV_FILE="$work/drill.env" bash infra/onprem/load-database.sh "$work/database/db" > "$work/load.log" 2>&1 \
        || { sed 's/^/   /' "$work/load.log" >&2; fail "the database of $file did not load"; }
      grep -q '^database ready: ' "$work/load.log" || fail "the loader did not finish for $file"
      q() { docker exec -i "$name" psql -U postgres -d postgres -At -v ON_ERROR_STOP=1 -c "$1"; }
      echo "   restored: $(q 'select count(*) from public.organizations') organization(s), $(q 'select count(*) from auth.users where email is not null') people with an email, $(q "select count(*) from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'") tables, $(q 'select count(*) from public.schema_migrations') migrations recorded"
      [ "$(q 'select count(*) from public.organizations')" -ge 1 ] || fail "the restored database holds no organization"
      ;;
    files)
      file="$(archive_of files)"
      echo "== files: $file"
      unpack "$file" "$work/files"
      [ -f "$work/files/mirror.json" ] || fail "$file holds no record of its files"
      python3 - "$work/files" <<'PY' || fail "the files of $file do not match their record"
import json, os, sys
root = sys.argv[1]
record = json.load(open(os.path.join(root, 'mirror.json')))
wrong = [name for name, entry in record.items() if not os.path.isfile(os.path.join(root, 'files', *name.split('/'))) or os.path.getsize(os.path.join(root, 'files', *name.split('/'))) != entry['size']]
on_disk = sum(len(files) for _, _, files in os.walk(os.path.join(root, 'files')))
if wrong or on_disk != len(record):
    print(f"   {len(wrong)} of {len(record)} recorded files are absent or of another size; {on_disk} files unpacked", file=sys.stderr)
    sys.exit(1)
print(f"   restored: {len(record)} files, {sum(entry['size'] for entry in record.values())} bytes, each present and of its recorded size")
PY
      ;;
    *) echo "BACKUP_PARTS names '$part': only database and files exist" >&2; exit 2 ;;
  esac
done
echo "restore drill ok ($parts)"
