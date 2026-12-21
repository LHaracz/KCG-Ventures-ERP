-- Business Profiles: one admin-only place for each business's name, address,
-- contact details, invoice payment details and document footers (BotanIQals
-- and MiniLeaf), feeding Purchase Orders, retail invoices and wholesale line
-- sheets.
--
-- Run in the Supabase SQL editor AFTER retail_invoices.sql and
-- employee_access_policies.sql, BEFORE pushing the code that reads it.
-- Safe to run again (nothing already seeded or edited is overwritten).
--
-- How it fits together:
--   * business_profiles: one row per business key ('botaniqals', 'minileaf').
--     Admins only (read directly; write only through save_business_profile).
--   * Each profile can be linked to one existing Purchase Order company
--     profile (company_profiles). Once a profile is complete and linked,
--     saving copies its letterhead (names, address, phone, email, website,
--     purchase order footer) into that row, so POs keep reading
--     company_profiles exactly as before. PO defaults (prefix, terms,
--     ship-to, buyer, notes) are never touched.
--   * On a linked company profile, those letterhead columns can only be
--     changed by that copy ("Managed in Business Profiles (admins only)").
--     Everything else stays editable by Purchase Orders users as today.
--   * Retail invoices and line sheets read the profile through
--     get_business_profile_for_documents (document fields only).
--   * business_profile_history: append-only, one row per changed field.
--
-- Seeding copies values from existing rows only (company_profiles and
-- invoice_settings); there is no business data written in this file. A
-- business is linked only when exactly one active company profile carries
-- its name; otherwise its profile starts empty for an admin to complete.
-- A copied value that fails the new format or length checks is left empty
-- and reported with a NOTICE.

do $$
begin
  if to_regclass('public.company_profiles') is null or to_regclass('public.invoice_settings') is null then
    raise exception 'Run purchase_orders_core.sql and retail_invoices.sql first.';
  end if;
  if to_regprocedure('public.is_admin()') is null or to_regprocedure('public.has_any_feature(text[])') is null then
    raise exception 'Run the employee access migrations first (is_admin() / has_any_feature() are missing).';
  end if;
end $$;

-- 1) business_profiles ---------------------------------------------------------------
create table if not exists business_profiles (
  id uuid primary key default gen_random_uuid(),
  business_key text not null unique,
  company_profile_id uuid unique references company_profiles(id) on delete restrict,
  brand_name text,
  legal_name text,
  address_line1 text,
  address_line2 text,
  city text,
  state text,
  zip text,
  country text,
  phone text,
  email text,
  website text,
  contact_name text,
  contact_email text,
  contact_phone text,
  payable_to text,
  remit_to text,
  payment_instructions text,
  invoice_footer text,
  po_footer text,
  completed_at timestamptz,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  constraint bp_key_ok check (business_key in ('botaniqals', 'minileaf')),
  constraint bp_lengths check (
    coalesce(char_length(brand_name), 0) <= 120 and coalesce(char_length(legal_name), 0) <= 160
    and coalesce(char_length(address_line1), 0) <= 200 and coalesce(char_length(address_line2), 0) <= 200
    and coalesce(char_length(city), 0) <= 100 and coalesce(char_length(state), 0) <= 60
    and coalesce(char_length(country), 0) <= 60 and coalesce(char_length(phone), 0) <= 40
    and coalesce(char_length(email), 0) <= 254 and coalesce(char_length(website), 0) <= 300
    and coalesce(char_length(contact_name), 0) <= 120 and coalesce(char_length(contact_email), 0) <= 254
    and coalesce(char_length(contact_phone), 0) <= 40 and coalesce(char_length(payable_to), 0) <= 200
    and coalesce(char_length(remit_to), 0) <= 500 and coalesce(char_length(payment_instructions), 0) <= 500
    and coalesce(char_length(invoice_footer), 0) <= 150 and coalesce(char_length(po_footer), 0) <= 150
  ),
  -- Blank optional fields are allowed (null); a value must match.
  constraint bp_email_format check (email is null or email ~* '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'),
  constraint bp_contact_email_format check (contact_email is null or contact_email ~* '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'),
  constraint bp_zip_format check (zip is null or zip ~ '^[0-9]{5}(-[0-9]{4})?$'),
  constraint bp_website_format check (website is null or website ~* '^https?://[^[:space:]]+$'),
  -- Once complete, the required fields can never be blank again.
  constraint bp_complete_has_required check (
    completed_at is null or (
      coalesce(btrim(brand_name), '') <> '' and coalesce(btrim(legal_name), '') <> '' and coalesce(btrim(address_line1), '') <> ''
      and coalesce(btrim(city), '') <> '' and coalesce(btrim(state), '') <> '' and coalesce(btrim(zip), '') <> ''
      and coalesce(btrim(phone), '') <> '' and coalesce(btrim(email), '') <> ''
    )
  )
);

alter table business_profiles enable row level security;
drop policy if exists business_profiles_admin_read on business_profiles;
create policy business_profiles_admin_read on business_profiles for select using (is_admin());
-- No insert/update/delete policies or grants: writes go through save_business_profile().
revoke all on table business_profiles from public, anon, authenticated;
grant select on table business_profiles to authenticated;

-- 2) business_profile_history (append-only) ---------------------------------------------
create table if not exists business_profile_history (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references business_profiles(id) on delete restrict,
  field_name text not null,
  old_value text,
  new_value text,
  changed_by uuid,
  changed_by_name text,
  changed_at timestamptz not null default now()
);
create index if not exists business_profile_history_profile_idx on business_profile_history (profile_id, changed_at desc);

alter table business_profile_history enable row level security;
drop policy if exists business_profile_history_admin_read on business_profile_history;
create policy business_profile_history_admin_read on business_profile_history for select using (is_admin());
revoke all on table business_profile_history from public, anon, authenticated;
grant select on table business_profile_history to authenticated;

create or replace function business_profile_history_append_only() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  raise exception 'Business profile history is append-only.' using errcode = '42501';
end $$;
drop trigger if exists business_profile_history_no_change on business_profile_history;
create trigger business_profile_history_no_change before update or delete on business_profile_history
  for each row execute function business_profile_history_append_only();

-- One history row per changed field, with the signed-in person.
create or replace function business_profiles_log_changes() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  f text;
  o text;
  n text;
  who uuid := auth.uid();
  who_name text;
begin
  select nullif(btrim(concat_ws(' ', a.first_name, a.last_name)), '') into who_name
    from employee_accounts a where a.user_id = who limit 1;
  foreach f in array array['brand_name', 'legal_name', 'address_line1', 'address_line2', 'city', 'state', 'zip', 'country',
    'phone', 'email', 'website', 'contact_name', 'contact_email', 'contact_phone', 'payable_to', 'remit_to',
    'payment_instructions', 'invoice_footer', 'po_footer', 'company_profile_id'] loop
    o := to_jsonb(old) ->> f;
    n := to_jsonb(new) ->> f;
    if o is distinct from n then
      insert into business_profile_history (profile_id, field_name, old_value, new_value, changed_by, changed_by_name)
      values (new.id, f, o, n, who, who_name);
    end if;
  end loop;
  return new;
end $$;
revoke all on function business_profiles_log_changes() from public, anon, authenticated;
drop trigger if exists business_profiles_history on business_profiles;
create trigger business_profiles_history after update on business_profiles
  for each row execute function business_profiles_log_changes();

-- 3) Letterhead lock on linked company profiles ----------------------------------------
-- Whether a company profile is fed by a business profile (definer: PO users can't read business_profiles).
create or replace function company_profile_is_managed(p_id uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from business_profiles where company_profile_id = p_id)
$$;
revoke all on function company_profile_is_managed(uuid) from public, anon;
grant execute on function company_profile_is_managed(uuid) to authenticated, service_role;

-- Invoker on purpose: current_user is the caller for direct updates and the
-- function owner only inside save_business_profile(), which also sets the
-- transaction-local flag. Callers can't set either for themselves.
create or replace function company_profiles_letterhead_lock() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if (new.display_name, new.legal_name, new.address_line1, new.address_line2, new.city, new.state, new.zip,
      new.country, new.phone, new.email, new.website, new.footer_note)
     is distinct from
     (old.display_name, old.legal_name, old.address_line1, old.address_line2, old.city, old.state, old.zip,
      old.country, old.phone, old.email, old.website, old.footer_note)
     and company_profile_is_managed(old.id)
     and not (coalesce(current_setting('kcg.business_profile_sync', true), '') = 'on'
              and current_user not in ('authenticated', 'anon', 'service_role'))
  then
    raise exception 'Managed in Business Profiles (admins only)' using errcode = '42501';
  end if;
  return new;
end $$;
drop trigger if exists company_profiles_letterhead_lock on company_profiles;
create trigger company_profiles_letterhead_lock before update on company_profiles
  for each row execute function company_profiles_letterhead_lock();

-- Which company profiles are managed (for the read-only letterhead on PO Settings).
create or replace function managed_company_profile_ids() returns setof uuid
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not has_any_feature(array['inventory.purchase_orders']) then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  return query select company_profile_id from business_profiles where company_profile_id is not null;
end $$;
revoke all on function managed_company_profile_ids() from public, anon;
grant execute on function managed_company_profile_ids() to authenticated;

-- 4) save_business_profile: the only way to write a profile ----------------------------
create or replace function save_business_profile(p_business text, p_values jsonb) returns business_profiles
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v business_profiles%rowtype;
  cur business_profiles%rowtype;
  errs jsonb := '{}'::jsonb;
  link_txt text;
  f text;
  email_re constant text := '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$';
  labels constant jsonb := jsonb_build_object(
    'brand_name', 'Brand name', 'legal_name', 'Legal name', 'address_line1', 'Address line 1', 'city', 'City',
    'state', 'State', 'zip', 'ZIP', 'phone', 'Phone', 'email', 'General email');
  maxes constant jsonb := jsonb_build_object(
    'brand_name', 120, 'legal_name', 160, 'address_line1', 200, 'address_line2', 200, 'city', 100, 'state', 60,
    'zip', 10, 'country', 60, 'phone', 40, 'email', 254, 'website', 300, 'contact_name', 120, 'contact_email', 254,
    'contact_phone', 40, 'payable_to', 200, 'remit_to', 500, 'payment_instructions', 500, 'invoice_footer', 150,
    'po_footer', 150);
  t text;
begin
  if not is_admin() then
    raise exception 'Only admins can change business profiles.' using errcode = '42501';
  end if;
  select * into cur from business_profiles where business_key = p_business for update;
  if not found then
    raise exception 'Unknown business.' using errcode = '22023';
  end if;
  if p_values is null or jsonb_typeof(p_values) <> 'object' then
    raise exception 'Nothing to save.' using errcode = '22023';
  end if;

  v := cur;
  v.brand_name := nullif(btrim(p_values ->> 'brand_name'), '');
  v.legal_name := nullif(btrim(p_values ->> 'legal_name'), '');
  v.address_line1 := nullif(btrim(p_values ->> 'address_line1'), '');
  v.address_line2 := nullif(btrim(p_values ->> 'address_line2'), '');
  v.city := nullif(btrim(p_values ->> 'city'), '');
  v.state := nullif(btrim(p_values ->> 'state'), '');
  v.zip := nullif(btrim(p_values ->> 'zip'), '');
  v.country := nullif(btrim(p_values ->> 'country'), '');
  v.phone := nullif(btrim(p_values ->> 'phone'), '');
  v.email := nullif(btrim(p_values ->> 'email'), '');
  v.website := nullif(btrim(p_values ->> 'website'), '');
  v.contact_name := nullif(btrim(p_values ->> 'contact_name'), '');
  v.contact_email := nullif(btrim(p_values ->> 'contact_email'), '');
  v.contact_phone := nullif(btrim(p_values ->> 'contact_phone'), '');
  v.payable_to := nullif(btrim(p_values ->> 'payable_to'), '');
  v.remit_to := nullif(btrim(p_values ->> 'remit_to'), '');
  v.payment_instructions := nullif(btrim(p_values ->> 'payment_instructions'), '');
  v.invoice_footer := nullif(btrim(p_values ->> 'invoice_footer'), '');
  v.po_footer := nullif(btrim(p_values ->> 'po_footer'), '');

  -- Required, lengths, formats (the same rules as the page).
  foreach f in array array['brand_name', 'legal_name', 'address_line1', 'city', 'state', 'zip', 'phone', 'email'] loop
    if to_jsonb(v) ->> f is null then
      errs := errs || jsonb_build_object(f, (labels ->> f) || ' is required.');
    end if;
  end loop;
  for f in select jsonb_object_keys(maxes) loop
    t := to_jsonb(v) ->> f;
    if t is not null and char_length(t) > (maxes ->> f)::int and not errs ? f then
      errs := errs || jsonb_build_object(f, format('Keep it to %s characters or fewer.', maxes ->> f));
    end if;
  end loop;
  if v.email is not null and v.email !~* email_re and not errs ? 'email' then
    errs := errs || jsonb_build_object('email', 'Enter a valid email address.');
  end if;
  if v.contact_email is not null and v.contact_email !~* email_re and not errs ? 'contact_email' then
    errs := errs || jsonb_build_object('contact_email', 'Enter a valid email address.');
  end if;
  if v.zip is not null and v.zip !~ '^[0-9]{5}(-[0-9]{4})?$' and not errs ? 'zip' then
    errs := errs || jsonb_build_object('zip', 'Enter a 5-digit ZIP (or ZIP+4, like 12345-6789).');
  end if;
  if v.website is not null and v.website !~* '^https?://[^[:space:]]+$' and not errs ? 'website' then
    errs := errs || jsonb_build_object('website', 'Start the website with http:// or https://.');
  end if;

  -- Linked purchase order profile (optional).
  link_txt := nullif(btrim(coalesce(p_values ->> 'company_profile_id', '')), '');
  if link_txt is null then
    v.company_profile_id := null;
  elsif link_txt !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        or not exists (select 1 from company_profiles where id = link_txt::uuid) then
    errs := errs || jsonb_build_object('company_profile_id', 'Choose a purchase order profile from the list.');
  elsif exists (select 1 from business_profiles where company_profile_id = link_txt::uuid and id <> cur.id) then
    errs := errs || jsonb_build_object('company_profile_id', 'That purchase order profile is linked to the other business.');
  else
    v.company_profile_id := link_txt::uuid;
  end if;

  if errs <> '{}'::jsonb then
    raise exception 'Business profile not saved: check the highlighted fields.' using errcode = '22023', detail = errs::text;
  end if;

  update business_profiles set
    brand_name = v.brand_name, legal_name = v.legal_name, address_line1 = v.address_line1, address_line2 = v.address_line2,
    city = v.city, state = v.state, zip = v.zip, country = v.country, phone = v.phone, email = v.email, website = v.website,
    contact_name = v.contact_name, contact_email = v.contact_email, contact_phone = v.contact_phone,
    payable_to = v.payable_to, remit_to = v.remit_to, payment_instructions = v.payment_instructions,
    invoice_footer = v.invoice_footer, po_footer = v.po_footer, company_profile_id = v.company_profile_id,
    completed_at = coalesce(cur.completed_at, now()), updated_at = now(), updated_by = auth.uid()
  where id = cur.id
  returning * into v;

  -- Complete and linked: copy the letterhead into the purchase order profile (never PO defaults).
  if v.completed_at is not null and v.company_profile_id is not null then
    perform set_config('kcg.business_profile_sync', 'on', true);
    update company_profiles set
      display_name = v.brand_name, legal_name = v.legal_name, address_line1 = v.address_line1, address_line2 = v.address_line2,
      city = v.city, state = v.state, zip = v.zip, country = v.country, phone = v.phone, email = v.email,
      website = v.website, footer_note = v.po_footer
    where id = v.company_profile_id;
    perform set_config('kcg.business_profile_sync', 'off', true);
  end if;
  return v;
end $$;
revoke all on function save_business_profile(text, jsonb) from public, anon, service_role;
grant execute on function save_business_profile(text, jsonb) to authenticated;

-- 5) Document fields for invoices, line sheets and purchase orders -------------------
-- Only what documents print (no history, no updated_by), for Purchase Orders,
-- Retail (admins) and Marketing Hub users.
create or replace function get_business_profile_for_documents(p_business text)
returns table (
  business_key text, company_profile_id uuid, is_complete boolean,
  brand_name text, legal_name text, address_line1 text, address_line2 text, city text, state text, zip text, country text,
  phone text, email text, website text, contact_name text, contact_email text, contact_phone text,
  payable_to text, remit_to text, payment_instructions text, invoice_footer text, po_footer text
)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not has_any_feature(array['inventory.purchase_orders', 'growth.marketing']) then
    raise exception 'Not allowed to read business details for documents.' using errcode = '42501';
  end if;
  return query
    select b.business_key, b.company_profile_id, b.completed_at is not null,
      b.brand_name, b.legal_name, b.address_line1, b.address_line2, b.city, b.state, b.zip, b.country,
      b.phone, b.email, b.website, b.contact_name, b.contact_email, b.contact_phone,
      b.payable_to, b.remit_to, b.payment_instructions, b.invoice_footer, b.po_footer
    from business_profiles b where b.business_key = p_business;
end $$;
revoke all on function get_business_profile_for_documents(text) from public, anon, service_role;
grant execute on function get_business_profile_for_documents(text) to authenticated;

-- 6) Seed from existing rows (first run only) ---------------------------------------------
-- A copied value is kept only if it passes the checks above; otherwise it is left empty.
create or replace function pg_temp.bp_clean(v text, max_len int, pattern text default null) returns text
language sql immutable as $$
  select case
    when nullif(btrim(v), '') is null then null
    when char_length(btrim(v)) > max_len then null
    when pattern is not null and btrim(v) !~* pattern then null
    else btrim(v)
  end
$$;

-- Remit-to as text lines, in the order invoices print them.
create or replace function pg_temp.bp_remit(s invoice_settings) returns text
language sql immutable as $$
  select nullif(concat_ws(E'\n',
    nullif(btrim(s.remit_line1), ''),
    nullif(btrim(s.remit_line2), ''),
    nullif(concat_ws(', ', nullif(btrim(s.remit_city), ''),
      nullif(concat_ws(' ', nullif(btrim(s.remit_state), ''), nullif(btrim(s.remit_zip), '')), '')), ''),
    nullif(btrim(s.remit_country), '')), '')
$$;

drop table if exists pg_temp.bp_seed_matches;
create temporary table bp_seed_matches as
select k.business_key,
  (select array_agg(cp.id order by cp.created_at) from company_profiles cp
    where cp.archived_at is null and lower(btrim(cp.display_name)) = k.business_key) as ids
from (values ('botaniqals'), ('minileaf')) as k(business_key)
where not exists (select 1 from business_profiles bp where bp.business_key = k.business_key);

insert into business_profiles (
  business_key, company_profile_id, brand_name, legal_name, address_line1, address_line2, city, state, zip, country,
  phone, email, website, contact_name, contact_email, contact_phone, payable_to, remit_to, payment_instructions,
  invoice_footer, po_footer
)
select m.business_key, cp.id,
  pg_temp.bp_clean(cp.display_name, 120), pg_temp.bp_clean(cp.legal_name, 160),
  pg_temp.bp_clean(cp.address_line1, 200), pg_temp.bp_clean(cp.address_line2, 200),
  pg_temp.bp_clean(cp.city, 100), pg_temp.bp_clean(cp.state, 60),
  pg_temp.bp_clean(cp.zip, 10, '^[0-9]{5}(-[0-9]{4})?$'), pg_temp.bp_clean(cp.country, 60),
  pg_temp.bp_clean(cp.phone, 40), pg_temp.bp_clean(cp.email, 254, '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'),
  pg_temp.bp_clean(cp.website, 300, '^https?://[^[:space:]]+$'),
  pg_temp.bp_clean(cp.default_buyer_name, 120),
  pg_temp.bp_clean(cp.default_buyer_email, 254, '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'),
  pg_temp.bp_clean(cp.default_buyer_phone, 40),
  pg_temp.bp_clean(s.payable_to, 200), pg_temp.bp_clean(pg_temp.bp_remit(s), 500),
  pg_temp.bp_clean(s.payment_instructions, 500), pg_temp.bp_clean(s.footer_note, 150),
  pg_temp.bp_clean(cp.footer_note, 150)
from bp_seed_matches m
left join company_profiles cp on cardinality(m.ids) = 1 and cp.id = m.ids[1]
left join invoice_settings s on s.company_profile_id = cp.id
on conflict (business_key) do nothing;

-- What was linked and what was left empty (shown as notices in the SQL editor).
do $$
declare
  m record;
  cp company_profiles%rowtype;
  s invoice_settings%rowtype;
  bp business_profiles%rowtype;
  dropped text[];
begin
  for m in select * from bp_seed_matches loop
    if coalesce(cardinality(m.ids), 0) <> 1 then
      raise notice 'Business profile %: not linked (% active purchase order profiles match its name). Complete it on the Business Profiles page.',
        m.business_key, coalesce(cardinality(m.ids), 0);
      continue;
    end if;
    select * into cp from company_profiles where id = m.ids[1];
    select * into s from invoice_settings where company_profile_id = cp.id;
    select * into bp from business_profiles where business_key = m.business_key;
    dropped := array[]::text[];
    if nullif(btrim(cp.zip), '') is not null and bp.zip is null then dropped := array_append(dropped, 'ZIP'); end if;
    if nullif(btrim(cp.email), '') is not null and bp.email is null then dropped := array_append(dropped, 'general email'); end if;
    if nullif(btrim(cp.website), '') is not null and bp.website is null then dropped := array_append(dropped, 'website'); end if;
    if nullif(btrim(cp.default_buyer_email), '') is not null and bp.contact_email is null then dropped := array_append(dropped, 'contact email'); end if;
    if nullif(btrim(cp.footer_note), '') is not null and bp.po_footer is null then dropped := array_append(dropped, 'purchase order footer (over 150 characters)'); end if;
    if nullif(btrim(s.footer_note), '') is not null and bp.invoice_footer is null then dropped := array_append(dropped, 'invoice footer (over 150 characters)'); end if;
    if nullif(btrim(s.payment_instructions), '') is not null and bp.payment_instructions is null then dropped := array_append(dropped, 'payment instructions (over 500 characters)'); end if;
    raise notice 'Business profile %: linked to purchase order profile %.', m.business_key, cp.id;
    if cardinality(dropped) > 0 then
      raise notice 'Business profile %: left empty because the current value fails the new checks: %.', m.business_key, array_to_string(dropped, ', ');
    end if;
  end loop;
end $$;

drop table if exists pg_temp.bp_seed_matches;
