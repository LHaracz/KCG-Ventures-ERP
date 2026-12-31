-- Marketing Hub assets: an organized copy in Google Drive, by category.
--
-- Run in the Supabase SQL editor AFTER ad_library_drive_files.sql and
-- google_workspace_archive.sql, BEFORE pushing the code that uses it. Safe to
-- run again. Nothing is copied until an admin starts the mirror (after a
-- preview of the count and total size) on the Google Workspace page.
--
--   * asset_mirror_settings: exactly one row (id = 1). On/off (off until the
--     admin confirms the first full copy), when it was confirmed, the run
--     lease (one sync at a time), the "something changed" mark, and the last
--     run's time and result.
--   * asset_drive_mirror: one row per mirrored asset: its Drive copy's id,
--     the folder and name it was last put under, the checksum checked after
--     the copy, and its status (synced, failed, skipped) with a short error.
--     Assets stored in Drive themselves (large videos) are organized in
--     place, never copied twice.
--   * claim_asset_mirror / release_asset_mirror: the lease (service role only).
-- Admins can read both tables; the server writes them with the service role.
-- The ERP keeps serving every asset from its own storage: no asset row
-- changes, and no original is moved or deleted.

do $$
begin
  if to_regprocedure('public.is_admin()') is null then
    raise exception 'Run the employee access migrations first (is_admin() is missing).';
  end if;
  if to_regclass('public.google_connection') is null then
    raise exception 'Run google_workspace_archive.sql first (google_connection is missing).';
  end if;
  if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'marketing_assets' and column_name = 'storage_provider') then
    raise exception 'Run ad_library_drive_files.sql first (marketing_assets.storage_provider is missing).';
  end if;
end $$;

-- 1) Settings (one row) ---------------------------------------------------------------------
create table if not exists asset_mirror_settings (
  id smallint primary key default 1,
  enabled boolean not null default false,
  confirmed_at timestamptz,
  confirmed_by uuid,
  lease_until timestamptz,
  dirty_at timestamptz,
  last_run_at timestamptz,
  last_result jsonb,
  updated_at timestamptz not null default now(),
  constraint asset_mirror_settings_one_row check (id = 1)
);
insert into asset_mirror_settings (id) values (1) on conflict (id) do nothing;

alter table asset_mirror_settings enable row level security;
drop policy if exists asset_mirror_settings_admin_select on asset_mirror_settings;
create policy asset_mirror_settings_admin_select on asset_mirror_settings for select using (is_admin());
revoke all on table asset_mirror_settings from public, anon, authenticated;
grant select on table asset_mirror_settings to authenticated;
grant select, insert, update on table asset_mirror_settings to service_role;

-- 2) One row per mirrored asset ---------------------------------------------------------------
create table if not exists asset_drive_mirror (
  asset_id uuid primary key references marketing_assets(id) on delete cascade,
  drive_file_id text,
  folder_path text,
  file_name text,
  md5 text,
  size_bytes bigint,
  status text not null default 'synced',
  attempts integer not null default 0,
  last_error text,
  synced_at timestamptz,
  updated_at timestamptz not null default now(),
  constraint asset_drive_mirror_status_ok check (status in ('synced', 'failed', 'skipped')),
  constraint asset_drive_mirror_md5_ok check (md5 is null or md5 ~ '^[0-9a-f]{32}$'),
  constraint asset_drive_mirror_error_len check (last_error is null or char_length(last_error) <= 300),
  constraint asset_drive_mirror_synced_has_file check (status <> 'synced' or drive_file_id is not null),
  constraint asset_drive_mirror_lens check (
    (folder_path is null or char_length(folder_path) <= 400) and (file_name is null or char_length(file_name) <= 300) and (drive_file_id is null or char_length(drive_file_id) <= 200))
);
create index if not exists asset_drive_mirror_status_idx on asset_drive_mirror (status);

alter table asset_drive_mirror enable row level security;
drop policy if exists asset_drive_mirror_admin_select on asset_drive_mirror;
create policy asset_drive_mirror_admin_select on asset_drive_mirror for select using (is_admin());
revoke all on table asset_drive_mirror from public, anon, authenticated;
grant select on table asset_drive_mirror to authenticated;
grant select, insert, update, delete on table asset_drive_mirror to service_role;

-- 3) One sync at a time ---------------------------------------------------------------------
create or replace function claim_asset_mirror(p_hold_seconds integer default 330)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v boolean;
begin
  update asset_mirror_settings
     set lease_until = now() + make_interval(secs => greatest(60, least(coalesce(p_hold_seconds, 330), 900)))
   where id = 1 and (lease_until is null or lease_until < now())
  returning true into v;
  return coalesce(v, false);
end;
$$;

create or replace function release_asset_mirror()
returns void
language sql
security definer
set search_path = public, pg_temp
as $$
  update asset_mirror_settings set lease_until = null where id = 1;
$$;

revoke all on function claim_asset_mirror(integer) from public, anon, authenticated;
revoke all on function release_asset_mirror() from public, anon, authenticated;
grant execute on function claim_asset_mirror(integer) to service_role;
grant execute on function release_asset_mirror() to service_role;
