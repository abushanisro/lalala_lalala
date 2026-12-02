#!/usr/bin/env bash
# Proves the nightly backup of a customer's server and its restore drill (infra/onprem/backup.sh, restore-drill.sh) on a throwaway
# Postgres in Docker, with a key pair made for the test. Needs Docker and age. No port is published.
#   bash infra/onprem/backup.test.sh
# The file store's side (what the mirror copies) is proven by backend/src/common/storage/file-store-mirror.spec.ts and, against a
# real store, by backend/test/storage/smoke.ts; here the files archive is made from a mirror folder as that code writes it.
set -euo pipefail
cd "$(dirname "$0")/../.."
command -v age >/dev/null && command -v age-keygen >/dev/null || { echo "age is not installed (apt-get install age)"; exit 2; }

# The server runs the Postgres of the data tier (docker-compose.data.yml), whatever version the dump scripts were written against:
# the backup and the drill must take the server's, or a newer server's backup does not restore.
IMAGE="$(sed -n '/^  postgres:/,/^  [a-z]/s/^ *image: *//p' docker-compose.data.yml | head -1)"
[ -n "$IMAGE" ] || { echo "no postgres image in docker-compose.data.yml"; exit 2; }
unset POSTGRES_IMAGE
NAME="backup-test-$$"
WORK="$(mktemp -d)"
trap 'docker rm -f "$NAME" >/dev/null 2>&1 || true; docker network rm "$NAME" >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
docker network create "$NAME" >/dev/null
docker run -d --rm --name "$NAME" --network "$NAME" -e POSTGRES_PASSWORD=test --tmpfs "${POSTGRES_DATA_MOUNT:-/var/lib/postgresql/data}" \
  --label "com.docker.compose.project=$NAME" --label com.docker.compose.service=postgres \
  -v "$PWD/backend/migrations":/migrations:ro "$IMAGE" >/dev/null
for _ in $(seq 1 60); do docker exec "$NAME" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1 && break; sleep 1; done
sql() { docker exec -i -e PGOPTIONS='-c client_min_messages=warning' "$NAME" psql -U postgres -d postgres -v ON_ERROR_STOP=1 -q -At "$@"; }

# The server's database: the auth tables of migration 930, one organization with a person and a part, and its migration record.
sql -f /migrations/930_postgres_compat.sql >/dev/null
sql >/dev/null <<'SQL'
INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ('a1111111-1111-4111-8111-111111111111', 'member@works.example', '{"full_name":"A Member"}');
CREATE TABLE public.organizations (id uuid PRIMARY KEY, name text NOT NULL, owner_id uuid NOT NULL REFERENCES auth.users (id));
CREATE TABLE public.bom_items (id serial PRIMARY KEY, organization_id uuid REFERENCES public.organizations (id), name text);
CREATE TABLE public.schema_migrations (name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now());
INSERT INTO public.organizations VALUES ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'The Works', 'a1111111-1111-4111-8111-111111111111');
INSERT INTO public.bom_items (organization_id, name) VALUES ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'a part only this server has');
INSERT INTO public.schema_migrations (name, checksum) VALUES ('930_postgres_compat.sql', 'c930'), ('1193_newest.sql', 'c1193');
SQL

age-keygen -o "$WORK/key.txt" 2>/dev/null
RECIPIENT="$(age-keygen -y "$WORK/key.txt")"
age-keygen -o "$WORK/other-key.txt" 2>/dev/null
mkdir "$WORK/disk"
env_file() { printf 'POSTGRES_PASSWORD=test\nBACKUP_DIR=%s\nBACKUP_AGE_RECIPIENT=%s\nBACKUP_KEEP_DAYS=14\n' "${1-$WORK/disk}" "${2-$RECIPIENT}" > "$WORK/server.env"; }
env_file
backup() { COMPOSE_PROJECT="$NAME" PG_HOST="$NAME" ENV_FILE="$WORK/server.env" BACKUP_WORK_DIR="$WORK/backup-work" BACKUP_PARTS="${BACKUP_PARTS:-database}" bash infra/onprem/backup.sh 2>&1; }
drill() { COMPOSE_PROJECT="$NAME" BACKUP_DIR="$WORK/disk" bash infra/onprem/restore-drill.sh "$@" 2>&1; }
archives() { ls -1A "$WORK/disk" | sort | sed -E 's/[0-9]{8}T[0-9]{6}Z/<stamp>/' | tr '\n' ' '; }

failed=0
check() { if [ "$2" = "$3" ]; then echo "  ok   $1"; else echo "  FAIL $1"; echo "       expected: $3"; echo "       got:      $2"; failed=1; fi; }

echo "a backup of the database"
log="$(backup)" || { echo "$log"; failed=1; }
check "one archive, under its final name, and the run says so" "$(archives)| $(printf '%s\n' "$log" | grep -c '^backup ok: ')" "db-<stamp>.tar.age | 1"
db="$(ls "$WORK/disk"/db-*.tar.age)"
check "it is encrypted: no table, name or address of the database can be read in it" "$(head -c 21 "$db") $(LC_ALL=C grep -a -c -e 'bom_items' -e 'member@works.example' -e 'only this server' "$db" || true)" "age-encryption.org/v1 0"
# pg_dump of an older version than the server copies the server's internal column options (pg_attver, from 17.12) into the dump,
# and no server of that older version loads it. The server's own pg_dump leaves them out.
check "the dump was taken with the server's own Postgres version" "$(age -d -i "$WORK/key.txt" "$db" | tar -xOf - db/db.dump | docker exec -i "$NAME" pg_restore -f - | grep -c 'pg_attver' || true)" "0"
check "the unencrypted copy it was made from is gone" "$(ls "$WORK/backup-work" | tr '\n' ' ')" ""
check "the working folder is this user's alone" "$(stat -c '%a' "$WORK/backup-work" 2>/dev/null || stat -f '%Lp' "$WORK/backup-work")" "700"

echo "the restore drill"
log="$(BACKUP_PARTS=database drill "$WORK/key.txt")" || { echo "$log"; failed=1; }
check "it loads the backup into the Postgres this server runs" "$(printf '%s\n' "$log" | grep -c "into $(printf '%s' "$IMAGE" | cut -d@ -f1), as this server runs")" "1"
check "the database archive loads into an empty database, with its people and its record of migrations" \
  "$(printf '%s\n' "$log" | grep -c -e 'restored: 1 organization(s), 1 people with an email, 3 tables, 2 migrations recorded' -e '^restore drill ok (database)$')" "2"
check "nothing of the drill is left running" "$(docker ps -a --format '{{.Names}}' | grep -c '^restore-drill-' || true)" "0"
log="$(BACKUP_PARTS=database drill "$WORK/other-key.txt" || true)"
check "another key does not open it" "$(printf '%s\n' "$log" | grep -c 'RESTORE DRILL FAILED: db-.* cannot be decrypted and unpacked')" "1"
log="$(drill "$WORK/key.txt" || true)"
check "a server that backs up its files fails the drill while it has no files archive" "$(printf '%s\n' "$log" | grep -c 'RESTORE DRILL FAILED: no files archive')" "1"

# A files archive, made as backup.sh makes it from the mirror folder (files/ and mirror.json).
mkdir -p "$WORK/mirror/files/bom-files/o/p/3d" "$WORK/mirror/files/avatars/u"
printf 'solid' > "$WORK/mirror/files/bom-files/o/p/3d/part.step"; printf 'face' > "$WORK/mirror/files/avatars/u/avatar.png"
printf '{"bom-files/o/p/3d/part.step":{"etag":"a","size":5},"avatars/u/avatar.png":{"etag":"b","size":4}}' > "$WORK/mirror/mirror.json"
stamp="$(basename "$db" | sed -E 's/^db-(.*)\.tar\.age$/\1/')"
tar -C "$WORK/mirror" -cf - . | age -r "$RECIPIENT" > "$WORK/disk/files-$stamp.tar.age"
log="$(drill "$WORK/key.txt")" || { echo "$log"; failed=1; }
check "with both archives the drill restores both and says what they hold" "$(printf '%s\n' "$log" | grep -c -e 'restored: 1 organization' -e 'restored: 2 files, 9 bytes, each present and of its recorded size' -e '^restore drill ok (database files)$')" "3"
log="$(drill "$WORK/key.txt" "$stamp")" || { echo "$log"; failed=1; }
check "a backup can be asked for by its stamp" "$(printf '%s\n' "$log" | grep -c "^restore drill ok")" "1"

printf 'soli' > "$WORK/mirror/files/bom-files/o/p/3d/part.step"
tar -C "$WORK/mirror" -cf - . | age -r "$RECIPIENT" > "$WORK/disk/files-$stamp.tar.age"
log="$(drill "$WORK/key.txt" || true)"
check "a files archive with a file that is not what its record says fails the drill" "$(printf '%s\n' "$log" | grep -c -e '1 of 2 recorded files are absent or of another size' -e 'RESTORE DRILL FAILED: the files of')" "2"
head -c 300 "$db" > "$WORK/disk/db-20990101T000000Z.tar.age"
log="$(BACKUP_PARTS=database drill "$WORK/key.txt" 20990101T000000Z || true)"
check "a database archive cut short fails the drill" "$(printf '%s\n' "$log" | grep -c 'RESTORE DRILL FAILED')" "1"
rm "$WORK/disk/db-20990101T000000Z.tar.age"
mv "$db" "$WORK/disk/db-20200101T000000Z.tar.age"
log="$(BACKUP_PARTS=database drill "$WORK/key.txt" || true)"
check "a newest backup that is old fails the drill: the nightly backup has stopped" "$(printf '%s\n' "$log" | grep -c 'is older than 2 days: the nightly backup has stopped')" "1"
log="$(BACKUP_PARTS=database drill "$WORK/key.txt" 20200101T000000Z)" || { echo "$log"; failed=1; }
check "asked for by its stamp, an old backup still restores" "$(printf '%s\n' "$log" | grep -c '^restore drill ok')" "1"

echo "old archives go, the newest of each kind stays"
rm -f "$WORK/disk"/*
for old in db-20200101T000000Z db-20200102T000000Z files-20200101T000000Z files-20200102T000000Z; do echo x > "$WORK/disk/$old.tar.age"; touch -t 202001020000 "$WORK/disk/$old.tar.age"; done
echo "not ours" > "$WORK/disk/their-own-file.txt"; touch -t 202001020000 "$WORK/disk/their-own-file.txt"
echo "half" > "$WORK/disk/.partial-db-20200103T000000Z.tar.age"
log="$(backup)" || { echo "$log"; failed=1; }
check "old database archives are removed once a new one exists; the newest files archive stays though it is old; a half-written archive is cleared; nothing else on the disk is touched" \
  "$(archives)" "db-<stamp>.tar.age files-<stamp>.tar.age their-own-file.txt "
check "the files archive that stayed is the newer of the two" "$(ls "$WORK/disk" | grep -c '^files-20200102T000000Z')" "1"

echo "it refuses, and writes nothing"
rm -f "$WORK/disk"/*
env_file "$WORK/disk" ""
log="$(backup || true)"
check "without a public key: nothing is ever written unencrypted" "$(printf '%s\n' "$log" | grep -c 'is not an age public key') $(archives)" "1 "
env_file "$WORK/disk" "not-a-key"
log="$(backup || true)"
check "with something that is not a public key" "$(printf '%s\n' "$log" | grep -c 'is not an age public key') $(archives)" "1 "
env_file "$WORK/no-such-disk"
log="$(backup || true)"
check "when the backup disk is not there (it never makes the folder: an unmounted disk must not fill the server's own)" "$(printf '%s\n' "$log" | grep -c 'must be an existing folder') $(ls "$WORK" | grep -c no-such-disk || true)" "1 0"
env_file
log="$(BACKUP_PARTS="database everything" backup || true)"
check "when asked for a part that does not exist" "$(printf '%s\n' "$log" | grep -c "only database and files exist") $(archives)" "1 "
log="$(PG_HOST=nowhere.invalid COMPOSE_PROJECT="$NAME" ENV_FILE="$WORK/server.env" BACKUP_WORK_DIR="$WORK/backup-work" BACKUP_PARTS=database bash infra/onprem/backup.sh 2>&1 || true)"
check "a run that cannot read the database leaves no archive and says no backup was completed" "$(printf '%s\n' "$log" | grep -c 'no backup was completed by this run') $(printf '%s\n' "$log" | grep -c '^backup ok') $(archives)" "1 0 "

exit $failed
