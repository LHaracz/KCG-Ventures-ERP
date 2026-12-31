-- Nightly ERP backups to Google Drive.
--
-- Run in the Supabase SQL editor AFTER google_workspace_archive.sql (and
-- google_calendar_sync.sql), BEFORE pushing the code that uses it. Safe to
-- run again. Nothing is backed up until an admin turns backups on on the
-- Google Workspace page. The backup only reads data; no existing table
-- changes.
--
--   * backup_settings: exactly one row (id = 1). The on/off switch (off by
--     default), the last verified success, the run lease (one run at a
--     time), the day the "stale" email was last sent, and the last weekly
--     documents result. Retention is fixed in code, not stored here.
--   * backup_runs: one row per run, with its progress (per-table cursors and
--     counts) so a run continues where it stopped.
--   * backup_document_copies: which compliance files (COAs, SOP PDFs) were
--     copied to Drive and with which checksum (weekly, incremental).
--   * Storage bucket erp-backup-parts (private): CSV pages wait there between
--     serverless calls until the night's zip is built and verified.
--   * Read-only helper functions for the service role: live table names and
--     approximate row counts, columns and primary keys, foreign-key parents
--     (restore order) and storage object listings.
-- Admins can read the tables; the server writes them with the service role.

do $$
begin
  if to_regprocedure('public.is_admin()') is null then
    raise exception 'Run the employee access migrations first (is_admin() is missing).';
  end if;
  if to_regclass('public.google_connection') is null then
    raise exception 'Run google_workspace_archive.sql first (google_connection is missing).';
  end if;
end $$;

-- 1) Settings (one row) ---------------------------------------------------------------------
create table if not exists backup_settings (
  id smallint primary key default 1,
  enabled boolean not null default false,
  enabled_at timestamptz,
  last_success_at timestamptz,
  lease_until timestamptz,
  last_stale_email_on date,
  last_documents_result jsonb,
  updated_at timestamptz not null default now(),
  constraint backup_settings_one_row check (id = 1)
);
insert into backup_settings (id) values (1) on conflict (id) do nothing;

alter table backup_settings enable row level security;
drop policy if exists backup_settings_admin_select on backup_settings;
create policy backup_settings_admin_select on backup_settings for select using (is_admin());
revoke all on table backup_settings from public, anon, authenticated;
grant select on table backup_settings to authenticated;
grant select, insert, update on table backup_settings to service_role;

-- 2) Runs -----------------------------------------------------------------------------------
create table if not exists backup_runs (
  id uuid primary key default gen_random_uuid(),
  backup_date date not null,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  status text not null default 'running',
  trigger text not null,
  tables_total integer not null default 0,
  tables_done integer not null default 0,
  rows_total bigint not null default 0,
  bytes bigint,
  file_name text,
  drive_file_id text,
  md5 text,
  error text,
  progress jsonb not null default '{}'::jsonb,
  documents_result jsonb,
  deleted_from_drive_at timestamptz,
  constraint backup_runs_status_ok check (status in ('running', 'succeeded', 'failed', 'partial')),
  constraint backup_runs_trigger_ok check (trigger in ('cron', 'manual')),
  constraint backup_runs_md5_ok check (md5 is null or md5 ~ '^[0-9a-f]{32}$'),
  constraint backup_runs_error_len check (error is null or char_length(error) <= 300),
  constraint backup_runs_counts_ok check (tables_total >= 0 and tables_done >= 0 and rows_total >= 0 and (bytes is null or bytes >= 0))
);
create index if not exists backup_runs_started_idx on backup_runs (started_at desc);
create index if not exists backup_runs_status_idx on backup_runs (status);
-- At most one run in progress.
create unique index if not exists backup_runs_one_running on backup_runs ((true)) where status = 'running';

alter table backup_runs enable row level security;
drop policy if exists backup_runs_admin_select on backup_runs;
create policy backup_runs_admin_select on backup_runs for select using (is_admin());
revoke all on table backup_runs from public, anon, authenticated;
grant select on table backup_runs to authenticated;
grant select, insert, update on table backup_runs to service_role;

-- 3) Weekly compliance document copies ------------------------------------------------------
create table if not exists backup_document_copies (
  id uuid primary key default gen_random_uuid(),
  bucket text not null,
  path text not null,
  etag text,
  size bigint not null,
  drive_file_id text not null,
  copied_at timestamptz not null default now(),
  constraint backup_document_copies_unique unique (bucket, path),
  constraint backup_document_copies_lens check (char_length(bucket) between 1 and 100 and char_length(path) between 1 and 1024)
);
alter table backup_document_copies enable row level security;
drop policy if exists backup_document_copies_admin_select on backup_document_copies;
create policy backup_document_copies_admin_select on backup_document_copies for select using (is_admin());
revoke all on table backup_document_copies from public, anon, authenticated;
grant select on table backup_document_copies to authenticated;
grant select, insert, update, delete on table backup_document_copies to service_role;

-- 4) Temporary CSV pages (private) ----------------------------------------------------------
do $$
begin
  if to_regclass('storage.buckets') is not null then
    insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    values ('erp-backup-parts', 'erp-backup-parts', false, 52428800, array['text/csv'])
    on conflict (id) do update set public = false;
  end if;
end $$;

-- 5) One run at a time: a lease on the settings row ----------------------------------------
create or replace function claim_backup_lease(p_hold_seconds integer default 330)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v boolean;
begin
  update backup_settings
     set lease_until = now() + make_interval(secs => greatest(60, least(coalesce(p_hold_seconds, 330), 900)))
   where id = 1 and (lease_until is null or lease_until < now())
  returning true into v;
  return coalesce(v, false);
end;
$$;

create or replace function release_backup_lease()
returns void
language sql
security definer
set search_path = public, pg_temp
as $$
  update backup_settings set lease_until = null where id = 1;
$$;

-- 6) Read-only catalog helpers (no data, names and counts only) -----------------------------
create or replace function backup_public_tables()
returns table (table_name text, approx_rows bigint)
language sql
stable
security definer
set search_path = public, pg_catalog, pg_temp
as $$
  select c.relname::text, greatest(c.reltuples, 0)::bigint
    from pg_catalog.pg_class c
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind in ('r', 'p')
   order by 1;
$$;

create or replace function backup_table_columns(p_tables text[])
returns table (table_name text, column_name text, data_type text, is_nullable boolean, ordinal integer, is_primary_key boolean)
language sql
stable
security definer
set search_path = public, pg_catalog, pg_temp
as $$
  select c.table_name::text, c.column_name::text,
         case when c.data_type = 'USER-DEFINED' or c.data_type = 'ARRAY' then c.udt_name::text else c.data_type::text end,
         c.is_nullable = 'YES', c.ordinal_position::integer,
         exists (
           select 1 from information_schema.table_constraints tc
             join information_schema.key_column_usage k
               on k.constraint_name = tc.constraint_name and k.table_schema = tc.table_schema and k.table_name = tc.table_name
            where tc.table_schema = 'public' and tc.table_name = c.table_name and tc.constraint_type = 'PRIMARY KEY' and k.column_name = c.column_name)
    from information_schema.columns c
   where c.table_schema = 'public' and c.table_name = any (p_tables)
   order by c.table_name, c.ordinal_position;
$$;

create or replace function backup_table_parents()
returns table (child text, parent text)
language sql
stable
security definer
set search_path = public, pg_catalog, pg_temp
as $$
  select distinct ch.relname::text, pa.relname::text
    from pg_catalog.pg_constraint k
    join pg_catalog.pg_class ch on ch.oid = k.conrelid
    join pg_catalog.pg_class pa on pa.oid = k.confrelid
    join pg_catalog.pg_namespace n1 on n1.oid = ch.relnamespace
    join pg_catalog.pg_namespace n2 on n2.oid = pa.relnamespace
   where k.contype = 'f' and n1.nspname = 'public' and n2.nspname = 'public' and ch.oid <> pa.oid;
$$;

-- Storage objects (path, size, checksum) after a cursor, for the manifest and the weekly copy.
create or replace function backup_storage_objects(p_buckets text[], p_after_bucket text default '', p_after_name text default '', p_limit integer default 1000)
returns table (bucket_id text, name text, size bigint, etag text, updated_at timestamptz)
language plpgsql
stable
security definer
set search_path = public, pg_catalog, pg_temp
as $$
begin
  if to_regclass('storage.objects') is null then
    return;
  end if;
  return query
    select o.bucket_id::text, o.name::text,
           coalesce((o.metadata ->> 'size')::bigint, 0),
           nullif(replace(coalesce(o.metadata ->> 'eTag', ''), '"', ''), ''),
           o.updated_at
      from storage.objects o
     where (p_buckets is null or o.bucket_id = any (p_buckets))
       and (o.bucket_id, o.name) > (coalesce(p_after_bucket, ''), coalesce(p_after_name, ''))
     order by o.bucket_id, o.name
     limit greatest(1, least(coalesce(p_limit, 1000), 5000));
end;
$$;

revoke all on function claim_backup_lease(integer) from public, anon, authenticated;
revoke all on function release_backup_lease() from public, anon, authenticated;
revoke all on function backup_public_tables() from public, anon, authenticated;
revoke all on function backup_table_columns(text[]) from public, anon, authenticated;
revoke all on function backup_table_parents() from public, anon, authenticated;
revoke all on function backup_storage_objects(text[], text, text, integer) from public, anon, authenticated;
grant execute on function claim_backup_lease(integer) to service_role;
grant execute on function release_backup_lease() to service_role;
grant execute on function backup_public_tables() to service_role;
grant execute on function backup_table_columns(text[]) to service_role;
grant execute on function backup_table_parents() to service_role;
grant execute on function backup_storage_objects(text[], text, text, integer) to service_role;
