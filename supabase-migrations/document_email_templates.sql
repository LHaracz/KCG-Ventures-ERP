-- Document emails: per-business templates for emailing invoices, purchase
-- orders and line sheets, the send log, the "Emailed" status for a document,
-- and the "Send document emails" permission.
--
-- Run in the Supabase SQL editor AFTER the employee access, business profile
-- and Google Workspace archive migrations, BEFORE pushing the code that uses
-- it. Safe to run again. Nothing is emailed until someone presses Send.
--
--   * Permission documents.send_emails ("Send document emails"). Features are
--     listed in code (src/lib/access/catalog.ts); a role gets it only when an
--     admin ticks it on the Employees and roles tab. No existing role or
--     employee gets it here. Admins always have it (is_admin()).
--   * document_email_templates: one row per (business, document type), subject,
--     body and up to 5 hidden-copy (BCC) addresses. Admins only; the server
--     reads it with the service role. Saving a template never changes a sent
--     email (the log keeps what was sent).
--   * document_email_log: one row per send attempt (the recipients, subject and
--     body that went out, the attachment's name and SHA-256). Admins can read
--     it; only the server (service role) writes it. error_code is a short code,
--     never personal data. Left out of the nightly backups (recipient addresses).
--   * emailed_status_for_document: the last successful send of one document
--     (date, sender's name, first recipient), for anyone who can view that
--     document type. Nothing else from the log.

do $$
begin
  if to_regprocedure('public.is_admin()') is null or to_regprocedure('public.has_feature(text)') is null then
    raise exception 'Run the employee access migrations first (is_admin() / has_feature() are missing).';
  end if;
end $$;

-- 1) Templates --------------------------------------------------------------------------
create table if not exists document_email_templates (
  business_key text not null,
  doc_type text not null,
  subject text not null,
  body text not null,
  bcc_addresses text[] not null default '{}',
  updated_by uuid,
  updated_at timestamptz not null default now(),
  constraint document_email_templates_pkey primary key (business_key, doc_type),
  constraint document_email_templates_business_ok check (business_key in ('botaniqals', 'minileaf')),
  constraint document_email_templates_type_ok check (doc_type in ('invoice', 'purchase_order', 'line_sheet')),
  constraint document_email_templates_subject_len check (char_length(btrim(subject)) between 1 and 200 and subject !~ '[\r\n]'),
  constraint document_email_templates_body_len check (char_length(btrim(body)) between 1 and 10000),
  constraint document_email_templates_bcc_count check (coalesce(array_length(bcc_addresses, 1), 0) <= 5)
);

-- Each hidden-copy address: a plain email, at most 254 characters (a check
-- constraint can't hold a subquery, so a trigger checks the array).
create or replace function document_email_templates_check() returns trigger
language plpgsql set search_path = public, pg_temp as $$
declare a text;
begin
  foreach a in array coalesce(new.bcc_addresses, '{}') loop
    if a is null or char_length(a) > 254 or a !~* '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then
      raise exception 'Each copy address must be a valid email address.' using errcode = '23514';
    end if;
  end loop;
  new.updated_at := now();
  return new;
end $$;
drop trigger if exists document_email_templates_check on document_email_templates;
create trigger document_email_templates_check before insert or update on document_email_templates
  for each row execute function document_email_templates_check();

alter table document_email_templates enable row level security;
drop policy if exists document_email_templates_admin_select on document_email_templates;
drop policy if exists document_email_templates_admin_insert on document_email_templates;
drop policy if exists document_email_templates_admin_update on document_email_templates;
drop policy if exists document_email_templates_admin_delete on document_email_templates;
create policy document_email_templates_admin_select on document_email_templates for select using (is_admin());
create policy document_email_templates_admin_insert on document_email_templates for insert with check (is_admin());
create policy document_email_templates_admin_update on document_email_templates for update using (is_admin()) with check (is_admin());
create policy document_email_templates_admin_delete on document_email_templates for delete using (is_admin());
revoke all on table document_email_templates from public, anon, authenticated;
grant select, insert, update, delete on table document_email_templates to authenticated;
grant select, insert, update on table document_email_templates to service_role;

-- 2) Send log ---------------------------------------------------------------------------
create table if not exists document_email_log (
  id uuid primary key default gen_random_uuid(),
  doc_type text not null,
  doc_id text not null,
  doc_number text,
  business_key text not null,
  sent_by uuid not null,
  status text not null default 'sending',
  from_address text not null,
  reply_to text not null,
  to_addresses text[] not null,
  cc_addresses text[] not null default '{}',
  bcc_addresses text[] not null default '{}',
  subject text not null,
  body_text text not null,
  attachment_name text not null,
  attachment_sha256 text not null,
  resend_message_id text,
  error_code text,
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  constraint document_email_log_type_ok check (doc_type in ('invoice', 'purchase_order', 'line_sheet')),
  constraint document_email_log_status_ok check (status in ('sending', 'sent', 'failed')),
  constraint document_email_log_sent_has_time check (status <> 'sent' or sent_at is not null),
  constraint document_email_log_error_code_ok check (error_code is null or error_code ~ '^[a-z_]{1,40}$'),
  constraint document_email_log_sha_ok check (attachment_sha256 ~ '^[0-9a-f]{64}$')
);
create index if not exists document_email_log_document on document_email_log (doc_type, doc_id, created_at desc);
create index if not exists document_email_log_sender on document_email_log (sent_by, created_at desc);
create index if not exists document_email_log_recent on document_email_log (created_at desc);

alter table document_email_log enable row level security;
drop policy if exists document_email_log_admin_select on document_email_log;
create policy document_email_log_admin_select on document_email_log for select using (is_admin());
-- No insert or update policy: only the server (service role, which bypasses row level security) writes.
revoke all on table document_email_log from public, anon, authenticated;
grant select on table document_email_log to authenticated;
grant select, insert, update on table document_email_log to service_role;

-- 3) "Emailed" status for one document --------------------------------------------------
-- Same gate as archive_status_for_document: purchase orders need the Purchase
-- Orders feature; invoices and line sheets are admin only.
create or replace function emailed_status_for_document(p_doc_type text, p_doc_id text)
returns table (sent_at timestamptz, sender_name text, first_recipient text)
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
    select l.sent_at,
      coalesce(nullif(btrim(concat_ws(' ', e.first_name, e.last_name)), ''), 'A team member'),
      l.to_addresses[1]
    from document_email_log l
    left join employee_accounts e on e.id = l.sent_by
    where l.doc_type = p_doc_type and l.doc_id = p_doc_id and l.status = 'sent'
    order by l.sent_at desc limit 1;
end $$;
revoke all on function emailed_status_for_document(text, text) from public, anon, service_role;
grant execute on function emailed_status_for_document(text, text) to authenticated;
