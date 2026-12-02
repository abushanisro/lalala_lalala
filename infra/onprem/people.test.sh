#!/usr/bin/env bash
# Proves infra/onprem/people.sh on a throwaway Postgres in Docker: the real script, the real identity functions (migrations 930, 931,
# 938, 947, 1001), and the organization tables as the real database has them. No port is published; nothing outside the container is touched.
#   bash infra/onprem/people.test.sh
set -euo pipefail
cd "$(dirname "$0")/../.."

IMAGE="${POSTGRES_IMAGE:-postgres:17-alpine@sha256:266d3c257594e195b309ae9d1805e54c788f1d7b375f56bf6c367aac6c917e7b}"
NAME="people-test-$$"
trap 'docker rm -f "$NAME" >/dev/null 2>&1 || true' EXIT
docker run -d --rm --name "$NAME" -e POSTGRES_PASSWORD=test --tmpfs "${POSTGRES_DATA_MOUNT:-/var/lib/postgresql/data}" \
  -v "$PWD/backend/migrations":/migrations:ro "$IMAGE" >/dev/null
for _ in $(seq 1 60); do docker exec "$NAME" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1 && break; sleep 1; done

sql() { docker exec -i "$NAME" psql -U postgres -d postgres -v ON_ERROR_STOP=1 -q -At "$@"; }
people() { PG_CONTAINER="$NAME" bash infra/onprem/people.sh "$@" 2>&1; }

# The schema: the auth tables from migration 930, then the tables people.sh writes, as the real database has them (their columns,
# defaults and constraints read from its catalog on 2026-12-02), then the identity functions.
sql -f /migrations/930_postgres_compat.sql >/dev/null
sql >/dev/null <<'SQL'
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE TABLE public.authorized_users (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v4(), email varchar NOT NULL UNIQUE, full_name varchar,
  role varchar DEFAULT 'user' CHECK (role IN ('admin', 'user', 'viewer')), is_active boolean DEFAULT true, notes text,
  created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now());
CREATE TABLE public.organizations (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v4(), name varchar NOT NULL, owner_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now());
CREATE TABLE public.organization_members (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v4(), organization_id uuid NOT NULL REFERENCES public.organizations (id) ON DELETE CASCADE,
  user_id uuid REFERENCES auth.users (id) ON DELETE CASCADE, role varchar NOT NULL DEFAULT 'member', invited_email varchar,
  invited_by uuid REFERENCES auth.users (id), status varchar DEFAULT 'active', joined_at timestamptz DEFAULT now(),
  UNIQUE (organization_id, user_id));
CREATE TABLE public.workspaces (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v4(), organization_id uuid NOT NULL REFERENCES public.organizations (id) ON DELETE CASCADE,
  name varchar NOT NULL, description text, is_default boolean DEFAULT false, created_by uuid NOT NULL REFERENCES auth.users (id),
  created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now());
CREATE TABLE public.platform_admins (user_id uuid PRIMARY KEY, granted_by uuid NOT NULL, granted_at timestamptz NOT NULL DEFAULT now());
\i /migrations/931_identity_functions.sql
\i /migrations/938_identity_link_first_login_only.sql
\i /migrations/947_identity_trusted_connections.sql
\i /migrations/1001_identity_link_additional_logins.sql
SQL

failed=0
check() { # check "<what>" <actual> <expected>
  if [ "$2" = "$3" ]; then echo "  ok   $1"; else echo "  FAIL $1"; echo "       expected: $3"; echo "       got:      $2"; failed=1; fi
}
refused() { # refused "<what>" "<words the answer must hold>" <command...>: the command fails, says why, and changes nothing
  local what="$1" words="$2" before out status=0; shift 2
  before="$(state)"
  out="$(people "$@")" || status=$?
  if [ "$status" -ne 0 ] && printf '%s' "$out" | grep -q "$words" && [ "$(state)" = "$before" ]; then echo "  ok   $what"
  else echo "  FAIL $what"; echo "       exit $status, said: $out"; failed=1; fi
}
# Everything people.sh may change, as one line.
state() {
  sql -c "select (select count(*) from auth.users) || ' users, ' || (select count(*) from public.organizations) || ' organizations, ' ||
                 (select coalesce(string_agg(u.email || '=' || m.role || '/' || m.status, ' ' order by u.email), '-')
                    from public.organization_members m join auth.users u on u.id = m.user_id) || ', authorised: ' ||
                 (select coalesce(string_agg(email, ' ' order by email), '-') from public.authorized_users where is_active)"
}
# The sign-in the backend performs: the Auth0 login links to a person by verified email, and the person must be authorised and (on a
# single-organization server) an active member. Answers the person's email, or nothing.
sign_in() { # sign_in <auth0 sub> <email>
  sql -v sub="$1" -v email="$2" <<'SQL'
select public.identity_user_email(u) from public.link_identity('auth0', :'sub', :'email', true, 'Username-Password-Authentication',
                                                               array['Username-Password-Authentication']) u
 where exists (select 1 from public.organization_members m, public.organizations o
                where m.organization_id = o.id and m.user_id = u and m.status = 'active');
SQL
}

echo "before the organization exists"
check "list answers, and says no organization is there" "$(people list | grep -c 'warning: 0 organizations')" "1"
refused "a person cannot be added" "run create-organization first" add engineer@example.com
sql -c "insert into public.platform_admins (user_id, granted_by) values (gen_random_uuid(), gen_random_uuid())"
refused "a database holding platform administrators is not turned into a customer's" "platform administrators" create-organization "Example Works" owner@example.com
sql -c "delete from public.platform_admins"

echo "the organization"
created="$(people create-organization "Example Works" Owner@Example.com)"
org="$(sql -c "select id from public.organizations")"
check "prints the line for the env file" "$(printf '%s\n' "$created" | grep '^SINGLE_ORGANIZATION_ID=')" "SINGLE_ORGANIZATION_ID=$org"
check "one organization, its owner an active member and authorised" "$(state)" "1 users, 1 organizations, owner@example.com=owner/active, authorised: owner@example.com"
check "with its default workspace" "$(sql -c "select name || ' ' || is_default from public.workspaces where organization_id = '$org'")" "Default true"
refused "there is never a second one from this script" "already has its organization" create-organization "Second" other@example.com
check "nor from anything else: the database refuses the row" \
  "$(sql -c "insert into public.organizations (name, owner_id) select 'Second', owner_id from public.organizations" 2>&1 | grep -c organizations_only_one)" "1"

echo "people"
people add engineer@example.com >/dev/null
people add Lead@Example.com admin >/dev/null
check "added as member unless a role is given" "$(state)" \
  "3 users, 1 organizations, engineer@example.com=member/active lead@example.com=admin/active owner@example.com=owner/active, authorised: engineer@example.com lead@example.com owner@example.com"
people add engineer@example.com viewer >/dev/null
check "adding again changes the role, and makes no second person" "$(sql -c "select count(*) || ' ' || max(m.role) from public.organization_members m join auth.users u on u.id = m.user_id where u.email = 'engineer@example.com'")" "1 viewer"
refused "the owner's role is not changed" "owner of the organization" add owner@example.com admin
refused "an owner is not made by add" "admin, member or viewer" add x@example.com owner
refused "an address that is not one is refused before the database" "not a usable email address" add "x@example.com'; drop table public.organizations; --"
refused "a command that does not exist changes nothing" "usage:" promote engineer@example.com

echo "signing in"
check "the Auth0 account of an added person signs in" "$(sign_in 'auth0|engineer' engineer@example.com)" "engineer@example.com"
check "someone never added does not" "$(sign_in 'auth0|stranger' stranger@example.com)" ""
people remove engineer@example.com >/dev/null
check "a removed person does not, with the same Auth0 account" "$(sign_in 'auth0|engineer' engineer@example.com)" ""
check "and is no member and not authorised any more" "$(state)" \
  "3 users, 1 organizations, lead@example.com=admin/active owner@example.com=owner/active, authorised: lead@example.com owner@example.com"
people add engineer@example.com >/dev/null
check "added back, the same account signs in again as the same person" "$(sign_in 'auth0|engineer' engineer@example.com)" "engineer@example.com"
refused "the owner cannot be removed" "cannot be removed" remove owner@example.com
refused "removing someone unknown says so" "is not a person of this server" remove nobody@example.com

echo "the list"
listing="$(people list)"
check "names everyone with their role, owner first" "$(printf '%s\n' "$listing" | awk -F'|' '/@/ { gsub(/ /, ""); print $1 "=" $2 }' | tr '\n' ' ')" \
  "owner@example.com=owner lead@example.com=admin engineer@example.com=member "
check "shows who has signed in" "$(printf '%s\n' "$listing" | grep engineer@example.com | grep -c '| yes  *| yes')" "1"
check "and the organization" "$(printf '%s\n' "$listing" | grep -c "organization $org (Example Works)")" "1"

exit $failed
