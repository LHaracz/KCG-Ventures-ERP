-- Google Workspace connection and the Drive archive of purchase orders,
-- invoices and line sheets.
--
-- Run in the Supabase SQL editor AFTER the employee access migrations and
-- business_profiles.sql, BEFORE pushing the code that uses it. Safe to run
-- again. Nothing is archived until an admin connects Google and turns on a
-- document type on the Google Workspace page.
--
--   * google_connection: exactly one row (id = 1). The refresh token is stored
--     encrypted (AES-256-GCM, key in GOOGLE_TOKEN_ENCRYPTION_KEY, never in the
--     database). The archive toggles live here too (off by default).
--   * drive_folders: Drive folder ids by path ("KCG ERP/BotanIQals/Purchase
--     Orders/2026"). A row is claimed before the folder is created, so two
--     requests never create the same folder twice.
--   * document_archives: one row per archived version of a document (unique
--     by document and content hash).
--   * Storage bucket drive-archive-queue (private): a PDF waits there until it
--     is uploaded, then it is removed.
--   * archive_status_for_document: status and upload time only (never links),
--     for people who can see that document type.
-- Admins can read these tables; the server writes them with the service role.

do $$
begin
  if to_regprocedure('public.is_admin()') is null or to_regprocedure('public.has_feature(text)') is null then
    raise exception 'Run the employee access migrations first (is_admin() / has_feature() are missing).';
  end if;
end $$;

-- 1) Connection (one row) -------------------------------------------------------------------
create table if not exists google_connection (
  id smallint primary key default 1,
  account_email text,
  granted_scopes text,
  encrypted_refresh_token text,
  token_iv text,
  status text not null default 'disconnected',
  last_error text,
  connected_by uuid,
  connected_at timestamptz,
  updated_at timestamptz not null default now(),
  archive_purchase_orders boolean not null default false,
  archive_invoices boolean not null default false,
  archive_line_sheets boolean not null default false,
  constraint google_connection_one_row check (id = 1),
  constraint google_connection_status_ok check (status in ('connected', 'needs_reconnect', 'disconnected')),
  constraint google_connection_error_len check (last_error is null or char_length(last_error) <= 300),
  -- A token and its IV come and go together; "connected" needs both.
  constraint google_connection_token_pair check ((encrypted_refresh_token is null) = (token_iv is null)),
  constraint google_connection_connected_has_token check (status <> 'connected' or encrypted_refresh_token is not null)
);
insert into google_connection (id) values (1) on conflict (id) do nothing;

alter table google_connection enable row level security;
drop policy if exists google_connection_admin_select on google_connection;
create policy google_connection_admin_select on google_connection for select using (is_admin());
revoke all on table google_connection from public, anon, authenticated;
-- Admins read it through the server; no direct client access to the token columns.
grant select (id, account_email, granted_scopes, status, last_error, connected_by, connected_at, updated_at,
  archive_purchase_orders, archive_invoices, archive_line_sheets) on table google_connection to authenticated;
grant select, insert, update on table google_connection to service_role;

-- 2) Drive folders --------------------------------------------------------------------------
create table if not exists drive_folders (
  path_key text primary key,
  folder_id text,
  created_at timestamptz not null default now(),
  constraint drive_folders_path_len check (char_length(path_key) between 1 and 300)
);
alter table drive_folders enable row level security;
drop policy if exists drive_folders_admin_select on drive_folders;
create policy drive_folders_admin_select on drive_folders for select using (is_admin());
revoke all on table drive_folders from public, anon, authenticated;
grant select on table drive_folders to authenticated;
grant select, insert, update, delete on table drive_folders to service_role;

-- 3) Archived documents ---------------------------------------------------------------------
create table if not exists document_archives (
  id uuid primary key default gen_random_uuid(),
  doc_type text not null,
  doc_id text not null,
  doc_number text not null,
  business_key text,
  version int not null default 1,
  content_sha256 text not null,
  file_name text not null,
  folder_path text not null,
  drive_file_id text,
  drive_web_link text,
  status text not null default 'pending',
  attempts int not null default 0,
  last_error text,
  created_at timestamptz not null default now(),
  uploaded_at timestamptz,
  constraint document_archives_type_ok check (doc_type in ('purchase_order', 'invoice', 'line_sheet')),
  constraint document_archives_status_ok check (status in ('pending', 'uploaded', 'failed')),
  constraint document_archives_sha_ok check (content_sha256 ~ '^[0-9a-f]{64}$'),
  constraint document_archives_version_ok check (version >= 1),
  constraint document_archives_folder_len check (char_length(folder_path) between 1 and 300),
  constraint document_archives_error_len check (last_error is null or char_length(last_error) <= 300),
  constraint document_archives_one_per_content unique (doc_type, doc_id, content_sha256)
);
create index if not exists document_archives_doc on document_archives (doc_type, doc_id, created_at desc);
create index if not exists document_archives_status on document_archives (status, created_at);

alter table document_archives enable row level security;
drop policy if exists document_archives_admin_select on document_archives;
create policy document_archives_admin_select on document_archives for select using (is_admin());
revoke all on table document_archives from public, anon, authenticated;
grant select on table document_archives to authenticated;
grant select, insert, update, delete on table document_archives to service_role;

-- A private bucket holding each PDF only until it reaches Drive (so a retry
-- uploads exactly the file that was issued). Server only: no policies.
do $$
begin
  if to_regclass('storage.buckets') is not null then
    insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    values ('drive-archive-queue', 'drive-archive-queue', false, 52428800, array['application/pdf'])
    on conflict (id) do update set public = false, file_size_limit = 52428800, allowed_mime_types = array['application/pdf'];
  end if;
end $$;

-- 4) Status for the document screens ----------------------------------------------------------
-- The latest archive of a document: status and upload time only. Purchase orders
-- for people with Purchase Orders; invoices and line sheets (Retail) for admins.
create or replace function archive_status_for_document(p_doc_type text, p_doc_id text)
returns table (status text, uploaded_at timestamptz)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if p_doc_type = 'purchase_order' then
    if not has_feature('inventory.purchase_orders') then
      raise exception 'Not allowed.' using errcode = '42501';
    end if;
  elsif p_doc_type in ('invoice', 'line_sheet') then
    if not is_admin() then
      raise exception 'Not allowed.' using errcode = '42501';
    end if;
  else
    raise exception 'Unknown document type.' using errcode = '22023';
  end if;
  return query
    select a.status, a.uploaded_at from document_archives a
    where a.doc_type = p_doc_type and a.doc_id = p_doc_id
    order by a.created_at desc limit 1;
end $$;
revoke all on function archive_status_for_document(text, text) from public, anon, service_role;
grant execute on function archive_status_for_document(text, text) to authenticated;
