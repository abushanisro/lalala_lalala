-- Reduces a COPY of a database to one organization: reference tables whole, that organization's own rows, every other table empty.
-- psql variable: keep (the organization's id). The classification is in the temp table `classes` (name, class), which the caller
-- loads from customer-database-tables.tsv before this file (infra/onprem/customer-database.sh).
-- Never run on a database anyone uses: it deletes other organizations' data. The calling script only runs it inside a throwaway container.
\set ON_ERROR_STOP on
begin;
select set_config('keep.organization', :'keep', true) as kept \gset
-- No cascades and no foreign-key checks while rows are removed: what stays is decided by the rules below alone, and checked at the end.
set local session_replication_role = replica;

do $$
declare
  v_keep uuid := current_setting('keep.organization')::uuid;
  t record;
  has_org boolean; has_user boolean; has_item boolean; has_bom boolean; has_project boolean;
  chain text; cond text; n bigint;
begin
  if not exists (select 1 from public.organizations where id = v_keep) then raise exception 'organization % is not in this database', v_keep; end if;

  -- Fails closed: a table nobody classified stops the run before anything is removed.
  select string_agg(c.relname, ', ' order by c.relname) into chain
    from pg_class c join pg_namespace ns on ns.oid = c.relnamespace
   where ns.nspname = 'public' and c.relkind = 'r' and c.relname not in (select name from classes);
  if chain is not null then raise exception 'tables with no class (classify them first): %', chain; end if;

  create temp table members on commit drop as
    select user_id from public.organization_members where organization_id = v_keep and status = 'active' and user_id is not null;
  create temp table report(step int generated always as identity, line text) on commit preserve rows;

  delete from public.organizations where id <> v_keep;
  delete from public.organization_members where organization_id <> v_keep;
  delete from public.authorized_users a where not exists (select 1 from auth.users u join members m on m.user_id = u.id where lower(u.email) = lower(a.email));
  delete from public.user_profiles where user_id not in (select user_id from members);
  delete from public.platform_admins;

  -- The organization's own rows, parents before children: a row is the organization's by its organization_id, or, where that is
  -- empty or absent, by the part, BOM or project it hangs from (older rows carry no organization_id), or by its person.
  for t in
    select c.name, c.class from classes c
     where c.class in ('tenant', 'reference') and to_regclass('public.' || quote_ident(c.name)) is not null
     order by case c.name when 'workspaces' then 1 when 'projects' then 2 when 'boms' then 3 when 'bom_items' then 4 else 5 end, c.name
  loop
    select bool_or(attname = 'organization_id'), bool_or(attname = 'user_id'), bool_or(attname = 'bom_item_id'), bool_or(attname = 'bom_id'), bool_or(attname = 'project_id')
      into has_org, has_user, has_item, has_bom, has_project
      from pg_attribute where attrelid = ('public.' || quote_ident(t.name))::regclass and attnum > 0 and not attisdropped;
    chain := concat_ws(' or ',
      case when has_item then 'bom_item_id in (select id from public.bom_items)' end,
      case when has_bom and t.name <> 'boms' then 'bom_id in (select id from public.boms)' end,
      case when has_project and t.name <> 'projects' then 'project_id in (select id from public.projects)' end);
    if chain = '' then chain := case when has_user then 'user_id in (select user_id from members)' else 'false' end; end if;

    if t.class = 'reference' then
      -- Reference rows stay whoever is named as their owner; only a row stamped with ANOTHER organization is that organization's own.
      cond := case when has_org then format('organization_id is null or organization_id = %L', v_keep) else 'true' end;
    else
      cond := case when has_org then format('organization_id = %L or (organization_id is null and (%s))', v_keep, chain) else chain end;
    end if;
    execute format('delete from public.%I where not coalesce((%s), false)', t.name, cond);
    get diagnostics n = row_count;
    if n > 0 then insert into report(line) values (format('%s (%s): removed %s rows of other organizations', t.name, t.class, n)); end if;
  end loop;

  for t in select name from classes where class = 'empty' and to_regclass('public.' || quote_ident(name)) is not null loop
    execute format('delete from public.%I', t.name);
    get diagnostics n = row_count;
    if n > 0 then insert into report(line) values (format('%s (not carried): emptied, %s rows', t.name, n)); end if;
  end loop;

  -- A source at an older migration level lacks the newest tables: nothing to keep or remove there, and the report says so.
  select count(*), string_agg(name, ', ' order by name) into n, chain from classes
   where class <> 'special' and to_regclass('public.' || quote_ident(name)) is null;
  if n > 0 then insert into report(line) values (format('listed but not in this database (%s): %s', n, chain)); end if;

  -- People who are not members keep only their id (rows they own stay valid); nothing that names them remains.
  update auth.users set email = null, raw_user_meta_data = '{}'::jsonb, email_confirmed_at = null, last_sign_in_at = null
   where id not in (select user_id from members);
  get diagnostics n = row_count;
  insert into report(line) values (format('directory: %s entries of other people emptied (id kept, email and name removed)', n));
  -- Sign-in links and the sign-in log exist only once their migrations ran; a baseline does not carry them at all.
  if to_regclass('auth.external_identities') is not null then delete from auth.external_identities where user_id not in (select user_id from members); end if;
  if to_regclass('auth.link_events') is not null then delete from auth.link_events; end if;
end $$;
commit;

-- What is left, checked with the foreign keys enforced again.
select line from report order by step;
select 'organizations: ' || count(*) from public.organizations;
select 'rows stamped with another organization: ' || coalesce(sum((xpath('/row/n/text()', query_to_xml(format('select count(*) as n from public.%I where organization_id is not null and organization_id <> %L', c.relname, :'keep'), false, true, '')))[1]::text::bigint), 0)
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
 where n.nspname = 'public' and c.relkind = 'r' and exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'organization_id' and not a.attisdropped);
select 'directory entries with an email: ' || count(*) filter (where email is not null) || ' of ' || count(*) from auth.users;
create temp table left_without_parent(line text);
do $$
declare f record; n bigint; total bigint := 0;
begin
  for f in
    select c.conrelid::regclass as child, a.attname as col, c.confrelid::regclass as parent, pa.attname as pcol
      from pg_constraint c
      join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
      join pg_attribute pa on pa.attrelid = c.confrelid and pa.attnum = c.confkey[1]
     where c.contype = 'f' and array_length(c.conkey, 1) = 1 and c.connamespace = 'public'::regnamespace
  loop
    execute format('select count(*) from %s ch where ch.%I is not null and not exists (select 1 from %s p where p.%I = ch.%I)', f.child, f.col, f.parent, f.pcol, f.col) into n;
    if n > 0 then
      total := total + n;
      insert into left_without_parent values (format('rows with no parent: %s in %s.%s -> %s', n, f.child, f.col, f.parent));
    end if;
  end loop;
  insert into left_without_parent values (format('rows with no parent in all: %s', total));
end $$;
select line from left_without_parent;
