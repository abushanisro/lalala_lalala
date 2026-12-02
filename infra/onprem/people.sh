#!/usr/bin/env bash
# The organization and the people of a customer's own server (docs/runbooks/onprem-install.md).
#
# Such a server serves ONE organization (SINGLE_ORGANIZATION_ID): nobody can create an organization in the app there, and only its
# active members can sign in. So the organization and its people are made here, by the operator.
#
#   infra/onprem/people.sh create-organization "<name>" <owner-email>   once: the organization, its owner and the default workspace.
#                                                                       Prints the SINGLE_ORGANIZATION_ID line for the env file.
#   infra/onprem/people.sh add <email> [admin|member|viewer]            a person who may sign in (member unless said). Again with
#                                                                       another role changes the role.
#   infra/onprem/people.sh remove <email>                               ends the person's access. Their work stays.
#   infra/onprem/people.sh list                                         everyone, with role and whether they have signed in yet.
#   [PG_CONTAINER=<name>] [COMPOSE_PROJECT=emithran-onprem]     (default: the running postgres container of that compose project)
#
# It needs only the data tier running, not the env file: the organization is made before the stack can start (the stack requires its id).
#
# A person signs in with the Auth0 account of the same email address (made in the Auth0 dashboard, sign-ups off). The first sign-in
# links that account to the person added here, by its verified email. Each command is one transaction: it changes everything or nothing.
# Access that is removed ends within AUTH_DECISION_CACHE_SECONDS.
set -Eeuo pipefail

usage() {
  echo 'usage: people.sh create-organization "<name>" <owner-email> | add <email> [admin|member|viewer] | remove <email> | list' >&2
  exit 2
}

# One lower-case address made only of characters an address needs; anything else is refused before it reaches the database.
email_of() {
  local e
  e="$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]' | tr -d '[:space:]')"
  case "$e" in *[!a-z0-9@._+-]*|@*|*@|*@*@*|*@*.) echo "not a usable email address: $1" >&2; exit 2 ;; esac
  case "$e" in *@*.*) ;; *) echo "not a usable email address: $1" >&2; exit 2 ;; esac
  printf '%s' "$e"
}

command="${1:-}"
case "$command" in
  create-organization) [ "$#" -eq 3 ] || usage; name="$2"; email="$(email_of "$3")"; role=owner
                       [ -n "$(printf '%s' "$name" | tr -d '[:space:]')" ] || { echo "the organization needs a name" >&2; exit 2; } ;;
  add)                 [ "$#" -eq 2 ] || [ "$#" -eq 3 ] || usage; name=""; email="$(email_of "$2")"; role="${3:-member}"
                       case "$role" in admin|member|viewer) ;; *) echo "the role is admin, member or viewer (the owner is set by create-organization)" >&2; exit 2 ;; esac ;;
  remove)              [ "$#" -eq 2 ] || usage; name=""; email="$(email_of "$2")"; role="" ;;
  list)                [ "$#" -eq 1 ] || usage; name=""; email=""; role="" ;;
  *)                   usage ;;
esac

project="${COMPOSE_PROJECT:-emithran-onprem}"
pg="${PG_CONTAINER:-$(docker ps -q --filter "label=com.docker.compose.project=$project" --filter "label=com.docker.compose.service=postgres")}"
[ -n "$pg" ] || { echo "no running postgres container in the compose project $project (is the data tier started?)" >&2; exit 2; }
[ "$(printf '%s\n' "$pg" | wc -l | tr -d ' ')" = "1" ] || { echo "more than one postgres container in the compose project $project: name one with PG_CONTAINER" >&2; exit 2; }

docker exec -i "$pg" psql -U postgres -d postgres -v ON_ERROR_STOP=1 -q -At \
  -v command="$command" -v name="$name" -v email="$email" -v role="$role" <<'SQL'
\set VERBOSITY terse
begin;
select set_config('people.command', :'command', true) as c, set_config('people.name', :'name', true) as n,
       set_config('people.email', :'email', true) as e, set_config('people.role', :'role', true) as r \gset unused_
do $$
declare
  v_command text := current_setting('people.command');
  v_email   text := current_setting('people.email');
  v_role    text := current_setting('people.role');
  v_count   int;
  v_org     uuid;
  v_user    uuid;
  v_gone    int;
begin
  select count(*) into v_count from public.organizations;

  if v_command = 'create-organization' then
    if v_count > 0 then
      raise exception 'this server already has its organization: use "add" for more people';
    end if;
    if exists (select 1 from public.platform_admins) then
      raise exception 'this database holds platform administrators, so it was not prepared for one customer: nothing was created';
    end if;
    v_user := public.provision_user(v_email);
    insert into public.organizations (name, owner_id) values (btrim(current_setting('people.name')), v_user) returning id into v_org;
    insert into public.organization_members (organization_id, user_id, role, status) values (v_org, v_user, 'owner', 'active');
    insert into public.workspaces (organization_id, name, description, is_default, created_by)
    values (v_org, 'Default', 'Default workspace', true, v_user);
  elsif v_command <> 'list' then
    if v_count <> 1 then
      raise exception 'this server must have exactly one organization and has %: run create-organization first', v_count;
    end if;
    select id into v_org from public.organizations;
  end if;

  -- The rule itself, in the database: a second organization cannot be inserted by anything, this script included.
  if v_command <> 'list' and to_regclass('public.organizations_only_one') is null then
    create unique index organizations_only_one on public.organizations ((true));
  end if;

  if v_command = 'add' then
    v_user := public.provision_user(v_email);
    if exists (select 1 from public.organization_members where organization_id = v_org and user_id = v_user and role = 'owner') then
      raise exception '% is the owner of the organization: the owner''s role is not changed here', v_email;
    end if;
    insert into public.organization_members (organization_id, user_id, role, status) values (v_org, v_user, v_role, 'active')
    on conflict (organization_id, user_id) do update set role = excluded.role, status = 'active';
  end if;

  if v_command in ('create-organization', 'add') then
    update public.authorized_users set is_active = true, updated_at = now() where lower(email) = v_email;
    if not found then insert into public.authorized_users (email) values (v_email); end if;
    raise notice '% may sign in as %', v_email, v_role;
  end if;

  if v_command = 'remove' then
    select id into v_user from auth.users where lower(email) = v_email order by created_at limit 1;
    if exists (select 1 from public.organization_members where organization_id = v_org and user_id = v_user and role = 'owner') then
      raise exception '% is the owner of the organization and cannot be removed', v_email;
    end if;
    delete from public.organization_members where organization_id = v_org and user_id = v_user;
    get diagnostics v_gone = row_count;
    update public.authorized_users set is_active = false, updated_at = now() where lower(email) = v_email and coalesce(is_active, false);
    if not found and v_gone = 0 then
      raise exception '% is not a person of this server', v_email;
    end if;
    raise notice '% can no longer sign in', v_email;
  end if;
end $$;
commit;

select :'command' = 'create-organization' as created, :'command' = 'list' as listing \gset
\if :created
  select 'SINGLE_ORGANIZATION_ID=' || id from public.organizations;
\endif
\if :listing
  \pset format aligned
  \pset tuples_only off
  \pset footer off
  select u.email as person,
         coalesce(m.role, '-') as role,
         case when m.user_id is null then 'no: not a member'
              when not coalesce(a.is_active, false) then 'no: not authorised'
              else 'yes' end as may_sign_in,
         case when exists (select 1 from auth.external_identities i where i.user_id = u.id) then 'yes' else 'not yet' end as has_signed_in
    from auth.users u
    left join public.organization_members m on m.user_id = u.id and m.status = 'active'
    left join public.authorized_users a on lower(a.email) = lower(u.email)
   where m.user_id is not null or coalesce(a.is_active, false)
   order by array_position(array['owner', 'admin', 'member', 'viewer'], m.role::text), u.email;
  \pset format unaligned
  \pset tuples_only on
  select 'organization ' || id || ' (' || name || ')' from public.organizations;
  select 'warning: ' || count(*) || ' organizations in this database; a customer''s server has exactly one' from public.organizations
  having count(*) <> 1;
  select 'warning: ' || count(*) || ' platform administrator(s) in this database; a customer''s server has none' from public.platform_admins
  having count(*) > 0;
\endif
SQL
