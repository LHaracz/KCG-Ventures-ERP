-- Google Calendar sync: a one-way copy of key ERP dates to a shared,
-- app-created calendar ("KCG ERP Operations").
--
-- Run in the Supabase SQL editor AFTER google_workspace_archive.sql, BEFORE
-- pushing the code that uses it. Safe to run again. Nothing is synced until
-- an admin grants the Calendar permission (Reconnect) and turns the sync on
-- on the Google Workspace page.
--
--   * google_calendar_settings: exactly one row (id = 1). The calendar's id
--     and name, the on/off switch (off by default), a switch per category
--     (marketing posts off by default, the others on), and the last run's
--     times and result (counts and the latest failures).
--   * calendar_event_links: which ERP record each calendar event was made
--     for, and the hash of what was sent. The sync only ever updates or
--     deletes events listed here.
--   * claim_calendar_sync / release_calendar_sync: one sync at a time, at
--     most one start per minute (service role only).
-- Admins can read both tables; the server writes them with the service role.
-- No existing table changes.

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
create table if not exists google_calendar_settings (
  id smallint primary key default 1,
  calendar_id text,
  calendar_name text not null default 'KCG ERP Operations',
  enabled boolean not null default false,
  production_cycles boolean not null default true,
  tasks boolean not null default true,
  po_deliveries boolean not null default true,
  invoice_due boolean not null default true,
  grow_schedule boolean not null default true,
  marketing_posts boolean not null default false,
  last_sync_started_at timestamptz,
  last_sync_at timestamptz,
  last_result jsonb,
  -- While a sync runs: when its claim expires (a crashed run frees it on its own).
  sync_running_until timestamptz,
  updated_at timestamptz not null default now(),
  constraint google_calendar_settings_one_row check (id = 1),
  constraint google_calendar_settings_name_len check (char_length(calendar_name) between 1 and 100),
  constraint google_calendar_settings_id_len check (calendar_id is null or char_length(calendar_id) <= 300)
);
insert into google_calendar_settings (id) values (1) on conflict (id) do nothing;

alter table google_calendar_settings enable row level security;
drop policy if exists google_calendar_settings_admin_select on google_calendar_settings;
create policy google_calendar_settings_admin_select on google_calendar_settings for select using (is_admin());
revoke all on table google_calendar_settings from public, anon, authenticated;
grant select on table google_calendar_settings to authenticated;
grant select, insert, update on table google_calendar_settings to service_role;

-- 2) Event links ----------------------------------------------------------------------------
create table if not exists calendar_event_links (
  id uuid primary key default gen_random_uuid(),
  source_type text not null,
  source_id text not null,
  google_event_id text not null,
  content_hash text not null,
  last_synced_at timestamptz not null default now(),
  constraint calendar_event_links_unique unique (source_type, source_id),
  constraint calendar_event_links_source_ok check (source_type in (
    'production_cycle', 'launch_task', 'lead_follow_up', 'po_delivery', 'invoice_due', 'grow_sow', 'grow_harvest', 'marketing_post')),
  constraint calendar_event_links_hash_ok check (content_hash ~ '^[0-9a-f]{64}$'),
  constraint calendar_event_links_lens check (char_length(source_id) between 1 and 100 and char_length(google_event_id) between 1 and 1024)
);
alter table calendar_event_links enable row level security;
drop policy if exists calendar_event_links_admin_select on calendar_event_links;
create policy calendar_event_links_admin_select on calendar_event_links for select using (is_admin());
revoke all on table calendar_event_links from public, anon, authenticated;
grant select on table calendar_event_links to authenticated;
grant select, insert, update, delete on table calendar_event_links to service_role;

-- 3) One sync at a time, at most one start per minute ---------------------------------------
create or replace function claim_calendar_sync(p_hold_seconds integer default 300)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_claimed boolean;
begin
  update google_calendar_settings
     set last_sync_started_at = now(),
         sync_running_until = now() + make_interval(secs => greatest(30, least(coalesce(p_hold_seconds, 300), 900)))
   where id = 1
     and (sync_running_until is null or sync_running_until < now())
     and (last_sync_started_at is null or last_sync_started_at < now() - interval '1 minute')
  returning true into v_claimed;
  return coalesce(v_claimed, false);
end;
$$;

create or replace function release_calendar_sync()
returns void
language sql
security definer
set search_path = public, pg_temp
as $$
  update google_calendar_settings set sync_running_until = null where id = 1;
$$;

revoke all on function claim_calendar_sync(integer) from public, anon, authenticated;
revoke all on function release_calendar_sync() from public, anon, authenticated;
grant execute on function claim_calendar_sync(integer) to service_role;
grant execute on function release_calendar_sync() to service_role;
