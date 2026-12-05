-- Purchase order lines linked to raw materials, receiving tracked against
-- them, and a PO status.
--
-- Run once in the Supabase SQL editor BEFORE pushing the code. Safe to run
-- more than once (the legacy backfill only happens the first time the
-- status column is added).
--
-- 1) po_lines.raw_material_id (optional; lines without one stay free text
--    and never affect stock). Deleting a raw material clears the link.
-- 2) purchase_orders.status: open, partially_received, received, cancelled,
--    legacy. Every PO that exists when this runs becomes 'legacy' ("Before
--    tracking") so old orders never count as incoming. New POs start 'open'.
-- 3) purchase_order_receipts: append-only receipts per line, in the line's
--    unit. A negative quantity is a correction and needs a note. A line's
--    received quantity is the sum of its receipts (po_line_receipt_totals).
-- 4) Functions (SECURITY DEFINER, fixed search_path):
--    record_po_receipt / set_po_status: Purchase Orders feature.
--    po_lines_for_receiving: the narrow list the Receiving Log shows
--      (Logs or Raw Materials feature).
--    po_lines_for_raw_materials: open and past tracked lines per raw
--      material, for On order, Last ordered, the capacity view and reorder
--      alerts (Raw Materials, Purchase Orders or Optimization feature).
--    raw_materials_for_po: the PO editor's raw material picker.
--    raw_materials_par_status: the Alerts page Reorder section.
--    _record_po_receipt: internal, not callable by users.
-- 5) create_purchase_order / update_purchase_order replaced with the same
--    behavior plus raw_material_id per line. Once a PO has receipts or is
--    received, cancelled or legacy, its lines can't change (header-only
--    edits still work and leave the lines untouched).
-- 6) submit_receiving_entry replaced with the same behavior plus an
--    optional payload key po_line_id. Without it nothing else happens; with
--    it the PO receipt is recorded in the same transaction.
-- No other RLS, table or function changes.

begin;

do $$
begin
  if to_regclass('public.purchase_orders') is null or to_regclass('public.po_lines') is null then
    raise exception 'Run purchase_orders_documents.sql first.';
  end if;
  if to_regprocedure('public.has_feature(text)') is null or to_regprocedure('public.has_any_feature(text[])') is null then
    raise exception 'Run employee_accounts_roles.sql first.';
  end if;
  if to_regclass('public.raw_material_suppliers') is null then
    raise exception 'Run procurement_suppliers.sql first.';
  end if;
  if to_regprocedure('public.submit_receiving_entry(jsonb)') is null or to_regclass('public.receiving_details') is null then
    raise exception 'Run compliance_logs_receiving.sql and receiving_coa_modes.sql first.';
  end if;
end $$;

-- 1) Lines linked to raw materials -------------------------------------------
alter table public.po_lines add column if not exists raw_material_id uuid references public.inventory_items(id) on delete set null;
create index if not exists idx_po_lines_raw_material on public.po_lines(raw_material_id) where raw_material_id is not null;

-- 2) PO status (existing POs become legacy, once) ------------------------------
do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'purchase_orders' and column_name = 'status'
  ) then
    alter table public.purchase_orders add column status text;
    update public.purchase_orders set status = 'legacy';
    alter table public.purchase_orders alter column status set default 'open';
    alter table public.purchase_orders alter column status set not null;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'purchase_orders_status_check') then
    alter table public.purchase_orders add constraint purchase_orders_status_check
      check (status in ('open', 'partially_received', 'received', 'cancelled', 'legacy'));
  end if;
end $$;
alter table public.purchase_orders add column if not exists status_changed_at timestamptz;
alter table public.purchase_orders add column if not exists status_changed_by uuid references auth.users(id) on delete set null;
alter table public.purchase_orders add column if not exists status_note text;

-- 3) Receipts (append-only) ------------------------------------------------------
create table if not exists public.purchase_order_receipts (
  id uuid primary key default gen_random_uuid(),
  po_line_id uuid not null references public.po_lines(id) on delete restrict,
  quantity numeric not null check (quantity <> 0),
  received_at timestamptz not null default now(),
  received_by uuid references auth.users(id) on delete set null,
  receiving_log_id uuid references public.log_entries(id) on delete restrict,
  note text,
  created_at timestamptz not null default now(),
  constraint purchase_order_receipts_correction_note check (quantity > 0 or nullif(btrim(note), '') is not null)
);
create index if not exists idx_po_receipts_line on public.purchase_order_receipts(po_line_id);

alter table public.purchase_order_receipts enable row level security;
revoke all on public.purchase_order_receipts from anon;
revoke insert, update, delete, truncate on public.purchase_order_receipts from authenticated;
grant select on public.purchase_order_receipts to authenticated;
grant all on public.purchase_order_receipts to service_role;
drop policy if exists purchase_order_receipts_select on public.purchase_order_receipts;
create policy purchase_order_receipts_select on public.purchase_order_receipts
  for select to authenticated
  using (is_active_employee() and has_feature('inventory.purchase_orders'));

create or replace function public.purchase_order_receipts_append_only()
returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  raise exception 'Purchase order receipts are append-only. Record a correction instead.';
end;
$$;
drop trigger if exists purchase_order_receipts_append_only on public.purchase_order_receipts;
create trigger purchase_order_receipts_append_only
  before update or delete on public.purchase_order_receipts
  for each row execute function public.purchase_order_receipts_append_only();

-- The one received number per line (respects the receipts' RLS).
create or replace view public.po_line_receipt_totals with (security_invoker = true) as
  select po_line_id, sum(quantity) as quantity_received
  from public.purchase_order_receipts
  group by po_line_id;
grant select on public.po_line_receipt_totals to authenticated, service_role;

-- Unit conversion: the same unit (ignoring case and spaces) or two mass
-- units (g, kg, oz, lb), like src/lib/massUnits.ts. Null when not convertible.
create or replace function public.po_convert_qty(p_qty numeric, p_from text, p_to text)
returns numeric language plpgsql immutable set search_path = public, pg_temp as $$
declare
  f text := lower(btrim(coalesce(p_from, '')));
  t text := lower(btrim(coalesce(p_to, '')));
  gf numeric;
  gt numeric;
begin
  if p_qty is null then return null; end if;
  if f = t then return p_qty; end if;
  gf := case f when 'g' then 1 when 'kg' then 1000 when 'oz' then 28.349523125 when 'lb' then 453.59237 end;
  gt := case t when 'g' then 1 when 'kg' then 1000 when 'oz' then 28.349523125 when 'lb' then 453.59237 end;
  if gf is null or gt is null then return null; end if;
  return p_qty * gf / gt;
end;
$$;
grant execute on function public.po_convert_qty(numeric, text, text) to authenticated, service_role;

-- 4a) Internal: insert a receipt and update the PO status. The PO row is
-- locked first (the same lock update_purchase_order and set_po_status take).
create or replace function public._record_po_receipt(
  p_line_id uuid, p_quantity numeric, p_receiving_log_id uuid, p_note text, p_received_at timestamptz, p_received_by uuid
) returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  v_po purchase_orders%rowtype;
  v_line po_lines%rowtype;
  v_receipt_id uuid;
  v_all_received boolean;
  v_any boolean;
  v_new_status text;
  v_received numeric;
begin
  select * into v_line from po_lines where id = p_line_id;
  if v_line.id is null then
    raise exception 'Purchase order line not found.' using errcode = '22023';
  end if;
  select * into v_po from purchase_orders where id = v_line.po_id for update;
  if v_po.deleted_at is not null then
    raise exception 'This purchase order was deleted.' using errcode = '22023';
  end if;
  if v_po.status not in ('open', 'partially_received') then
    raise exception 'Purchase order % is %, so it can''t receive stock.', v_po.po_number,
      case v_po.status when 'legacy' then 'from before tracking' else replace(v_po.status, '_', ' ') end
      using errcode = '22023';
  end if;
  if p_quantity is null or p_quantity = 0 then
    raise exception 'Enter a quantity other than 0.' using errcode = '22023';
  end if;
  if p_quantity < 0 and nullif(btrim(p_note), '') is null then
    raise exception 'A correction (negative quantity) needs a note.' using errcode = '22023';
  end if;

  insert into purchase_order_receipts (po_line_id, quantity, received_at, received_by, receiving_log_id, note)
  values (p_line_id, p_quantity, coalesce(p_received_at, now()), p_received_by, p_receiving_log_id, nullif(btrim(p_note), ''))
  returning id into v_receipt_id;

  select bool_and(coalesce(t.total, 0) >= l.quantity), bool_or(coalesce(t.total, 0) > 0)
    into v_all_received, v_any
  from po_lines l
  left join (select po_line_id, sum(quantity) as total from purchase_order_receipts group by po_line_id) t on t.po_line_id = l.id
  where l.po_id = v_po.id;
  v_new_status := case when v_all_received then 'received' when v_any then 'partially_received' else 'open' end;
  if v_new_status <> v_po.status then
    update purchase_orders
       set status = v_new_status, status_changed_at = now(), status_changed_by = p_received_by
     where id = v_po.id;
  end if;

  select coalesce(sum(quantity), 0) into v_received from purchase_order_receipts where po_line_id = p_line_id;
  return jsonb_build_object(
    'receipt_id', v_receipt_id,
    'po_status', v_new_status,
    'line_ordered', v_line.quantity,
    'line_received', v_received,
    'unit', v_line.unit
  );
end;
$$;
revoke all on function public._record_po_receipt(uuid, numeric, uuid, text, timestamptz, uuid) from public, anon, authenticated;
grant execute on function public._record_po_receipt(uuid, numeric, uuid, text, timestamptz, uuid) to service_role;

-- 4b) Record a receipt from the PO page (Purchase Orders feature). The
-- quantity is in the line's unit, or in p_unit when given (converted).
create or replace function public.record_po_receipt(
  p_line_id uuid, p_quantity numeric, p_receiving_log_id uuid default null, p_note text default null,
  p_unit text default null, p_received_at timestamptz default null
) returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  v_line po_lines%rowtype;
  v_qty numeric := p_quantity;
begin
  if not (is_active_employee() and has_feature('inventory.purchase_orders')) then
    raise exception 'You do not have access to Purchase Orders.' using errcode = '42501';
  end if;
  select * into v_line from po_lines where id = p_line_id;
  if v_line.id is null then
    raise exception 'Purchase order line not found.' using errcode = '22023';
  end if;
  if p_unit is not null then
    v_qty := po_convert_qty(p_quantity, p_unit, v_line.unit);
    if v_qty is null then
      raise exception 'The unit % can''t be converted to this line''s unit (%).', p_unit, v_line.unit using errcode = '22023';
    end if;
  end if;
  if p_receiving_log_id is not null and not exists (select 1 from log_entries where id = p_receiving_log_id) then
    raise exception 'Receiving log entry not found.' using errcode = '22023';
  end if;
  return _record_po_receipt(p_line_id, v_qty, p_receiving_log_id, p_note, p_received_at, auth.uid());
end;
$$;
revoke all on function public.record_po_receipt(uuid, numeric, uuid, text, text, timestamptz) from public, anon;
grant execute on function public.record_po_receipt(uuid, numeric, uuid, text, text, timestamptz) to authenticated;

-- 4c) Mark as received (close a short shipment) or Cancel. A note is
-- required; legacy, received and cancelled POs can't change.
create or replace function public.set_po_status(p_po_id uuid, p_status text, p_note text)
returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  v_po purchase_orders%rowtype;
begin
  if not (is_active_employee() and has_feature('inventory.purchase_orders')) then
    raise exception 'You do not have access to Purchase Orders.' using errcode = '42501';
  end if;
  if p_status not in ('received', 'cancelled') then
    raise exception 'A purchase order can only be marked received or cancelled here.' using errcode = '22023';
  end if;
  if nullif(btrim(p_note), '') is null then
    raise exception 'Add a note explaining why.' using errcode = '22023';
  end if;
  select * into v_po from purchase_orders where id = p_po_id for update;
  if v_po.id is null or v_po.deleted_at is not null then
    raise exception 'Purchase order not found.' using errcode = '22023';
  end if;
  if v_po.status = 'legacy' then
    raise exception 'Purchase orders from before tracking can''t be received or cancelled.' using errcode = '22023';
  end if;
  if v_po.status not in ('open', 'partially_received') then
    raise exception 'This purchase order is already %.', v_po.status using errcode = '22023';
  end if;
  update purchase_orders
     set status = p_status, status_changed_at = now(), status_changed_by = auth.uid(), status_note = btrim(p_note)
   where id = p_po_id;
  return jsonb_build_object('id', p_po_id, 'status', p_status);
end;
$$;
revoke all on function public.set_po_status(uuid, text, text) from public, anon;
grant execute on function public.set_po_status(uuid, text, text) to authenticated;

-- 4d) The Receiving Log's "Against purchase order" list: open lines for one
-- raw material, with only what the field shows. POs store the vendor as
-- text (no supplier record), so p_supplier_id is accepted but not used to
-- filter.
create or replace function public.po_lines_for_receiving(p_raw_material_id uuid, p_supplier_id uuid default null)
returns table (
  line_id uuid, po_number text, supplier_name text, quantity_ordered numeric, quantity_received numeric, unit text, po_date date
)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not (is_active_employee() and has_any_feature(array['compliance.logs', 'inventory.raw_materials'])) then
    raise exception 'You do not have access to receiving.' using errcode = '42501';
  end if;
  return query
    select l.id, po.po_number, po.vendor_name, l.quantity,
           coalesce((select sum(r.quantity) from purchase_order_receipts r where r.po_line_id = l.id), 0)::numeric,
           l.unit, po.order_date
    from po_lines l
    join purchase_orders po on po.id = l.po_id
    where l.raw_material_id = p_raw_material_id
      and po.deleted_at is null
      and po.status in ('open', 'partially_received')
    order by po.order_date, po.po_number, l.line_number;
end;
$$;
revoke all on function public.po_lines_for_receiving(uuid, uuid) from public, anon;
grant execute on function public.po_lines_for_receiving(uuid, uuid) to authenticated;

-- 4e) Tracked lines per raw material (not cancelled, not legacy, not
-- deleted): On order and Last ordered on Raw Materials, incoming stock in
-- the capacity view, and reorder alerts all compute from this.
create or replace function public.po_lines_for_raw_materials()
returns table (
  line_id uuid, po_id uuid, po_number text, supplier_name text, po_date date, po_status text,
  raw_material_id uuid, quantity_ordered numeric, quantity_received numeric, unit text
)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not (is_active_employee() and has_any_feature(array['inventory.raw_materials', 'inventory.purchase_orders', 'production.optimization'])) then
    raise exception 'You do not have access to raw material orders.' using errcode = '42501';
  end if;
  return query
    select l.id, po.id, po.po_number, po.vendor_name, po.order_date, po.status, l.raw_material_id, l.quantity,
           coalesce((select sum(r.quantity) from purchase_order_receipts r where r.po_line_id = l.id), 0)::numeric,
           l.unit
    from po_lines l
    join purchase_orders po on po.id = l.po_id
    where l.raw_material_id is not null
      and po.deleted_at is null
      and po.status not in ('cancelled', 'legacy')
    order by po.order_date desc, po.po_number desc, l.line_number;
end;
$$;
revoke all on function public.po_lines_for_raw_materials() from public, anon;
grant execute on function public.po_lines_for_raw_materials() to authenticated;

-- 4f) Raw material choices for the PO editor's line picker (Purchase Orders
-- users can't read inventory_items directly): id, name and unit only.
create or replace function public.raw_materials_for_po()
returns table (id uuid, name text, unit text)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not (is_active_employee() and has_any_feature(array['inventory.purchase_orders', 'inventory.raw_materials'])) then
    raise exception 'You do not have access to Purchase Orders.' using errcode = '42501';
  end if;
  return query select i.id, i.name, i.unit from inventory_items i order by lower(i.name), i.id;
end;
$$;
revoke all on function public.raw_materials_for_po() from public, anon;
grant execute on function public.raw_materials_for_po() to authenticated;

-- 4g) The Alerts page Reorder section: raw materials with a par level, with
-- the preferred supplier and its lead time (when recorded). Raw Materials or
-- Procurement feature. The below-par rule itself runs in the app
-- (src/lib/poTracking.ts), the same code as the badge and the Raw Materials tag.
create or replace function public.raw_materials_par_status()
returns table (
  id uuid, name text, unit text, quantity_on_hand numeric, par_level numeric, preferred_supplier text, lead_time_days integer
)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not (is_active_employee() and has_any_feature(array['inventory.raw_materials', 'inventory.purchase_orders'])) then
    raise exception 'You do not have access to raw materials.' using errcode = '42501';
  end if;
  return query
    select i.id, i.name, i.unit, i.quantity_on_hand::numeric, i.par_level::numeric, s.name,
           nullif(to_jsonb(r)->>'lead_time_days', '')::integer
    from inventory_items i
    left join raw_material_suppliers r on r.raw_material_id = i.id and r.is_preferred and r.archived_at is null
    left join suppliers s on s.id = r.supplier_id
    where i.par_level is not null and i.par_level > 0
    order by lower(i.name), i.id;
end;
$$;
revoke all on function public.raw_materials_par_status() from public, anon;
grant execute on function public.raw_materials_par_status() to authenticated;

-- 5) PO save functions: the same behavior plus raw_material_id per line ----------
-- Checks a line's raw material: it must exist, and the line's unit must
-- convert to the material's unit.
create or replace function public._po_check_line_material(p_line_number integer, p_raw_material_id uuid, p_unit text)
returns void language plpgsql stable set search_path = public, pg_temp as $$
declare
  v_item inventory_items%rowtype;
begin
  if p_raw_material_id is null then return; end if;
  select * into v_item from inventory_items where id = p_raw_material_id;
  if v_item.id is null then
    raise exception 'Line %: the raw material was not found.', p_line_number;
  end if;
  if po_convert_qty(1, p_unit, v_item.unit) is null then
    raise exception 'Line %: the unit "%" can''t be converted to %''s unit "%".', p_line_number, btrim(p_unit), v_item.name, v_item.unit;
  end if;
end;
$$;

create or replace function public.create_purchase_order(payload jsonb)
returns jsonb
language plpgsql
security invoker
as $$
declare
  v_profile company_profiles%rowtype;
  v_assigned record;
  v_po_id uuid;
  v_lines jsonb := payload->'lines';
  v_line jsonb;
  v_line_count integer;
  v_line_number integer := 0;
  v_quantity numeric;
  v_unit_price numeric;
  v_line_total numeric;
  v_subtotal numeric := 0;
  v_shipping numeric := coalesce((payload->>'shipping_cost')::numeric, 0);
  v_tax_exempt boolean := coalesce((payload->>'tax_exempt')::boolean, false);
  v_tax_rate numeric := coalesce((payload->>'tax_rate_percent')::numeric, 0);
  v_tax_amount numeric;
  v_total numeric;
  v_raw_material_id uuid;
begin
  if payload->>'company_profile_id' is null then
    raise exception 'A business (company profile) is required.';
  end if;
  select * into v_profile from company_profiles where id = (payload->>'company_profile_id')::uuid;
  if v_profile.id is null then
    raise exception 'Selected business was not found.';
  end if;

  if payload->>'order_date' is null then raise exception 'Order date is required.'; end if;
  if payload->>'needed_by_date' is null then raise exception 'Needed-by date is required.'; end if;
  if trim(coalesce(payload->>'vendor_name', '')) = '' then raise exception 'Vendor name is required.'; end if;
  if trim(coalesce(payload->>'vendor_address_line1', '')) = '' then raise exception 'Vendor address is required.'; end if;
  if trim(coalesce(payload->>'vendor_city', '')) = '' then raise exception 'Vendor city is required.'; end if;
  if trim(coalesce(payload->>'vendor_state', '')) = '' then raise exception 'Vendor state/region is required.'; end if;
  if trim(coalesce(payload->>'vendor_zip', '')) = '' then raise exception 'Vendor zip/postal code is required.'; end if;
  if trim(coalesce(payload->>'vendor_country', '')) = '' then raise exception 'Vendor country is required.'; end if;
  if trim(coalesce(payload->>'payment_terms', '')) = '' then raise exception 'Payment terms are required.'; end if;
  if trim(coalesce(payload->>'shipping_method', '')) = '' then raise exception 'Shipping method is required.'; end if;
  if trim(coalesce(payload->>'freight_terms', '')) = '' then raise exception 'Freight terms are required.'; end if;
  if trim(coalesce(payload->>'prepared_by_name', '')) = '' then raise exception 'Prepared by is required.'; end if;
  if trim(coalesce(payload->>'authorized_by_name', '')) = '' then raise exception 'Authorized by is required.'; end if;
  if trim(coalesce(payload->>'authorized_by_title', '')) = '' then raise exception 'Authorized-by title is required.'; end if;
  if trim(coalesce(payload->>'buyer_phone', '')) = '' then raise exception 'Buyer phone is required.'; end if;
  if trim(coalesce(payload->>'buyer_email', '')) = '' then raise exception 'Buyer email is required.'; end if;
  if payload->'ship_to' is null then raise exception 'Ship-to is required.'; end if;
  if trim(coalesce(payload->'ship_to'->>'name', '')) = '' then raise exception 'Ship-to name is required.'; end if;
  if trim(coalesce(payload->'ship_to'->>'address_line1', '')) = '' then raise exception 'Ship-to address is required.'; end if;
  if trim(coalesce(payload->'ship_to'->>'city', '')) = '' then raise exception 'Ship-to city is required.'; end if;
  if trim(coalesce(payload->'ship_to'->>'state', '')) = '' then raise exception 'Ship-to state is required.'; end if;
  if trim(coalesce(payload->'ship_to'->>'zip', '')) = '' then raise exception 'Ship-to zip is required.'; end if;
  if trim(coalesce(payload->'ship_to'->>'country', '')) = '' then raise exception 'Ship-to country is required.'; end if;

  if v_lines is null or jsonb_typeof(v_lines) <> 'array' then
    raise exception 'At least one line item is required.';
  end if;
  v_line_count := jsonb_array_length(v_lines);
  if v_line_count < 1 then raise exception 'At least one line item is required.'; end if;
  if v_line_count > 100 then raise exception 'A purchase order can have at most 100 line items.'; end if;

  v_assigned := public.assign_po_number(v_profile.po_prefix);

  insert into purchase_orders (
    po_number, prefix, year, sequence,
    company_profile_id, company_snapshot,
    order_date, needed_by_date,
    vendor_name, vendor_contact_name, vendor_email, vendor_phone, vendor_account_number,
    vendor_address_line1, vendor_address_line2, vendor_city, vendor_state, vendor_zip, vendor_country,
    ship_to,
    payment_terms, shipping_method, freight_terms, reference_number,
    prepared_by_name, authorized_by_name, authorized_by_title, buyer_phone, buyer_email,
    shipping_cost, tax_exempt, tax_rate_percent, subtotal, tax_amount, total,
    special_instructions, terms_text, notes_to_vendor, internal_notes,
    created_by_account
  ) values (
    v_assigned.po_number, v_profile.po_prefix, v_assigned.po_year, v_assigned.po_sequence,
    v_profile.id, jsonb_build_object(
      'display_name', v_profile.display_name, 'legal_name', v_profile.legal_name,
      'address_line1', v_profile.address_line1, 'address_line2', v_profile.address_line2,
      'city', v_profile.city, 'state', v_profile.state, 'zip', v_profile.zip, 'country', v_profile.country,
      'phone', v_profile.phone, 'email', v_profile.email, 'website', v_profile.website,
      'logo_path', v_profile.logo_path, 'accent_color', v_profile.accent_color,
      'footer_note', v_profile.footer_note
    ),
    (payload->>'order_date')::date, (payload->>'needed_by_date')::date,
    trim(payload->>'vendor_name'), payload->>'vendor_contact_name', payload->>'vendor_email', payload->>'vendor_phone', payload->>'vendor_account_number',
    trim(payload->>'vendor_address_line1'), payload->>'vendor_address_line2', trim(payload->>'vendor_city'), trim(payload->>'vendor_state'), trim(payload->>'vendor_zip'), trim(payload->>'vendor_country'),
    payload->'ship_to',
    trim(payload->>'payment_terms'), trim(payload->>'shipping_method'), trim(payload->>'freight_terms'), payload->>'reference_number',
    trim(payload->>'prepared_by_name'), trim(payload->>'authorized_by_name'), trim(payload->>'authorized_by_title'), trim(payload->>'buyer_phone'), trim(payload->>'buyer_email'),
    v_shipping, v_tax_exempt, v_tax_rate, 0, 0, 0,
    payload->>'special_instructions', coalesce(payload->>'terms_text', ''), payload->>'notes_to_vendor', payload->>'internal_notes',
    (payload->>'created_by_account')::uuid
  ) returning id into v_po_id;

  for v_line in select * from jsonb_array_elements(v_lines) loop
    v_line_number := v_line_number + 1;
    if trim(coalesce(v_line->>'description', '')) = '' then raise exception 'Line %: description is required.', v_line_number; end if;
    if trim(coalesce(v_line->>'unit', '')) = '' then raise exception 'Line %: unit is required.', v_line_number; end if;
    v_quantity := (v_line->>'quantity')::numeric;
    if v_quantity is null or v_quantity <= 0 then raise exception 'Line %: quantity must be greater than 0.', v_line_number; end if;
    v_unit_price := (v_line->>'unit_price')::numeric;
    if v_unit_price is null or v_unit_price <= 0 then raise exception 'Line %: unit price must be greater than 0.', v_line_number; end if;
    v_raw_material_id := nullif(v_line->>'raw_material_id', '')::uuid;
    perform public._po_check_line_material(v_line_number, v_raw_material_id, v_line->>'unit');
    v_line_total := round(v_quantity * v_unit_price, 2);
    v_subtotal := v_subtotal + v_line_total;

    insert into po_lines (po_id, line_number, item_number, description, quantity, unit, unit_price, line_total, raw_material_id)
    values (v_po_id, v_line_number, v_line->>'item_number', trim(v_line->>'description'), v_quantity, trim(v_line->>'unit'), v_unit_price, v_line_total, v_raw_material_id);
  end loop;

  if v_tax_exempt then
    v_tax_amount := 0;
  else
    v_tax_amount := round(v_subtotal * (v_tax_rate / 100.0), 2);
  end if;
  v_total := v_subtotal + v_shipping + v_tax_amount;

  update purchase_orders
  set subtotal = v_subtotal, tax_amount = v_tax_amount, total = v_total
  where id = v_po_id;

  return jsonb_build_object('id', v_po_id, 'po_number', v_assigned.po_number);
end;
$$;

create or replace function public.update_purchase_order(payload jsonb)
returns jsonb
language plpgsql
security invoker
as $$
declare
  v_po_id uuid := (payload->>'id')::uuid;
  v_existing purchase_orders%rowtype;
  v_profile company_profiles%rowtype;
  v_refresh_snapshot boolean := coalesce((payload->>'refresh_company_snapshot')::boolean, false);
  v_snapshot jsonb;
  v_lines jsonb := payload->'lines';
  v_line jsonb;
  v_line_count integer;
  v_line_number integer := 0;
  v_quantity numeric;
  v_unit_price numeric;
  v_line_total numeric;
  v_subtotal numeric := 0;
  v_shipping numeric := coalesce((payload->>'shipping_cost')::numeric, 0);
  v_tax_exempt boolean := coalesce((payload->>'tax_exempt')::boolean, false);
  v_tax_rate numeric := coalesce((payload->>'tax_rate_percent')::numeric, 0);
  v_tax_amount numeric;
  v_total numeric;
  v_raw_material_id uuid;
  v_locked boolean;
  v_same_lines boolean;
begin
  if v_po_id is null then raise exception 'Missing purchase order id.'; end if;
  -- Lock the PO first: record_po_receipt takes the same lock, so a receipt
  -- can't land between the check below and the line rewrite.
  select * into v_existing from purchase_orders where id = v_po_id for update;
  if v_existing.id is null then raise exception 'Purchase order not found.'; end if;
  if v_existing.deleted_at is not null then raise exception 'A deleted purchase order cannot be edited.'; end if;

  if payload->>'company_profile_id' is null then raise exception 'A business (company profile) is required.'; end if;
  select * into v_profile from company_profiles where id = (payload->>'company_profile_id')::uuid;
  if v_profile.id is null then raise exception 'Selected business was not found.'; end if;

  if payload->>'order_date' is null then raise exception 'Order date is required.'; end if;
  if payload->>'needed_by_date' is null then raise exception 'Needed-by date is required.'; end if;
  if trim(coalesce(payload->>'vendor_name', '')) = '' then raise exception 'Vendor name is required.'; end if;
  if trim(coalesce(payload->>'vendor_address_line1', '')) = '' then raise exception 'Vendor address is required.'; end if;
  if trim(coalesce(payload->>'vendor_city', '')) = '' then raise exception 'Vendor city is required.'; end if;
  if trim(coalesce(payload->>'vendor_state', '')) = '' then raise exception 'Vendor state/region is required.'; end if;
  if trim(coalesce(payload->>'vendor_zip', '')) = '' then raise exception 'Vendor zip/postal code is required.'; end if;
  if trim(coalesce(payload->>'vendor_country', '')) = '' then raise exception 'Vendor country is required.'; end if;
  if trim(coalesce(payload->>'payment_terms', '')) = '' then raise exception 'Payment terms are required.'; end if;
  if trim(coalesce(payload->>'shipping_method', '')) = '' then raise exception 'Shipping method is required.'; end if;
  if trim(coalesce(payload->>'freight_terms', '')) = '' then raise exception 'Freight terms are required.'; end if;
  if trim(coalesce(payload->>'prepared_by_name', '')) = '' then raise exception 'Prepared by is required.'; end if;
  if trim(coalesce(payload->>'authorized_by_name', '')) = '' then raise exception 'Authorized by is required.'; end if;
  if trim(coalesce(payload->>'authorized_by_title', '')) = '' then raise exception 'Authorized-by title is required.'; end if;
  if trim(coalesce(payload->>'buyer_phone', '')) = '' then raise exception 'Buyer phone is required.'; end if;
  if trim(coalesce(payload->>'buyer_email', '')) = '' then raise exception 'Buyer email is required.'; end if;
  if payload->'ship_to' is null then raise exception 'Ship-to is required.'; end if;
  if trim(coalesce(payload->'ship_to'->>'name', '')) = '' then raise exception 'Ship-to name is required.'; end if;
  if trim(coalesce(payload->'ship_to'->>'address_line1', '')) = '' then raise exception 'Ship-to address is required.'; end if;
  if trim(coalesce(payload->'ship_to'->>'city', '')) = '' then raise exception 'Ship-to city is required.'; end if;
  if trim(coalesce(payload->'ship_to'->>'state', '')) = '' then raise exception 'Ship-to state is required.'; end if;
  if trim(coalesce(payload->'ship_to'->>'zip', '')) = '' then raise exception 'Ship-to zip is required.'; end if;
  if trim(coalesce(payload->'ship_to'->>'country', '')) = '' then raise exception 'Ship-to country is required.'; end if;

  if v_lines is null or jsonb_typeof(v_lines) <> 'array' then raise exception 'At least one line item is required.'; end if;
  v_line_count := jsonb_array_length(v_lines);
  if v_line_count < 1 then raise exception 'At least one line item is required.'; end if;
  if v_line_count > 100 then raise exception 'A purchase order can have at most 100 line items.'; end if;

  if v_refresh_snapshot then
    v_snapshot := jsonb_build_object(
      'display_name', v_profile.display_name, 'legal_name', v_profile.legal_name,
      'address_line1', v_profile.address_line1, 'address_line2', v_profile.address_line2,
      'city', v_profile.city, 'state', v_profile.state, 'zip', v_profile.zip, 'country', v_profile.country,
      'phone', v_profile.phone, 'email', v_profile.email, 'website', v_profile.website,
      'logo_path', v_profile.logo_path, 'accent_color', v_profile.accent_color,
      'footer_note', v_profile.footer_note
    );
  else
    v_snapshot := v_existing.company_snapshot;
  end if;

  -- Lines locked once a line has a receipt or the PO is received, cancelled or legacy.
  v_locked := v_existing.status in ('received', 'cancelled', 'legacy')
    or exists (select 1 from purchase_order_receipts r join po_lines l on l.id = r.po_line_id where l.po_id = v_po_id);
  select
    (select count(*) from po_lines where po_id = v_po_id) = v_line_count
    and not exists (
      select 1
      from jsonb_array_elements(v_lines) with ordinality as s(line, n)
      left join po_lines l on l.po_id = v_po_id and l.line_number = s.n
      where l.id is null
         or coalesce(l.item_number, '') is distinct from coalesce(s.line->>'item_number', '')
         or l.description is distinct from trim(coalesce(s.line->>'description', ''))
         or l.quantity is distinct from (s.line->>'quantity')::numeric
         or l.unit is distinct from trim(coalesce(s.line->>'unit', ''))
         or l.unit_price is distinct from (s.line->>'unit_price')::numeric
         or l.raw_material_id is distinct from nullif(s.line->>'raw_material_id', '')::uuid
    )
  into v_same_lines;

  if v_locked and not v_same_lines then
    raise exception 'This purchase order has receipts or is closed, so its lines can''t be edited. Use Mark as received or Cancel, and create a new PO if the lines were wrong.';
  end if;

  if v_same_lines then
    -- Header-only edit: keep the lines (and their receipts) as they are.
    select coalesce(sum(line_total), 0) into v_subtotal from po_lines where po_id = v_po_id;
  else
    delete from po_lines where po_id = v_po_id;

    for v_line in select * from jsonb_array_elements(v_lines) loop
      v_line_number := v_line_number + 1;
      if trim(coalesce(v_line->>'description', '')) = '' then raise exception 'Line %: description is required.', v_line_number; end if;
      if trim(coalesce(v_line->>'unit', '')) = '' then raise exception 'Line %: unit is required.', v_line_number; end if;
      v_quantity := (v_line->>'quantity')::numeric;
      if v_quantity is null or v_quantity <= 0 then raise exception 'Line %: quantity must be greater than 0.', v_line_number; end if;
      v_unit_price := (v_line->>'unit_price')::numeric;
      if v_unit_price is null or v_unit_price <= 0 then raise exception 'Line %: unit price must be greater than 0.', v_line_number; end if;
      v_raw_material_id := nullif(v_line->>'raw_material_id', '')::uuid;
      perform public._po_check_line_material(v_line_number, v_raw_material_id, v_line->>'unit');
      v_line_total := round(v_quantity * v_unit_price, 2);
      v_subtotal := v_subtotal + v_line_total;

      insert into po_lines (po_id, line_number, item_number, description, quantity, unit, unit_price, line_total, raw_material_id)
      values (v_po_id, v_line_number, v_line->>'item_number', trim(v_line->>'description'), v_quantity, trim(v_line->>'unit'), v_unit_price, v_line_total, v_raw_material_id);
    end loop;
  end if;

  if v_tax_exempt then
    v_tax_amount := 0;
  else
    v_tax_amount := round(v_subtotal * (v_tax_rate / 100.0), 2);
  end if;
  v_total := v_subtotal + v_shipping + v_tax_amount;

  update purchase_orders set
    company_profile_id = v_profile.id,
    company_snapshot = v_snapshot,
    order_date = (payload->>'order_date')::date,
    needed_by_date = (payload->>'needed_by_date')::date,
    vendor_name = trim(payload->>'vendor_name'),
    vendor_contact_name = payload->>'vendor_contact_name',
    vendor_email = payload->>'vendor_email',
    vendor_phone = payload->>'vendor_phone',
    vendor_account_number = payload->>'vendor_account_number',
    vendor_address_line1 = trim(payload->>'vendor_address_line1'),
    vendor_address_line2 = payload->>'vendor_address_line2',
    vendor_city = trim(payload->>'vendor_city'),
    vendor_state = trim(payload->>'vendor_state'),
    vendor_zip = trim(payload->>'vendor_zip'),
    vendor_country = trim(payload->>'vendor_country'),
    ship_to = payload->'ship_to',
    payment_terms = trim(payload->>'payment_terms'),
    shipping_method = trim(payload->>'shipping_method'),
    freight_terms = trim(payload->>'freight_terms'),
    reference_number = payload->>'reference_number',
    prepared_by_name = trim(payload->>'prepared_by_name'),
    authorized_by_name = trim(payload->>'authorized_by_name'),
    authorized_by_title = trim(payload->>'authorized_by_title'),
    buyer_phone = trim(payload->>'buyer_phone'),
    buyer_email = trim(payload->>'buyer_email'),
    shipping_cost = v_shipping,
    tax_exempt = v_tax_exempt,
    tax_rate_percent = v_tax_rate,
    subtotal = v_subtotal,
    tax_amount = v_tax_amount,
    total = v_total,
    special_instructions = payload->>'special_instructions',
    terms_text = coalesce(payload->>'terms_text', ''),
    notes_to_vendor = payload->>'notes_to_vendor',
    internal_notes = payload->>'internal_notes'
  where id = v_po_id;

  return jsonb_build_object('id', v_po_id, 'po_number', v_existing.po_number);
end;
$$;

-- 6) submit_receiving_entry: unchanged, plus the optional payload key
-- po_line_id. The receiving route calls this with the service role (after
-- its Logs / Raw Materials check), which is what may run the internal
-- receipt helper.
create or replace function public.submit_receiving_entry(payload jsonb)
returns jsonb
language plpgsql
security invoker
as $$
declare
  v_log_type_id uuid := (payload->>'log_type_id')::uuid;
  v_raw_material_id uuid := (payload->>'raw_material_id')::uuid;
  v_created_new_material boolean := false;
  v_new_material jsonb := payload->'new_raw_material';
  v_entry_id uuid;
  v_corrects_entry_id uuid := (payload->>'corrects_entry_id')::uuid;
  v_lot_id text;
  v_quantity_added numeric := (payload->>'quantity_added')::numeric;
  v_original_quantity_added numeric := (payload->>'original_quantity_added')::numeric;
  v_delta numeric;
  v_adjustment_type text;
  v_note text;
  v_file jsonb;
  v_seq int;
  v_supplier_id uuid := nullif(payload->>'supplier_id', '')::uuid;
  v_supplier_name text;
  v_policy text;
  v_mode text;
  v_claimed_mode text := coalesce(payload->>'entry_mode', 'full');
  v_original receiving_details%rowtype;
  -- Optional link to a purchase order line (po_receiving_link.sql).
  v_po_line_id uuid := nullif(payload->>'po_line_id', '')::uuid;
  v_po_line po_lines%rowtype;
  v_po purchase_orders%rowtype;
  v_po_qty numeric;
  v_po_result jsonb;
begin
  if v_quantity_added is null or v_quantity_added <= 0 then
    raise exception 'Quantity received must be greater than 0.';
  end if;

  if v_corrects_entry_id is not null then
    select * into v_original from receiving_details where log_entry_id = v_corrects_entry_id;
    if not found then
      raise exception 'The entry being corrected was not found.';
    end if;
    -- A correction is the same physical shipment: material and supplier come from the original.
    v_raw_material_id := v_original.raw_material_id;
    v_new_material := null;
    v_supplier_id := v_original.supplier_id;
    v_supplier_name := v_original.supplier;
    v_mode := coalesce(v_original.entry_mode, 'full');
    v_policy := v_original.coa_policy_at_receipt;
  else
    if v_supplier_id is null then
      raise exception 'Choose a supplier.';
    end if;
    select s.name into v_supplier_name from suppliers s where s.id = v_supplier_id and s.archived_at is null;
    if v_supplier_name is null then
      raise exception 'Choose a supplier from the list.';
    end if;
    if v_raw_material_id is not null then
      select r.coa_policy into v_policy from raw_material_suppliers r
      where r.raw_material_id = v_raw_material_id and r.supplier_id = v_supplier_id and r.archived_at is null;
    end if;
    if coalesce((payload->>'forced_full')::boolean, false) or v_policy in ('included', 'request') then
      v_mode := 'full';
    else
      v_mode := 'simple';
    end if;
  end if;

  if v_claimed_mode <> v_mode then
    raise exception 'The form is out of date for this supplier and raw material (expected the % form). Reload and try again.', v_mode;
  end if;

  if v_mode = 'full' then
    if v_corrects_entry_id is null and nullif(btrim(payload->>'supplier_lot_number'), '') is null then
      raise exception 'Supplier lot number is required.';
    end if;
    if payload->>'packaging_intact' is null or payload->>'identity_verified' is null or payload->>'coa_received' is null then
      raise exception 'Packaging intact, identity verified, and COA received must each be answered.';
    end if;
  else
    if nullif(btrim(payload->>'supplier_lot_number'), '') is not null
       or payload->>'packaging_intact' is not null or payload->>'identity_verified' is not null
       or payload->>'coa_received' is not null or payload->>'quantity_received_grams' is not null
       or (jsonb_typeof(payload->'files') = 'array' and jsonb_array_length(payload->'files') > 0) then
      raise exception 'A simple receipt has no lot number, grams, packaging, identity, COA or documents.';
    end if;
  end if;

  if v_raw_material_id is null and v_new_material is not null then
    insert into inventory_items (name, unit, cost_per_unit, par_level, quantity_on_hand, last_count_date, user_id)
    values (
      v_new_material->>'name',
      v_new_material->>'unit',
      coalesce((v_new_material->>'cost_per_unit')::numeric, 0),
      case when v_new_material->>'par_level' is null or v_new_material->>'par_level' = ''
        then null else (v_new_material->>'par_level')::numeric end,
      0,
      null,
      (payload->>'created_by_account')::uuid
    )
    returning id into v_raw_material_id;
    v_created_new_material := true;
  end if;

  if v_raw_material_id is null then
    raise exception 'A raw material is required.';
  end if;

  if v_po_line_id is not null then
    if v_corrects_entry_id is not null then
      raise exception 'A correction can''t be linked to a purchase order. Record the PO correction from the purchase order page.';
    end if;
    select * into v_po_line from po_lines where id = v_po_line_id;
    if v_po_line.id is null then
      raise exception 'The purchase order line was not found.';
    end if;
    -- Same lock as set_po_status and update_purchase_order: a cancel can't
    -- land between this check and the receipt below.
    select * into v_po from purchase_orders where id = v_po_line.po_id for update;
    select * into v_po_line from po_lines where id = v_po_line_id for update;
    if v_po.deleted_at is not null or v_po.status not in ('open', 'partially_received') then
      raise exception 'Purchase order % is no longer open. Choose another order or leave "Against purchase order" blank.', v_po.po_number;
    end if;
    if v_po_line.raw_material_id is distinct from v_raw_material_id then
      raise exception 'That purchase order line is for a different raw material.';
    end if;
    v_po_qty := public.po_convert_qty(v_quantity_added, payload->>'material_unit_at_receipt', v_po_line.unit);
    if v_po_qty is null then
      raise exception 'The received unit (%) can''t be converted to the purchase order line''s unit (%).',
        coalesce(payload->>'material_unit_at_receipt', 'none'), v_po_line.unit;
    end if;
  end if;

  insert into log_entries (
    log_type_id, performed_at, performed_by_employee_id, performed_by_name,
    values, template_snapshot, is_out_of_spec, out_of_spec_details, corrective_action,
    corrects_entry_id, correction_reason, created_by_account
  ) values (
    v_log_type_id,
    (payload->>'performed_at')::timestamptz,
    (payload->>'performed_by_employee_id')::uuid,
    payload->>'performed_by_name',
    coalesce(payload->'values', '{}'::jsonb) || jsonb_build_object('supplier', v_supplier_name),
    coalesce(payload->'template_snapshot', '{}'::jsonb),
    false,
    null,
    null,
    v_corrects_entry_id,
    payload->>'correction_reason',
    (payload->>'created_by_account')::uuid
  )
  returning id into v_entry_id;

  if v_corrects_entry_id is not null then
    v_lot_id := v_original.internal_lot_id;
  end if;

  if v_lot_id is null then
    perform pg_advisory_xact_lock(hashtext('receiving_lot_id_' || to_char(now(), 'YYYYMMDD')));
    select coalesce(max(substring(internal_lot_id from '-(\d+)$')::int), 0) + 1 into v_seq
    from receiving_details
    where internal_lot_id like 'RM-' || to_char(now(), 'YYYYMMDD') || '-%';
    v_lot_id := 'RM-' || to_char(now(), 'YYYYMMDD') || '-' || lpad(v_seq::text, 3, '0');
  end if;

  insert into receiving_details (
    log_entry_id, raw_material_id, supplier, supplier_lot_number, internal_lot_id,
    quantity_received_grams, quantity_added_in_material_unit, material_unit_at_receipt,
    expiration_date, po_or_invoice_number, packaging_intact, identity_verified,
    coa_received, notes, created_new_raw_material, supplier_id, entry_mode, coa_policy_at_receipt
  ) values (
    v_entry_id, v_raw_material_id, v_supplier_name,
    case when v_corrects_entry_id is not null then v_original.supplier_lot_number
      else nullif(btrim(payload->>'supplier_lot_number'), '') end,
    v_lot_id,
    case when payload->>'quantity_received_grams' is null then null else (payload->>'quantity_received_grams')::numeric end,
    v_quantity_added,
    payload->>'material_unit_at_receipt',
    case when payload->>'expiration_date' is null or payload->>'expiration_date' = '' then null else (payload->>'expiration_date')::date end,
    payload->>'po_or_invoice_number',
    (payload->>'packaging_intact')::boolean,
    (payload->>'identity_verified')::boolean,
    (payload->>'coa_received')::boolean,
    payload->>'notes',
    v_created_new_material,
    v_supplier_id,
    -- Old receipts (null mode) keep null on their corrections too.
    case when v_corrects_entry_id is not null then v_original.entry_mode else v_mode end,
    v_policy
  );

  if jsonb_typeof(payload->'files') = 'array' then
    for v_file in select * from jsonb_array_elements(payload->'files')
    loop
      insert into log_entry_files (
        log_entry_id, file_path, original_filename, file_size_bytes, document_type, label,
        added_by_name, added_after_submit
      ) values (
        v_entry_id,
        v_file->>'path',
        v_file->>'original_filename',
        (v_file->>'file_size_bytes')::bigint,
        v_file->>'document_type',
        v_file->>'label',
        payload->>'performed_by_name',
        false
      );
    end loop;
  end if;

  if v_corrects_entry_id is not null then
    v_delta := v_quantity_added - coalesce(v_original_quantity_added, v_original.quantity_added_in_material_unit, 0);
    v_adjustment_type := 'receiving_log_correction';
    v_note := 'Receiving correction, entry ' || v_entry_id::text || ' (lot ' || v_lot_id || ')';
  else
    v_delta := v_quantity_added;
    v_adjustment_type := 'receiving_log';
    v_note := 'Received ' || v_quantity_added::text || ' ' || (payload->>'material_unit_at_receipt') ||
      ' (lot ' || v_lot_id || ', supplier ' || coalesce(v_supplier_name, '') || ')';
  end if;

  insert into inventory_adjustments (inventory_item, adjustment_type, quantity_delta, note, created_at, user_id, log_entry_id)
  values (v_raw_material_id, v_adjustment_type, v_delta, v_note, now(), (payload->>'created_by_account')::uuid, v_entry_id);

  update inventory_items
  set quantity_on_hand = quantity_on_hand + v_delta
  where id = v_raw_material_id;

  if v_po_line_id is not null then
    v_po_result := public._record_po_receipt(
      v_po_line_id, v_po_qty, v_entry_id, null,
      (payload->>'performed_at')::timestamptz, (payload->>'created_by_account')::uuid
    );
  end if;

  return jsonb_build_object(
    'entryId', v_entry_id,
    'rawMaterialId', v_raw_material_id,
    'internalLotId', v_lot_id,
    'createdNewRawMaterial', v_created_new_material,
    'entryMode', v_mode
  ) || case when v_po_result is null then '{}'::jsonb else jsonb_build_object('poReceipt', v_po_result) end;
end;
$$;

grant execute on function public.submit_receiving_entry(jsonb) to authenticated, service_role;

commit;
