#!/usr/bin/env bash
# Proves a customer's starting database on throwaway Postgres containers in Docker, with two organizations in a small schema shaped
# like the real one: first the rule that removes rows (keep-one-organization.sql), then the whole way, customer-database.sh on a
# source and load-database.sh on an empty server. No port is published.
#   bash infra/onprem/customer-database.test.sh
set -euo pipefail
cd "$(dirname "$0")/../.."

IMAGE="${POSTGRES_IMAGE:-postgres:17-alpine@sha256:266d3c257594e195b309ae9d1805e54c788f1d7b375f56bf6c367aac6c917e7b}"
NAME="customer-database-test-$$"     # the source, and the network both containers are on
SERVER="$NAME-server"                # the customer's empty database, found by its compose labels as on their server
WORK="$(mktemp -d)"
trap 'docker rm -f "$NAME" "$SERVER" >/dev/null 2>&1 || true; docker network rm "$NAME" >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
docker network create "$NAME" >/dev/null
docker run -d --rm --name "$NAME" --network "$NAME" -e POSTGRES_PASSWORD=test --tmpfs "${POSTGRES_DATA_MOUNT:-/var/lib/postgresql/data}" \
  -v "$PWD/backend/migrations":/migrations:ro "$IMAGE" >/dev/null
docker run -d --rm --name "$SERVER" --network "$NAME" --network-alias postgres -e POSTGRES_PASSWORD=server-test \
  --label "com.docker.compose.project=$NAME" --label com.docker.compose.service=postgres \
  --tmpfs "${POSTGRES_DATA_MOUNT:-/var/lib/postgresql/data}" "$IMAGE" >/dev/null
for c in "$NAME" "$SERVER"; do
  for _ in $(seq 1 60); do docker exec "$c" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1 && break; sleep 1; done
done
# Notices (a role that already exists, a database that does not yet) are not results.
admin() { docker exec -i -e PGOPTIONS='-c client_min_messages=warning' "$NAME" psql -U postgres -d postgres -v ON_ERROR_STOP=1 -q -At "$@"; }
quiet() { local db="$1"; shift; docker exec -i -e PGOPTIONS='-c client_min_messages=warning' "$NAME" psql -U postgres -d "$db" -v ON_ERROR_STOP=1 -q "$@" >/dev/null; }

KEEP=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa
OTHER=bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb

# A database per case, each from the same fixture: the auth tables of migration 930, then tables with the columns the rule decides by.
fixture() {
  admin -c "DROP DATABASE IF EXISTS $1" -c "CREATE DATABASE $1" >/dev/null
  quiet "$1" -f /migrations/930_postgres_compat.sql
  quiet "$1" <<SQL
CREATE TABLE auth.link_events (id bigserial PRIMARY KEY, email text);
INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
  ('a1111111-1111-4111-8111-111111111111', 'member@kept.example', '{"full_name":"Kept Member"}'),
  ('b1111111-1111-4111-8111-111111111111', 'person@other.example', '{"full_name":"Other Person"}'),
  ('c1111111-1111-4111-8111-111111111111', 'reference-owner@other.example', '{"full_name":"Owner Of Reference Rows"}');
INSERT INTO auth.external_identities (provider_id, user_id) VALUES ('auth0|kept', 'a1111111-1111-4111-8111-111111111111'), ('auth0|other', 'b1111111-1111-4111-8111-111111111111');
INSERT INTO auth.link_events (email) VALUES ('person@other.example'), ('member@kept.example');
CREATE TABLE public.organizations (id uuid PRIMARY KEY, name text NOT NULL, owner_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE);
CREATE TABLE public.organization_members (id serial PRIMARY KEY, organization_id uuid NOT NULL REFERENCES public.organizations (id) ON DELETE CASCADE, user_id uuid REFERENCES auth.users (id) ON DELETE CASCADE, role text NOT NULL, status text);
CREATE TABLE public.authorized_users (email text PRIMARY KEY, is_active boolean DEFAULT true);
CREATE TABLE public.user_profiles (user_id uuid PRIMARY KEY REFERENCES auth.users (id) ON DELETE CASCADE, display_name text, avatar_url text);
CREATE TABLE public.platform_admins (user_id uuid PRIMARY KEY, granted_by uuid NOT NULL);
CREATE TABLE public.workspaces (id serial PRIMARY KEY, organization_id uuid NOT NULL REFERENCES public.organizations (id) ON DELETE CASCADE, name text);
CREATE TABLE public.projects (id serial PRIMARY KEY, organization_id uuid REFERENCES public.organizations (id), user_id uuid REFERENCES auth.users (id) ON DELETE CASCADE, name text);
CREATE TABLE public.boms (id serial PRIMARY KEY, organization_id uuid REFERENCES public.organizations (id), project_id int REFERENCES public.projects (id), name text);
CREATE TABLE public.bom_items (id serial PRIMARY KEY, organization_id uuid, bom_id int REFERENCES public.boms (id), name text, file_3d_path text, file_2d_path text, thumbnail_url text);
-- older rows carry no organization_id: they belong to an organization only through their part
CREATE TABLE public.process_cost_records (id serial PRIMARY KEY, organization_id uuid REFERENCES public.organizations (id), bom_item_id int REFERENCES public.bom_items (id), calculator_id int, total numeric);
-- no organization_id at all: by its part alone
CREATE TABLE public.feature_tolerances (id serial PRIMARY KEY, bom_item_id int REFERENCES public.bom_items (id), note text);
-- by its person alone
CREATE TABLE public.bom_item_stars (id serial PRIMARY KEY, user_id uuid REFERENCES auth.users (id) ON DELETE CASCADE, item int);
-- files: a row names its file in the file store by a key
CREATE TABLE public.cad_uploads (id serial PRIMARY KEY, organization_id uuid NOT NULL REFERENCES public.organizations (id), storage_path text, source_deleted_at timestamptz);
CREATE TABLE public.model_previews (source_path text, organization_id uuid NOT NULL REFERENCES public.organizations (id), mesh_path text, poster_path text, PRIMARY KEY (source_path, organization_id));
-- reference: whole, whoever owns a row; only a row stamped with another organization goes
CREATE TABLE public.calculators (id serial PRIMARY KEY, organization_id uuid REFERENCES public.organizations (id), user_id uuid REFERENCES auth.users (id) ON DELETE CASCADE, name text);
CREATE TABLE public.mhr_records (id serial PRIMARY KEY, organization_id uuid, user_id uuid, process_group text);
CREATE TABLE public.exchange_rates (id serial PRIMARY KEY, code text);
-- not carried
CREATE TABLE public.vendors (id serial PRIMARY KEY, organization_id uuid, company_email text);
CREATE TABLE public.audit_events (id serial PRIMARY KEY, actor_id uuid, what text);
CREATE TABLE public.schema_migrations (name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now());
INSERT INTO public.schema_migrations (name, checksum) VALUES ('930_postgres_compat.sql', 'c930'), ('1192_newest.sql', 'c1192');
INSERT INTO public.organizations VALUES ('$KEEP', 'Kept Works', 'a1111111-1111-4111-8111-111111111111'), ('$OTHER', 'Other Works', 'b1111111-1111-4111-8111-111111111111');
INSERT INTO public.organization_members (organization_id, user_id, role, status) VALUES ('$KEEP', 'a1111111-1111-4111-8111-111111111111', 'owner', 'active'), ('$OTHER', 'b1111111-1111-4111-8111-111111111111', 'owner', 'active');
INSERT INTO public.authorized_users VALUES ('member@kept.example'), ('person@other.example');
INSERT INTO public.user_profiles VALUES ('a1111111-1111-4111-8111-111111111111', 'Kept', 'a1111111-1111-4111-8111-111111111111/avatar.png'), ('b1111111-1111-4111-8111-111111111111', 'Other', 'b1111111-1111-4111-8111-111111111111/avatar.png');
INSERT INTO public.platform_admins VALUES ('b1111111-1111-4111-8111-111111111111', 'b1111111-1111-4111-8111-111111111111');
INSERT INTO public.workspaces (organization_id, name) VALUES ('$KEEP', 'Default'), ('$OTHER', 'Default');
INSERT INTO public.projects (organization_id, user_id, name) VALUES ('$KEEP', 'a1111111-1111-4111-8111-111111111111', 'kept project'), ('$OTHER', 'b1111111-1111-4111-8111-111111111111', 'other project');
INSERT INTO public.boms (organization_id, project_id, name) VALUES ('$KEEP', 1, 'kept bom'), ('$OTHER', 2, 'other bom'), (NULL, 2, 'other bom without a stamp');
INSERT INTO public.bom_items (organization_id, bom_id, name, file_3d_path, file_2d_path, thumbnail_url) VALUES
  ('$KEEP', 1, 'kept part', 'kept/3d/part.step', '', 'data:image/png;base64,AAAA'),
  (NULL, 1, 'kept part without a stamp', 'kept/3d/old part.stl', 'https://elsewhere.example/drawing.pdf', NULL),
  ('$OTHER', 2, 'other part', 'other/3d/part.step', 'other/2d/part.pdf', NULL),
  (NULL, 3, 'other part without a stamp', 'other/3d/old part.stl', NULL, NULL);
INSERT INTO public.cad_uploads (organization_id, storage_path, source_deleted_at) VALUES ('$KEEP', 'cad-uploads/kept/pack.zip', NULL), ('$KEEP', 'cad-uploads/kept/removed after import.zip', now()), ('$OTHER', 'cad-uploads/other/pack.zip', NULL);
INSERT INTO public.model_previews VALUES ('kept/3d/part.step', '$KEEP', 'kept/3d/part.stl', 'kept/3d/part.webp'), ('other/3d/part.step', '$OTHER', 'other/3d/part.stl', 'other/3d/part.webp');
INSERT INTO public.calculators (organization_id, user_id, name) VALUES (NULL, NULL, 'reference'), (NULL, 'c1111111-1111-4111-8111-111111111111', 'reference owned by a person'), ('$KEEP', 'a1111111-1111-4111-8111-111111111111', 'kept own'), ('$OTHER', 'b1111111-1111-4111-8111-111111111111', 'other own');
INSERT INTO public.process_cost_records (organization_id, bom_item_id, calculator_id, total) VALUES ('$KEEP', 1, 1, 10), (NULL, 2, 2, 11), ('$OTHER', 3, 4, 20), (NULL, 4, 1, 21), (NULL, NULL, 1, 99);
INSERT INTO public.feature_tolerances (bom_item_id, note) VALUES (1, 'kept'), (3, 'other'), (4, 'other');
INSERT INTO public.bom_item_stars (user_id, item) VALUES ('a1111111-1111-4111-8111-111111111111', 1), ('b1111111-1111-4111-8111-111111111111', 3);
INSERT INTO public.mhr_records (organization_id, process_group) VALUES (NULL, 'Machining'), (NULL, 'Sheet Metal'), ('$OTHER', 'Machining');
INSERT INTO public.exchange_rates (code) VALUES ('INR'), ('EUR');
INSERT INTO public.vendors (organization_id, company_email) VALUES ('$KEEP', 'sales@supplier.example'), ('$OTHER', 'sales@supplier.example');
INSERT INTO public.audit_events (actor_id, what) VALUES ('b1111111-1111-4111-8111-111111111111', 'signed in');
SQL
}

CLASSES="organizations special
organization_members special
authorized_users special
user_profiles special
platform_admins special
workspaces tenant
projects tenant
boms tenant
bom_items tenant
process_cost_records tenant
feature_tolerances tenant
bom_item_stars tenant
cad_uploads tenant
model_previews tenant
calculators reference
mhr_records reference
exchange_rates reference
vendors empty
audit_events empty
schema_migrations special"

reduce() { # reduce <database> <organization> ["<table> <class>" replacing that table's line]: the rule, with the classification above
  local classes="$CLASSES"
  [ -z "${3:-}" ] || classes="$(printf '%s\n' "$CLASSES" | grep -v "^${3%% *} "; printf '%s\n' "$3")"
  {
    echo "create temp table classes(name text primary key, class text not null) on commit preserve rows;"
    echo "copy classes from stdin;"
    printf '%s\n' "$classes" | tr ' ' '\t'
    echo '\.'
    cat infra/onprem/keep-one-organization.sql
  } | docker exec -i "$NAME" psql -U postgres -d "$1" -v ON_ERROR_STOP=1 -At -q -v keep="$2" 2>&1
}
value() { docker exec -i "${CONTAINER:-$NAME}" psql -U postgres -d "$1" -At -q -c "$2"; }
# Everything the rule may change, as one line.
state() {
  value "$1" "select concat_ws(' | ',
    'organizations ' || (select string_agg(name, ',' order by name) from public.organizations),
    'projects ' || (select string_agg(name, ',' order by id) from public.projects),
    'boms ' || (select count(*) from public.boms), 'parts ' || (select string_agg(name, ',' order by id) from public.bom_items),
    'cost totals ' || (select coalesce(string_agg(total::text, ',' order by id), '-') from public.process_cost_records),
    'tolerances ' || (select count(*) from public.feature_tolerances), 'stars ' || (select count(*) from public.bom_item_stars),
    'calculators ' || (select string_agg(name, ',' order by id) from public.calculators),
    'machines ' || (select count(*) from public.mhr_records), 'rates ' || (select count(*) from public.exchange_rates),
    'vendors ' || (select count(*) from public.vendors), 'audit ' || (select count(*) from public.audit_events))"
}

failed=0
check() { if [ "$2" = "$3" ]; then echo "  ok   $1"; else echo "  FAIL $1"; echo "       expected: $3"; echo "       got:      $2"; failed=1; fi; }

echo "one organization is kept"
fixture kept
report="$(reduce kept "$KEEP")"
check "its own rows stay, by its stamp or by the part, BOM or project they hang from; the other organization's go, stamped or not" "$(state kept)" \
  "organizations Kept Works | projects kept project | boms 1 | parts kept part,kept part without a stamp | cost totals 10,11 | tolerances 1 | stars 1 | calculators reference,reference owned by a person,kept own | machines 2 | rates 2 | vendors 0 | audit 0"
check "the report ends with the three facts the script checks" "$(printf '%s\n' "$report" | grep -cFx -e 'organizations: 1' -e 'rows stamped with another organization: 0' -e 'rows with no parent in all: 0')" "3"
check "members keep their email, name and sign-in link; everyone else keeps an id and nothing else" \
  "$(value kept "select string_agg(coalesce(email, '(none)') || ' ' || raw_user_meta_data::text || ' links ' || (select count(*) from auth.external_identities i where i.user_id = u.id), ' ; ' order by id) from auth.users u")" \
  'member@kept.example {"full_name": "Kept Member"} links 1 ; (none) {} links 0 ; (none) {} links 0'
check "only members are on the list that lets a person sign in, nobody is a platform administrator, and the sign-in log is empty" \
  "$(value kept "select (select string_agg(email, ',') from public.authorized_users) || ' | admins ' || (select count(*) from public.platform_admins) || ' | log ' || (select count(*) from auth.link_events) || ' | profiles ' || (select count(*) from public.user_profiles)")" \
  "member@kept.example | admins 0 | log 0 | profiles 1"
check "a reference row owned by a person who is not a member stays valid: its owner's id is still there" \
  "$(value kept "select count(*) from public.calculators c join auth.users u on u.id = c.user_id where c.name = 'reference owned by a person'")" "1"
fixture older
out="$(reduce older "$KEEP" 'not_made_yet empty')"
check "a listed table this database does not have yet is skipped and named" "$(printf '%s\n' "$out" | grep -cFx -e 'listed but not in this database (1): not_made_yet' -e 'organizations: 1')" "2"

echo "it stops before anything is removed"
fixture unlisted
before="$(state unlisted)"
quiet unlisted -c "CREATE TABLE public.something_new (id int)"
out="$(reduce unlisted "$KEEP" || true)"
check "when a table has no class, and says which" "$(printf '%s' "$out" | grep -c 'tables with no class (classify them first): something_new')" "1"
check "leaving every row where it was" "$(state unlisted)" "$before"
fixture unknown
out="$(reduce unknown cccccccc-cccc-4ccc-8ccc-cccccccccccc || true)"
check "when the organization is not in the database" "$(printf '%s' "$out" | grep -c 'is not in this database')" "1"
check "leaving every row where it was" "$(state unknown)" "$before"

echo "a row whose parent is gone is found, not shipped"
fixture orphan
out="$(reduce orphan "$KEEP" 'feature_tolerances reference' || true)"
check "a table wrongly classed as reference keeps rows of removed parts, and the report counts them" "$(printf '%s\n' "$out" | grep -c 'rows with no parent in all: 2')" "1"

echo "the whole way: the tool on a source, the loader on an empty server"
fixture source
before="$(state source)"
source_url="postgres://postgres:test@$NAME:5432/source"
tool() { SOURCE_DOCKER_NETWORK="$NAME" bash infra/onprem/customer-database.sh "$@" 2>&1; }
log="$(tool "$source_url" "$KEEP" "$WORK/baseline")" || { echo "$log"; failed=1; }
check "the tool says the three facts hold and what it wrote" "$(printf '%s\n' "$log" | grep -c -e 'ok: organizations: 1' -e 'ok: rows stamped with another organization: 0' -e 'ok: rows with no parent in all: 0' -e '^done: ')" "4"
check "the source is only read" "$(state source)" "$before"
check "the folder for the customer holds the baseline, the record of applied migrations and the list of files, and not the report" "$(ls "$WORK/baseline" | sort | tr '\n' ' ')" \
  "SHA256SUMS auth_users.count auth_users.csv counts.txt db.dump files.txt schema_migrations.csv "
# Only keys of the file store: not the other organization's, not an address, not a picture kept inline, not an empty value, and not
# an upload whose original the app has removed.
check "the list of files names every file of the kept rows, each once, and no other" "$(LC_ALL=C sort "$WORK/baseline/files.txt" | tr '\t\n' '|;')" \
  "avatars|a1111111-1111-4111-8111-111111111111/avatar.png;bom-files|cad-uploads/kept/pack.zip;bom-files|kept/3d/old part.stl;bom-files|kept/3d/part.step;bom-files|kept/3d/part.stl;bom-files|kept/3d/part.webp;"
check "the list is covered by the checksums the loader verifies" "$(grep -c ' files.txt$' "$WORK/baseline/SHA256SUMS")" "1"
check "the report of what was removed stays beside it" "$(grep -c -e '^projects (tenant): removed 1 rows' -e '^vendors (not carried): emptied, 2 rows' "$WORK/baseline.report.txt")" "2"
check "the folder names nobody but the member" "$(cut -d, -f2 "$WORK/baseline/auth_users.csv" | sort | tr '\n' ' ')" "  member@kept.example "
check "nothing of the run is left running" "$(docker ps -a --format '{{.Names}}' | grep -c '^customer-database-[0-9]*$' || true)" "0"

printf 'POSTGRES_PASSWORD=server-test\nPOSTGREST_DB_URI=postgres://authenticator:first%%2Fpass@postgres:5432/postgres\n' > "$WORK/server.env"
load() { COMPOSE_PROJECT="$NAME" ENV_FILE="$WORK/server.env" bash infra/onprem/load-database.sh "$@" 2>&1; }
# From another container, as the data API connects: a connection from inside the database's own container is never asked for a password.
signs_in() { docker run --rm --network "$NAME" -e PGPASSWORD="$1" "$IMAGE" psql -h postgres -U authenticator -d postgres -Atc 'select 1' 2>/dev/null || echo refused; }
log="$(load "$WORK/baseline")" || { echo "$log"; failed=1; }
check "the loader ends with what the server now holds" "$(printf '%s\n' "$log" | grep -c 'database ready: 1 organization(s), 2 migrations recorded')" "1"
check "the server holds the kept organization exactly as the rule left it" "$(CONTAINER="$SERVER" state postgres)" \
  "organizations Kept Works | projects kept project | boms 1 | parts kept part,kept part without a stamp | cost totals 10,11 | tolerances 1 | stars 1 | calculators reference,reference owned by a person,kept own | machines 2 | rates 2 | vendors 0 | audit 0"
check "it knows which migrations it already has, so a release applies only newer ones" \
  "$(CONTAINER="$SERVER" value postgres "select string_agg(name || ' ' || checksum, ', ' order by name) from public.schema_migrations")" "1192_newest.sql c1192, 930_postgres_compat.sql c930"
check "that record is not readable through the data API" "$(CONTAINER="$SERVER" value postgres "set role authenticated; select count(*) from public.schema_migrations")" "0"
check "the data API's role signs in with the password of the env file (percent-decoded), and with no other" "$(signs_in 'first/pass') $(signs_in wrong)" "1 refused"

CONTAINER="$SERVER" value postgres "insert into public.exchange_rates (code) values ('JPY')" >/dev/null
printf 'POSTGRES_PASSWORD=server-test\nPOSTGREST_DB_URI=postgres://authenticator:second@postgres:5432/postgres\n' > "$WORK/server.env"
log="$(load "$WORK/baseline")" || { echo "$log"; failed=1; }
check "a second run leaves a database that holds tables as it is" "$(printf '%s\n' "$log" | grep -c 'left as it is') $(CONTAINER="$SERVER" value postgres "select count(*) from public.exchange_rates")" "1 3"
check "and a changed password in the env file takes effect" "$(signs_in second) $(signs_in 'first/pass')" "1 refused"

cp -R "$WORK/baseline" "$WORK/changed"
echo "9999_added.sql,x,2026-01-01" >> "$WORK/changed/schema_migrations.csv"
log="$(load "$WORK/changed" || true)"
check "a baseline whose files were changed on the way is refused" "$(printf '%s\n' "$log" | grep -c 'do not match SHA256SUMS')" "1"

echo "the tool refuses, and writes nothing"
log="$(tool "$source_url" "$KEEP" "$WORK/baseline" || true)"
check "when the output is already there" "$(printf '%s\n' "$log" | grep -c 'already exists')" "1"
log="$(tool "$source_url" "not-an-id" "$WORK/bad-id" || true)"
check "when the organization id is not an id" "$(printf '%s\n' "$log" | grep -c 'not an organization id') $(ls "$WORK" | grep -c bad-id || true)" "1 0"
quiet source -c "ALTER TABLE public.projects ADD COLUMN cover_path text" -c "UPDATE public.projects SET cover_path = 'covers/' || id || '.png'"
log="$(tool "$source_url" "$KEEP" "$WORK/undeclared" || true)"
check "when a kept row may name a file in a column nobody declared, and says which" "$(printf '%s\n' "$log" | grep -c -e 'not declared (file of a bucket, or not a file): projects.cover_path' -e 'nothing was written') $(ls "$WORK" | grep -c undeclared || true)" "2 0"
quiet source -c "ALTER TABLE public.projects DROP COLUMN cover_path"
log="$(tool "$source_url" cccccccc-cccc-4ccc-8ccc-cccccccccccc "$WORK/unknown" || true)"
check "when the organization is not in the source" "$(printf '%s\n' "$log" | grep -c -e 'is not in this database' -e 'nothing was written') $(ls "$WORK" | grep -c unknown || true)" "2 0"

exit $failed
