-- Per-document email addresses on Business Profiles: an optional email for
-- invoices, purchase orders and line sheets, each falling back to the general
-- email when blank.
--
-- Run in the Supabase SQL editor AFTER business_profiles.sql, BEFORE pushing
-- the code that reads it. Safe to run again. No data is written: the new
-- columns start blank, so every document keeps printing the general email
-- until an admin fills one in.
--
--   * invoice_email: invoices (letterhead and the "Questions about this invoice?" footer).
--   * purchase_order_email: purchase orders. It is part of the letterhead copy:
--     a complete, linked profile copies it (or the general email if blank) into
--     the linked company_profiles.email, which stays locked for direct edits.
--   * line_sheet_email: the line sheet header. The Contact box keeps using the
--     sheet's own contact or the profile's primary contact.

do $$
begin
  if to_regclass('public.business_profiles') is null then
    raise exception 'Run business_profiles.sql first.';
  end if;
end $$;

alter table business_profiles add column if not exists invoice_email text;
alter table business_profiles add column if not exists purchase_order_email text;
alter table business_profiles add column if not exists line_sheet_email text;

alter table business_profiles drop constraint if exists bp_document_emails_format;
alter table business_profiles add constraint bp_document_emails_format check (
  (invoice_email is null or (char_length(invoice_email) <= 254 and invoice_email ~* '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'))
  and (purchase_order_email is null or (char_length(purchase_order_email) <= 254 and purchase_order_email ~* '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'))
  and (line_sheet_email is null or (char_length(line_sheet_email) <= 254 and line_sheet_email ~* '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'))
);

-- History: one row per changed field, now including the three emails.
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
    'phone', 'email', 'invoice_email', 'purchase_order_email', 'line_sheet_email', 'website', 'contact_name', 'contact_email', 'contact_phone', 'payable_to', 'remit_to',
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

-- Saving: the same checks for the new emails; the PO email joins the letterhead copy.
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
    'contact_phone', 40, 'invoice_email', 254, 'purchase_order_email', 254, 'line_sheet_email', 254, 'payable_to', 200, 'remit_to', 500, 'payment_instructions', 500, 'invoice_footer', 150,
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
  v.invoice_email := nullif(btrim(p_values ->> 'invoice_email'), '');
  v.purchase_order_email := nullif(btrim(p_values ->> 'purchase_order_email'), '');
  v.line_sheet_email := nullif(btrim(p_values ->> 'line_sheet_email'), '');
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
  foreach f in array array['contact_email', 'invoice_email', 'purchase_order_email', 'line_sheet_email'] loop
    t := to_jsonb(v) ->> f;
    if t is not null and t !~* email_re and not errs ? f then
      errs := errs || jsonb_build_object(f, 'Enter a valid email address.');
    end if;
  end loop;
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
    invoice_email = v.invoice_email, purchase_order_email = v.purchase_order_email, line_sheet_email = v.line_sheet_email,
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
      city = v.city, state = v.state, zip = v.zip, country = v.country, phone = v.phone,
      email = coalesce(v.purchase_order_email, v.email), -- purchase orders print the PO email, else the general one
      website = v.website, footer_note = v.po_footer
    where id = v.company_profile_id;
    perform set_config('kcg.business_profile_sync', 'off', true);
  end if;
  return v;
end $$;
revoke all on function save_business_profile(text, jsonb) from public, anon, service_role;
grant execute on function save_business_profile(text, jsonb) to authenticated;

-- Document fields now include the three emails (the result columns change, so drop and recreate).
drop function if exists get_business_profile_for_documents(text);
create or replace function get_business_profile_for_documents(p_business text)
returns table (
  business_key text, company_profile_id uuid, is_complete boolean,
  brand_name text, legal_name text, address_line1 text, address_line2 text, city text, state text, zip text, country text,
  phone text, email text, invoice_email text, purchase_order_email text, line_sheet_email text, website text, contact_name text, contact_email text, contact_phone text,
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
      b.phone, b.email, b.invoice_email, b.purchase_order_email, b.line_sheet_email, b.website, b.contact_name, b.contact_email, b.contact_phone,
      b.payable_to, b.remit_to, b.payment_instructions, b.invoice_footer, b.po_footer
    from business_profiles b where b.business_key = p_business;
end $$;
revoke all on function get_business_profile_for_documents(text) from public, anon, service_role;
grant execute on function get_business_profile_for_documents(text) to authenticated;
