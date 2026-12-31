-- Marketing Hub / Ad Library: large videos and images stored in Google Drive.
-- Run in the Supabase SQL editor BEFORE deploying the code that uses it, and
-- after marketing_assets_mov.sql and google_workspace_archive.sql.
--
-- What this file does:
--  - Adds to marketing_assets (nullable or defaulted; existing rows keep
--    'supabase' and are otherwise unchanged): storage_provider ('supabase' or
--    'drive', default 'supabase'), drive_file_id, drive_md5, and size_bytes /
--    poster_path if they're missing.
--  - Widens the rule marketing_assets_source_ok with a third shape: an upload
--    stored in Drive (no Supabase file_path, a Drive file id, up to 1 GB, MP4,
--    MOV or GIF). The two existing shapes
--    are unchanged and now say storage_provider = 'supabase'; every existing
--    row passes. Dropped and added back in one transaction.
--  - The poster (a small JPG) of a Drive asset stays in the private
--    "marketing-assets" bucket like every other preview.
--  - No other table changes. Safe to run more than once.

begin;

do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'marketing_assets' and column_name = 'poster_path'
  ) then
    raise exception 'Run marketing_assets_media.sql first (marketing_assets.poster_path is missing).';
  end if;
end $$;

alter table marketing_assets add column if not exists storage_provider text not null default 'supabase';
alter table marketing_assets add column if not exists drive_file_id text;
alter table marketing_assets add column if not exists drive_md5 text;
alter table marketing_assets add column if not exists size_bytes bigint;
alter table marketing_assets add column if not exists poster_path text;

alter table marketing_assets drop constraint if exists marketing_assets_storage_provider_ok;
alter table marketing_assets add constraint marketing_assets_storage_provider_ok check (storage_provider in ('supabase', 'drive'));
alter table marketing_assets drop constraint if exists marketing_assets_drive_md5_ok;
alter table marketing_assets add constraint marketing_assets_drive_md5_ok check (drive_md5 is null or drive_md5 ~ '^[0-9a-f]{32}$');

alter table marketing_assets drop constraint if exists marketing_assets_source_ok;
alter table marketing_assets add constraint marketing_assets_source_ok check (
  (source = 'upload' and storage_provider = 'supabase' and file_path is not null and url is null and drive_file_id is null
    and mime_type in ('image/png', 'image/jpeg', 'image/webp', 'application/pdf',
                      'image/heic', 'image/heif', 'image/gif', 'video/mp4', 'video/quicktime')
    and size_bytes between 1 and 209715200)
  or (source = 'link' and storage_provider = 'supabase' and url is not null and file_path is null and drive_file_id is null)
  or (source = 'upload' and storage_provider = 'drive' and drive_file_id is not null and file_path is null and url is null
    and mime_type in ('image/gif', 'video/mp4', 'video/quicktime')
    and size_bytes between 1 and 1073741824));

create unique index if not exists marketing_assets_drive_file_unique on marketing_assets (drive_file_id) where drive_file_id is not null;

commit;
