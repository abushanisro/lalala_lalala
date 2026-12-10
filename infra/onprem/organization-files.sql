-- The files that the rows of this database name, one line each: <bucket><TAB><key>. The file store must hold them for a model, a
-- drawing or a preview to open. customer-database.sh runs this on the reduced copy and writes the result as files.txt.
--
-- Fails closed, like the table list: a column whose name says it may name a file (path, ..._path, url, ..._url) and that holds a
-- value in some row must be declared below, as a file of a bucket or as not a file. Otherwise the run stops and names the column.
-- Not listed: a file named only inside a JSON value, or found by a naming rule instead of a column (the meshes of a sand casting
-- analysis). The app makes those again.
\set ON_ERROR_STOP on
-- gone_when: a column of the same table that, once set, says the app itself removed the file (the row stays, the file does not).
create temp table file_columns(tbl text, col text, bucket text, gone_when text, primary key (tbl, col));
insert into file_columns (tbl, col, bucket, gone_when) values
  ('bom_items', 'file_2d_path', 'bom-files', null),
  ('bom_items', 'file_3d_path', 'bom-files', null),
  ('bom_items', 'file_step_path', 'bom-files', null),
  ('bom_items', 'file_dxf_path', 'bom-files', null),
  ('bom_items', 'file_board_path', 'bom-files', null),
  ('bom_items', 'blank_model_path', 'bom-files', null),
  ('cad_uploads', 'storage_path', 'bom-files', 'source_deleted_at'),
  ('cad_upload_drawings', 'storage_path', 'bom-files', null),
  ('model_previews', 'source_path', 'bom-files', null),
  ('model_previews', 'mesh_path', 'bom-files', null),
  ('model_previews', 'poster_path', 'bom-files', null),
  ('casting_analyses', 'source_path', 'bom-files', null),
  ('casting_draw_directions', 'source_path', 'bom-files', null),
  ('plastic_pull_directions', 'source_path', 'bom-files', null),
  ('user_profiles', 'avatar_url', 'avatars', null),
  -- not files
  ('bom_items', 'thumbnail_url', null, null),                 -- the picture itself, inline
  ('cad_upload_drawings', 'path', null, null),                -- the drawing's name inside its pack
  ('process_plan_line_edits', 'field_path', null, null),      -- a field of a process plan
  ('location_electricity_prices', 'source_url', null, null);  -- where a price was published
create temp table files(bucket text, key text);

do $$
declare c record; n bigint; undeclared text;
begin
  for c in
    select a.table_name as tbl, a.column_name as col
      from information_schema.columns a
      join information_schema.tables t on t.table_schema = a.table_schema and t.table_name = a.table_name and t.table_type = 'BASE TABLE'
     where a.table_schema = 'public' and a.data_type in ('text', 'character varying') and a.column_name ~ '(^|_)(path|url)$'
       and not exists (select 1 from file_columns f where f.tbl = a.table_name and f.col = a.column_name)
     order by 1, 2
  loop
    execute format('select count(*) from public.%I where btrim(%I) <> %L', c.tbl, c.col, '') into n;
    if n > 0 then undeclared := concat_ws(', ', undeclared, c.tbl || '.' || c.col); end if;
  end loop;
  if undeclared is not null then
    raise exception 'columns that may name a file and are not declared (file of a bucket, or not a file): %', undeclared;
  end if;

  for c in
    select f.tbl, f.col, f.bucket,
           exists (select 1 from information_schema.columns a where a.table_schema = 'public' and a.table_name = f.tbl and a.column_name = f.gone_when) as can_be_gone,
           f.gone_when
      from file_columns f
     where f.bucket is not null
       and exists (select 1 from information_schema.columns a where a.table_schema = 'public' and a.table_name = f.tbl and a.column_name = f.col)
  loop
    -- A value that is an address or the picture itself is not a key of the file store.
    execute format('insert into files select %L, %I from public.%I where btrim(%I) <> %L and %I !~* %L and %s',
                   c.bucket, c.col, c.tbl, c.col, '', c.col, '^(https?:|data:)',
                   case when c.can_be_gone then format('%I is null', c.gone_when) else 'true' end);
  end loop;
  -- One file a line: a key that would break the list is named instead of written.
  select count(*) into n from files where key ~ E'[\t\n\r]';
  if n > 0 then raise exception '% file keys hold a tab or a line break and cannot be listed', n; end if;
end $$;
select distinct bucket || E'\t' || key from files order by 1;
