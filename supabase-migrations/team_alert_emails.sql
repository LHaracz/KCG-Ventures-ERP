-- Team alert emails: instant flagged-order emails and a daily digest to one
-- shared address (for example a Google Group).
--
-- Run in the Supabase SQL editor AFTER the employee access migrations, BEFORE
-- pushing the code that uses it. Safe to run again. Nothing is sent until an
-- admin turns it on and sets the recipient in Notification Settings.
--
--   * team_alert_settings: exactly one row (id = 1). Admins only (read,
--     insert, update). Disabled by default.
--   * alert_email_log: append-only record of each send attempt (no personal
--     data: order numbers or dates as the subject key, a short error).
--     Admins can read it; only the server (service role) writes it.
--     item_keys lists what a digest reported, so the next digest can mark
--     new items (keys are internal ids, no personal data).
--   * One "sent" row per (type, subject): a flag event or a digest date is
--     never emailed twice.

do $$
begin
  if to_regprocedure('public.is_admin()') is null then
    raise exception 'Run the employee access migrations first (is_admin() is missing).';
  end if;
end $$;

-- 1) Settings (one row) -----------------------------------------------------------------
create table if not exists team_alert_settings (
  id smallint primary key default 1,
  recipient_email text,
  enabled boolean not null default false,
  send_flagged boolean not null default true,
  send_reorder boolean not null default true,
  send_expiry boolean not null default true,
  send_aging boolean not null default true,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  constraint team_alert_settings_one_row check (id = 1),
  constraint team_alert_settings_email_format check (
    recipient_email is null or (char_length(recipient_email) <= 254 and recipient_email ~* '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$')
  ),
  constraint team_alert_settings_enabled_needs_recipient check (not enabled or recipient_email is not null)
);
insert into team_alert_settings (id) values (1) on conflict (id) do nothing;

create or replace function team_alert_settings_touch() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  new.updated_at := now();
  new.updated_by := auth.uid();
  return new;
end $$;
drop trigger if exists team_alert_settings_touch on team_alert_settings;
create trigger team_alert_settings_touch before insert or update on team_alert_settings
  for each row execute function team_alert_settings_touch();

alter table team_alert_settings enable row level security;
drop policy if exists team_alert_settings_admin_select on team_alert_settings;
drop policy if exists team_alert_settings_admin_insert on team_alert_settings;
drop policy if exists team_alert_settings_admin_update on team_alert_settings;
create policy team_alert_settings_admin_select on team_alert_settings for select using (is_admin());
create policy team_alert_settings_admin_insert on team_alert_settings for insert with check (is_admin());
create policy team_alert_settings_admin_update on team_alert_settings for update using (is_admin()) with check (is_admin());
revoke all on table team_alert_settings from public, anon, authenticated;
grant select, insert, update on table team_alert_settings to authenticated;
grant select on table team_alert_settings to service_role; -- the server reads the settings to send

-- 2) Send log (append-only) ---------------------------------------------------------------
create table if not exists alert_email_log (
  id uuid primary key default gen_random_uuid(),
  alert_type text not null,
  subject_key text not null,
  sent_at timestamptz not null default now(),
  result text not null,
  error text,
  item_keys text[],
  constraint alert_email_log_type_ok check (alert_type in ('flagged', 'digest', 'test')),
  constraint alert_email_log_result_ok check (result in ('sent', 'skipped_rate_limit', 'skipped_disabled', 'failed')),
  constraint alert_email_log_subject_len check (char_length(subject_key) between 1 and 120),
  constraint alert_email_log_error_len check (error is null or char_length(error) <= 300)
);
create unique index if not exists alert_email_log_sent_once on alert_email_log (alert_type, subject_key, result) where result = 'sent';
create index if not exists alert_email_log_recent on alert_email_log (alert_type, sent_at desc);

create or replace function alert_email_log_append_only() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  raise exception 'The alert email log is append-only.' using errcode = '42501';
end $$;
drop trigger if exists alert_email_log_no_change on alert_email_log;
create trigger alert_email_log_no_change before update or delete on alert_email_log
  for each row execute function alert_email_log_append_only();

alter table alert_email_log enable row level security;
drop policy if exists alert_email_log_admin_select on alert_email_log;
create policy alert_email_log_admin_select on alert_email_log for select using (is_admin());
-- No insert policy: only the server (service role, which bypasses row level security) writes.
revoke all on table alert_email_log from public, anon, authenticated;
grant select on table alert_email_log to authenticated;
grant select, insert on table alert_email_log to service_role;
