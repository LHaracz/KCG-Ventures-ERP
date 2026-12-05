-- Expiration dates on ingredient lots and finished batches, expiry alerts,
-- ingredient lots used per batch, and the Lot Traceability report.
--
-- Run once in the Supabase SQL editor BEFORE pushing the code. Safe to run
-- more than once. Additive: no existing row is updated, no column dropped,
-- and allocation, picking, BOM, inventory and receiving math are unchanged.
--
-- 1) Ingredient lots are Receiving Log entries (receiving_details, append-
--    only). A lot is the original entry (corrects_entry_id is null); its
--    corrections are the same lot. New: receiving_details.retest_date
--    (written only when the entry is inserted) and the append-only
--    ingredient_lot_events table (expiry_set, retest_set, status_changed).
--    ingredient_lot_current is the ONE view every screen uses for a lot's
--    current state: the latest entry's values overridden by the latest event
--    of each type; status is 'active' until a status event says otherwise.
--    record_lot_event() is the only way to add an event.
-- 2) finished_goods_batches.expiration_date, filled on insert (when blank)
--    from the New York production date plus the product's existing
--    shelf_life_days. set_batch_expiry() changes it later, with history in
--    batch_expiry_events (append-only).
-- 3) batch_ingredient_lots (insert only): which ingredient lot went into a
--    batch. A row with no lot means "Lot not recorded" for that ingredient.
--    Written only by complete_botaniqals_production_with_lots(), a wrapper
--    that calls complete_botaniqals_production() unchanged in the same
--    transaction.
-- 4) submit_receiving_entry: unchanged except it also stores retest_date.
-- 5) Read-only report functions (Logs feature): trace_search, trace_forward,
--    trace_backward. They never return customer names, emails or addresses
--    (the app reads those live from Shopify, fulfillment feature only).
--    Retail invoices are matched by the order number typed on the invoice,
--    at read time; nothing is stored. Invoice rows are returned only to
--    admins (Retail is admin-only); others get a count.

begin;

do $$
begin
  if to_regclass('public.receiving_details') is null or to_regprocedure('public.submit_receiving_entry(jsonb)') is null then
    raise exception 'Run compliance_logs_receiving.sql, receiving_coa_modes.sql and po_receiving_link.sql first.';
  end if;
  if to_regprocedure('public._record_po_receipt(uuid, numeric, uuid, text, timestamptz, uuid)') is null then
    raise exception 'Run po_receiving_link.sql first.';
  end if;
  if to_regclass('public.finished_goods_batches') is null
     or to_regprocedure('public.complete_botaniqals_production(uuid, jsonb, jsonb, timestamptz)') is null then
    raise exception 'Run finished_goods_batches.sql first.';
  end if;
  if to_regprocedure('public.has_any_feature(text[])') is null or to_regprocedure('public.is_admin()') is null then
    raise exception 'Run employee_accounts_roles.sql first.';
  end if;
  if to_regclass('public.bom_lines') is null or to_regclass('public.products') is null then
    raise exception 'The products and bom_lines tables are required.';
  end if;
end $$;

-- 1) Ingredient lots ---------------------------------------------------------------
alter table public.receiving_details add column if not exists retest_date date;

create table if not exists public.ingredient_lot_events (
  id uuid primary key default gen_random_uuid(),
  receiving_log_id uuid not null references public.log_entries(id) on delete restrict,
  event_type text not null check (event_type in ('expiry_set', 'retest_set', 'status_changed')),
  expiration_date date,
  retest_date date,
  status text check (status in ('active', 'used_up', 'discarded')),
  note text,
  created_by uuid references auth.users(id) on delete set null,
  created_by_name text,
  created_at timestamptz not null default now(),
  constraint ingredient_lot_events_shape check (
    (event_type = 'expiry_set' and expiration_date is not null and retest_date is null and status is null)
    or (event_type = 'retest_set' and retest_date is not null and expiration_date is null and status is null)
    or (event_type = 'status_changed' and status is not null and expiration_date is null and retest_date is null
        and nullif(btrim(note), '') is not null)
  )
);
create index if not exists idx_ingredient_lot_events_lot on public.ingredient_lot_events(receiving_log_id, event_type, created_at desc);

create or replace function public.reject_update_delete_lot_tables()
returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  raise exception '% is append-only. Add a new entry instead.', tg_table_name using errcode = 'P0001';
end;
$$;
drop trigger if exists trg_ingredient_lot_events_append_only on public.ingredient_lot_events;
create trigger trg_ingredient_lot_events_append_only before update or delete on public.ingredient_lot_events
  for each row execute function public.reject_update_delete_lot_tables();

alter table public.ingredient_lot_events enable row level security;
revoke all on public.ingredient_lot_events from anon;
revoke insert, update, delete, truncate on public.ingredient_lot_events from authenticated;
grant select on public.ingredient_lot_events to authenticated;
grant all on public.ingredient_lot_events to service_role;
-- Same readers as receiving_details, so the current-state view gives everyone the same answer.
drop policy if exists ingredient_lot_events_read on public.ingredient_lot_events;
create policy ingredient_lot_events_read on public.ingredient_lot_events for select to authenticated
  using (is_active_employee() and has_any_feature(array['inventory.raw_materials', 'compliance.logs', 'production.planner', 'compliance.coas']));

-- The one current-state view. lot_id = the original receiving entry.
create or replace view public.ingredient_lot_current with (security_invoker = true) as
with recursive chain as (
  select le.id as lot_id, le.id as entry_id, le.created_at, le.entry_number
  from public.log_entries le
  join public.receiving_details rd on rd.log_entry_id = le.id
  where le.corrects_entry_id is null
  union all
  select c.lot_id, le.id, le.created_at, le.entry_number
  from public.log_entries le
  join chain c on le.corrects_entry_id = c.entry_id
  join public.receiving_details rd on rd.log_entry_id = le.id
),
latest as (
  select distinct on (lot_id) lot_id, entry_id
  from chain
  order by lot_id, created_at desc, entry_number desc
)
select
  l.lot_id,
  l.entry_id as latest_entry_id,
  rd.internal_lot_id,
  nullif(btrim(rd.supplier_lot_number), '') as supplier_lot_number,
  rd.raw_material_id,
  i.name as material_name,
  i.unit as material_unit,
  rd.supplier as supplier_name,
  rd.supplier_id,
  root.performed_at as received_at,
  rd.quantity_added_in_material_unit as quantity_received,
  rd.material_unit_at_receipt,
  rd.coa_received,
  rd.entry_mode,
  coalesce(ex.expiration_date, rd.expiration_date) as expiration_date,
  coalesce(rt.retest_date, rd.retest_date) as retest_date,
  coalesce(st.status, 'active') as status,
  st.created_at as status_changed_at,
  st.created_by_name as status_changed_by_name,
  st.note as status_note,
  (select count(*) from public.ingredient_lot_events e where e.receiving_log_id = l.lot_id)::int as event_count
from latest l
join public.receiving_details rd on rd.log_entry_id = l.entry_id
join public.log_entries root on root.id = l.lot_id
left join public.inventory_items i on i.id = rd.raw_material_id
left join lateral (
  select e.expiration_date from public.ingredient_lot_events e
  where e.receiving_log_id = l.lot_id and e.event_type = 'expiry_set' order by e.created_at desc, e.id desc limit 1
) ex on true
left join lateral (
  select e.retest_date from public.ingredient_lot_events e
  where e.receiving_log_id = l.lot_id and e.event_type = 'retest_set' order by e.created_at desc, e.id desc limit 1
) rt on true
left join lateral (
  select e.status, e.created_at, e.created_by_name, e.note from public.ingredient_lot_events e
  where e.receiving_log_id = l.lot_id and e.event_type = 'status_changed' order by e.created_at desc, e.id desc limit 1
) st on true;
grant select on public.ingredient_lot_current to authenticated, service_role;

-- Add expiry, change expiry or retest (a note is needed to replace a value),
-- Mark used up / Mark discarded / back to active (note always needed).
create or replace function public.record_lot_event(p_lot_id uuid, p_event_type text, p_value text, p_note text default null)
returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  v_cur ingredient_lot_current%rowtype;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_date date;
  v_status text;
  v_id uuid;
  v_name text;
begin
  if not (is_active_employee() and has_any_feature(array['compliance.logs', 'inventory.raw_materials'])) then
    raise exception 'You do not have access to the Receiving Log.' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtext('ingredient_lot_event_' || coalesce(p_lot_id::text, '')));
  select * into v_cur from ingredient_lot_current where lot_id = p_lot_id;
  if v_cur.lot_id is null then
    raise exception 'Ingredient lot not found.' using errcode = '22023';
  end if;
  select coalesce(nullif(btrim(concat_ws(' ', first_name, last_name)), ''), 'Employee') into v_name
  from employee_accounts where id = current_account_id();

  if p_event_type in ('expiry_set', 'retest_set') then
    begin
      v_date := nullif(btrim(coalesce(p_value, '')), '')::date;
    exception when others then
      raise exception 'Enter a valid date.' using errcode = '22023';
    end;
    if v_date is null then
      raise exception 'Enter a date.' using errcode = '22023';
    end if;
    if p_event_type = 'expiry_set' then
      if v_cur.expiration_date = v_date then
        raise exception 'The lot already has that expiration date.' using errcode = '22023';
      end if;
      if v_cur.expiration_date is not null and v_note is null then
        raise exception 'Add a note explaining why the expiration date is changing.' using errcode = '22023';
      end if;
      insert into ingredient_lot_events (receiving_log_id, event_type, expiration_date, note, created_by, created_by_name)
      values (p_lot_id, 'expiry_set', v_date, v_note, auth.uid(), v_name) returning id into v_id;
    else
      if v_cur.retest_date = v_date then
        raise exception 'The lot already has that retest date.' using errcode = '22023';
      end if;
      if v_cur.retest_date is not null and v_note is null then
        raise exception 'Add a note explaining why the retest date is changing.' using errcode = '22023';
      end if;
      insert into ingredient_lot_events (receiving_log_id, event_type, retest_date, note, created_by, created_by_name)
      values (p_lot_id, 'retest_set', v_date, v_note, auth.uid(), v_name) returning id into v_id;
    end if;
  elsif p_event_type = 'status_changed' then
    v_status := btrim(coalesce(p_value, ''));
    if v_status not in ('active', 'used_up', 'discarded') then
      raise exception 'Status must be active, used_up or discarded.' using errcode = '22023';
    end if;
    if v_note is null then
      raise exception 'Add a note explaining the status change.' using errcode = '22023';
    end if;
    if v_cur.status = v_status then
      raise exception 'The lot is already %.', replace(v_status, '_', ' ') using errcode = '22023';
    end if;
    insert into ingredient_lot_events (receiving_log_id, event_type, status, note, created_by, created_by_name)
    values (p_lot_id, 'status_changed', v_status, v_note, auth.uid(), v_name) returning id into v_id;
  else
    raise exception 'Unknown lot event.' using errcode = '22023';
  end if;
  return jsonb_build_object('event_id', v_id, 'lot_id', p_lot_id);
end;
$$;
revoke all on function public.record_lot_event(uuid, text, text, text) from public, anon;
grant execute on function public.record_lot_event(uuid, text, text, text) to authenticated;

-- 2) Batch expiry ---------------------------------------------------------------------
alter table public.finished_goods_batches add column if not exists expiration_date date;

-- Default expiry on a new batch: its New York production date plus the
-- product's shelf_life_days (plain day arithmetic). Only when blank and the
-- shelf life is a positive number; never recomputed later.
create or replace function public.fg_batch_default_expiry()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_days integer;
begin
  if new.expiration_date is null then
    select (to_jsonb(p)->>'shelf_life_days')::numeric::integer into v_days from products p where p.id = new.product_id;
    if v_days is not null and v_days > 0 then
      new.expiration_date := (new.submitted_at at time zone 'America/New_York')::date + v_days;
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.fg_batch_default_expiry() from public, anon, authenticated;
drop trigger if exists trg_fg_batches_default_expiry on public.finished_goods_batches;
create trigger trg_fg_batches_default_expiry before insert on public.finished_goods_batches
  for each row execute function public.fg_batch_default_expiry();

create table if not exists public.batch_expiry_events (
  id uuid primary key default gen_random_uuid(),
  batch_id uuid not null references public.finished_goods_batches(id) on delete restrict,
  old_expiration_date date,
  new_expiration_date date,
  note text,
  created_by uuid references auth.users(id) on delete set null,
  created_by_name text,
  created_at timestamptz not null default now()
);
create index if not exists idx_batch_expiry_events_batch on public.batch_expiry_events(batch_id, created_at desc);
drop trigger if exists trg_batch_expiry_events_append_only on public.batch_expiry_events;
create trigger trg_batch_expiry_events_append_only before update or delete on public.batch_expiry_events
  for each row execute function public.reject_update_delete_lot_tables();
alter table public.batch_expiry_events enable row level security;
revoke all on public.batch_expiry_events from anon;
revoke insert, update, delete, truncate on public.batch_expiry_events from authenticated;
grant select on public.batch_expiry_events to authenticated;
grant all on public.batch_expiry_events to service_role;
drop policy if exists batch_expiry_events_read on public.batch_expiry_events;
create policy batch_expiry_events_read on public.batch_expiry_events for select to authenticated
  using (is_active_employee() and has_any_feature(array['inventory.finished_products', 'compliance.logs']));

-- Change a batch's expiry (Finished Products Inventory feature). Replacing a
-- date needs a note; every change is kept in batch_expiry_events.
create or replace function public.set_batch_expiry(p_batch_id uuid, p_date date, p_note text default null)
returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  v_batch finished_goods_batches%rowtype;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_name text;
begin
  if not (is_active_employee() and has_feature('inventory.finished_products')) then
    raise exception 'You do not have access to Finished Products Inventory.' using errcode = '42501';
  end if;
  select * into v_batch from finished_goods_batches where id = p_batch_id for update;
  if v_batch.id is null then
    raise exception 'Batch not found.' using errcode = '22023';
  end if;
  if v_batch.expiration_date is not distinct from p_date then
    raise exception 'The batch already has that expiration date.' using errcode = '22023';
  end if;
  if v_batch.expiration_date is not null and v_note is null then
    raise exception 'Add a note explaining why the expiration date is changing.' using errcode = '22023';
  end if;
  select coalesce(nullif(btrim(concat_ws(' ', first_name, last_name)), ''), 'Employee') into v_name
  from employee_accounts where id = current_account_id();
  insert into batch_expiry_events (batch_id, old_expiration_date, new_expiration_date, note, created_by, created_by_name)
  values (p_batch_id, v_batch.expiration_date, p_date, v_note, auth.uid(), v_name);
  update finished_goods_batches set expiration_date = p_date where id = p_batch_id;
  return jsonb_build_object('batch_id', p_batch_id, 'expiration_date', p_date);
end;
$$;
revoke all on function public.set_batch_expiry(uuid, date, text) from public, anon;
grant execute on function public.set_batch_expiry(uuid, date, text) to authenticated;

-- 3) Ingredient lots used per batch (insert only) ------------------------------------
create table if not exists public.batch_ingredient_lots (
  id uuid primary key default gen_random_uuid(),
  batch_id uuid not null references public.finished_goods_batches(id) on delete restrict,
  raw_material_id uuid not null references public.inventory_items(id) on delete restrict,
  -- The original receiving entry of the lot; null = "Lot not recorded" for this ingredient.
  ingredient_lot_id uuid references public.log_entries(id) on delete restrict,
  quantity_used numeric check (quantity_used is null or quantity_used >= 0),
  recorded_at timestamptz not null default now(),
  recorded_by uuid references auth.users(id) on delete set null,
  -- Correction pattern (like the Receiving Log): a later row may supersede an earlier one.
  corrects_id uuid references public.batch_ingredient_lots(id) on delete restrict,
  correction_reason text,
  constraint batch_ingredient_lots_correction_reason check (corrects_id is null or nullif(btrim(correction_reason), '') is not null)
);
create index if not exists idx_batch_ingredient_lots_batch on public.batch_ingredient_lots(batch_id);
create index if not exists idx_batch_ingredient_lots_lot on public.batch_ingredient_lots(ingredient_lot_id) where ingredient_lot_id is not null;
drop trigger if exists trg_batch_ingredient_lots_append_only on public.batch_ingredient_lots;
create trigger trg_batch_ingredient_lots_append_only before update or delete on public.batch_ingredient_lots
  for each row execute function public.reject_update_delete_lot_tables();
alter table public.batch_ingredient_lots enable row level security;
revoke all on public.batch_ingredient_lots from anon;
revoke insert, update, delete, truncate on public.batch_ingredient_lots from authenticated;
grant select on public.batch_ingredient_lots to authenticated;
grant all on public.batch_ingredient_lots to service_role;
drop policy if exists batch_ingredient_lots_read on public.batch_ingredient_lots;
create policy batch_ingredient_lots_read on public.batch_ingredient_lots for select to authenticated
  using (is_active_employee() and has_any_feature(array['compliance.logs', 'inventory.finished_products', 'inventory.raw_materials', 'production.planner']));

-- Completion with lots: calls complete_botaniqals_production unchanged, then
-- records the lots for the batches that call created, in the same
-- transaction. p_lots = {"recorded_by": uuid, "rows": [{product_id,
-- raw_material_id, lot_id (null = not recorded), quantity_used (optional)}]}.
-- Null or no rows = exactly the existing function. Same access as the
-- existing function: service role only (the route checks the Planner feature).
create or replace function public.complete_botaniqals_production_with_lots(
  p_cycle_id uuid, p_actuals jsonb, p_snapshot jsonb, p_completed_at timestamptz default now(), p_lots jsonb default null
) returns jsonb
language plpgsql as $$
declare
  v_result jsonb;
  v_rows jsonb := case when jsonb_typeof(p_lots) = 'object' and jsonb_typeof(p_lots->'rows') = 'array' then p_lots->'rows' else null end;
  v_by uuid := nullif(p_lots->>'recorded_by', '')::uuid;
  v_row jsonb;
  v_batch uuid;
  v_product uuid;
  v_material uuid;
  v_lot uuid;
  v_qty numeric;
  v_lot_row ingredient_lot_current%rowtype;
  v_material_name text;
  v_product_name text;
begin
  v_result := public.complete_botaniqals_production(p_cycle_id, p_actuals, p_snapshot, p_completed_at);
  if v_rows is null or jsonb_array_length(v_rows) = 0 or coalesce((v_result->>'already_completed')::boolean, false) then
    return v_result;
  end if;

  for v_row in select * from jsonb_array_elements(v_rows) loop
    v_product := nullif(v_row->>'product_id', '')::uuid;
    v_material := nullif(v_row->>'raw_material_id', '')::uuid;
    v_lot := nullif(v_row->>'lot_id', '')::uuid;
    select (b->>'batch_id')::uuid into v_batch
    from jsonb_array_elements(coalesce(v_result->'batches', '[]'::jsonb)) b
    where b->>'product_id' = v_product::text;
    if v_batch is null or not exists (select 1 from finished_goods_batches where id = v_batch and production_cycle_id = p_cycle_id) then
      perform fo_fail('lot_batch_mismatch', 'Ingredient lots were given for a product that has no batch in this production.');
    end if;
    select name into v_product_name from products where id = v_product;
    select name into v_material_name from inventory_items where id = v_material;
    if v_material is null or not exists (select 1 from bom_lines where product = v_product and inventory_item = v_material) then
      perform fo_fail('lot_not_in_bom', format('%s is not an ingredient of %s.', coalesce(v_material_name, 'That raw material'), coalesce(v_product_name, 'this product')));
    end if;
    if v_row ? 'quantity_used' and v_row->>'quantity_used' is not null and v_row->>'quantity_used' <> '' then
      begin
        v_qty := (v_row->>'quantity_used')::numeric;
      exception when others then
        perform fo_fail('lot_bad_quantity', 'Quantity used must be a number.');
      end;
      if v_qty < 0 then
        perform fo_fail('lot_bad_quantity', 'Quantity used can''t be negative.');
      end if;
    else
      v_qty := null;
    end if;
    if v_lot is not null then
      select * into v_lot_row from ingredient_lot_current where lot_id = v_lot;
      if v_lot_row.lot_id is null or v_lot_row.raw_material_id is distinct from v_material then
        perform fo_fail('lot_wrong_ingredient', format('That lot is not a lot of %s.', coalesce(v_material_name, 'this ingredient')));
      end if;
      if v_lot_row.status <> 'active' then
        perform fo_fail('lot_inactive', format('Lot %s of %s is marked %s. Choose an active lot.',
          v_lot_row.internal_lot_id, coalesce(v_material_name, 'this ingredient'), replace(v_lot_row.status, '_', ' ')));
      end if;
    end if;
    insert into batch_ingredient_lots (batch_id, raw_material_id, ingredient_lot_id, quantity_used, recorded_by)
    values (v_batch, v_material, v_lot, v_qty, v_by);
  end loop;
  return v_result;
end;
$$;
revoke all on function public.complete_botaniqals_production_with_lots(uuid, jsonb, jsonb, timestamptz, jsonb) from public, anon, authenticated;
grant execute on function public.complete_botaniqals_production_with_lots(uuid, jsonb, jsonb, timestamptz, jsonb) to service_role;

-- 5) Lot Traceability (read-only, Logs feature) --------------------------------------
-- Order names compare after trimming spaces and one leading "#", exactly.
create or replace function public.trace_norm_order(p text)
returns text language sql immutable set search_path = public, pg_temp as $$
  select nullif(regexp_replace(btrim(coalesce(p, '')), '^#\s*', ''), '')
$$;

-- Orders that took units from the given batches (reversed picks excluded),
-- with ship date and tracking from the current (not voided) label.
create or replace function public._trace_orders(p_batch_ids uuid[])
returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  with picks as (
    select p.order_id, max(p.order_name) as order_name, b.batch_code, sum(p.qty)::int as qty
    from order_batch_picks p
    join finished_goods_batches b on b.id = p.batch_id
    where p.batch_id = any(p_batch_ids) and p.reversed_at is null
    group by p.order_id, b.batch_code
  ),
  orders as (
    select order_id, max(order_name) as order_name, sum(qty)::int as qty,
           jsonb_agg(jsonb_build_object('batch_code', batch_code, 'qty', qty) order by batch_code) as batches
    from picks group by order_id
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'order_id', o.order_id,
    'order_name', coalesce(nullif(btrim(o.order_name), ''), '#' || o.order_id),
    'status', os.status,
    'ship_date', case when fl.fulfilled_at is not null then to_char(fl.fulfilled_at at time zone 'America/New_York', 'YYYY-MM-DD') end,
    'tracking_number', fl.tracking_number,
    'tracking_url', fl.tracking_url,
    'units', o.qty,
    'batches', o.batches
  ) order by o.order_name, o.order_id), '[]'::jsonb)
  from orders o
  left join order_status os on os.shopify_order_id = o.order_id
  left join lateral (
    select f.fulfilled_at, f.tracking_number, f.tracking_url from fulfillment_log f
    where f.shopify_order_id = o.order_id and f.voided_at is null
    order by f.created_at desc limit 1
  ) fl on true
$$;

-- Retail invoices whose typed order number exactly matches a traced order.
-- More than one invoice for the same order = ambiguous: none shown.
create or replace function public._trace_invoices(p_orders jsonb)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_rows jsonb := '[]'::jsonb;
  v_matched int := 0;
  v_ambiguous int := 0;
  r record;
begin
  if to_regclass('public.invoices') is null then
    return jsonb_build_object('rows', '[]'::jsonb, 'matched_count', 0, 'ambiguous_count', 0, 'visible', is_admin());
  end if;
  for r in
    select o->>'order_name' as order_name, trace_norm_order(o->>'order_name') as norm,
           (select jsonb_agg(jsonb_build_object('invoice_number', i.invoice_number, 'invoice_date', i.invoice_date,
                                                'retailer', coalesce(rt.name, i.retailer_snapshot->>'name'))
                             order by i.invoice_number)
              from invoices i left join retailers rt on rt.id = i.retailer_id
             where i.deleted_at is null and trace_norm_order(i.order_number) = trace_norm_order(o->>'order_name')) as hits
    from jsonb_array_elements(coalesce(p_orders, '[]'::jsonb)) o
  loop
    continue when r.norm is null or r.hits is null;
    if jsonb_array_length(r.hits) > 1 then
      v_ambiguous := v_ambiguous + 1;
    else
      v_matched := v_matched + 1;
      v_rows := v_rows || jsonb_build_array(jsonb_build_object('order_name', r.order_name) || (r.hits->0));
    end if;
  end loop;
  return jsonb_build_object(
    'rows', case when is_admin() then v_rows else '[]'::jsonb end,
    'matched_count', v_matched,
    'ambiguous_count', v_ambiguous,
    'visible', is_admin()
  );
end;
$$;

create or replace function public._trace_lot_json(p_lot_id uuid)
returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'lot_id', c.lot_id,
    'internal_lot_id', c.internal_lot_id,
    'supplier_lot_number', c.supplier_lot_number,
    'raw_material_id', c.raw_material_id,
    'material_name', c.material_name,
    'material_unit', c.material_unit,
    'supplier_name', c.supplier_name,
    'received_at', c.received_at,
    'quantity_received', c.quantity_received,
    'unit_at_receipt', c.material_unit_at_receipt,
    'coa_received', c.coa_received,
    'expiration_date', c.expiration_date,
    'retest_date', c.retest_date,
    'status', c.status,
    'coa_files', coalesce((
      select jsonb_agg(jsonb_build_object('file_id', f.id, 'name', coalesce(nullif(f.label, ''), f.original_filename)) order by f.added_at)
      from log_entry_files f
      where f.document_type = 'coa' and f.log_entry_id in (
        with recursive ch as (
          select id from log_entries where id = c.lot_id
          union all select le.id from log_entries le join ch on le.corrects_entry_id = ch.id
        ) select id from ch)
    ), '[]'::jsonb)
  )
  from ingredient_lot_current c where c.lot_id = p_lot_id
$$;

create or replace function public._trace_batch_json(p_batch_id uuid)
returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'batch_id', b.id,
    'batch_code', b.batch_code,
    'product_id', b.product_id,
    'product_name', p.name,
    'production_date', to_char(b.submitted_at at time zone 'America/New_York', 'YYYY-MM-DD'),
    'initial_qty', b.initial_qty,
    'remaining_qty', b.remaining_qty,
    'expiration_date', b.expiration_date,
    'status', b.status,
    'lot_usage_recorded', exists (select 1 from batch_ingredient_lots x where x.batch_id = b.id)
  )
  from finished_goods_batches b left join products p on p.id = b.product_id
  where b.id = p_batch_id
$$;

-- Current (not superseded) lot rows.
create or replace view public.batch_ingredient_lots_current with (security_invoker = true) as
  select bil.* from public.batch_ingredient_lots bil
  where not exists (select 1 from public.batch_ingredient_lots n where n.corrects_id = bil.id);
grant select on public.batch_ingredient_lots_current to authenticated, service_role;

create or replace function public.trace_forward(p_lot_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_lot jsonb;
  v_batch_ids uuid[];
  v_batches jsonb;
  v_orders jsonb;
begin
  if not (is_active_employee() and has_feature('compliance.logs')) then
    raise exception 'You do not have access to Lot Traceability.' using errcode = '42501';
  end if;
  v_lot := _trace_lot_json(p_lot_id);
  if v_lot is null then
    raise exception 'Ingredient lot not found.' using errcode = '22023';
  end if;
  select coalesce(array_agg(distinct bil.batch_id), '{}') into v_batch_ids
  from batch_ingredient_lots_current bil where bil.ingredient_lot_id = p_lot_id;
  select coalesce(jsonb_agg(_trace_batch_json(b.id) || jsonb_build_object(
           'quantity_used', (select sum(x.quantity_used) from batch_ingredient_lots_current x where x.batch_id = b.id and x.ingredient_lot_id = p_lot_id))
         order by b.batch_code), '[]'::jsonb)
    into v_batches
  from finished_goods_batches b where b.id = any(v_batch_ids);
  v_orders := _trace_orders(v_batch_ids);
  return jsonb_build_object(
    'kind', 'lot',
    'lot', v_lot,
    'batches', v_batches,
    'lots', jsonb_build_array(v_lot),
    'orders', v_orders,
    'retail', _trace_invoices(v_orders)
  );
end;
$$;

create or replace function public.trace_backward(p_batch_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_batch jsonb;
  v_lots jsonb;
  v_orders jsonb;
begin
  if not (is_active_employee() and has_feature('compliance.logs')) then
    raise exception 'You do not have access to Lot Traceability.' using errcode = '42501';
  end if;
  v_batch := _trace_batch_json(p_batch_id);
  if v_batch is null then
    raise exception 'Batch not found.' using errcode = '22023';
  end if;
  select coalesce(jsonb_agg(
           jsonb_build_object(
             'raw_material_id', bil.raw_material_id,
             'material_name', i.name,
             'material_unit', i.unit,
             'quantity_used', bil.quantity_used,
             'recorded', bil.ingredient_lot_id is not null
           ) || coalesce(case when bil.ingredient_lot_id is not null then _trace_lot_json(bil.ingredient_lot_id) end, '{}'::jsonb)
         order by i.name, bil.recorded_at), '[]'::jsonb)
    into v_lots
  from batch_ingredient_lots_current bil
  left join inventory_items i on i.id = bil.raw_material_id
  where bil.batch_id = p_batch_id;
  v_orders := _trace_orders(array[p_batch_id]);
  return jsonb_build_object(
    'kind', 'batch',
    'batch', v_batch,
    'batches', jsonb_build_array(v_batch),
    'lots', v_lots,
    'orders', v_orders,
    'retail', _trace_invoices(v_orders)
  );
end;
$$;

-- Autocomplete: ingredient lot numbers (internal or supplier) and batch codes.
create or replace function public.trace_search(p_query text)
returns table (kind text, id uuid, label text, detail text)
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_q text := btrim(coalesce(p_query, ''));
  v_like text;
begin
  if not (is_active_employee() and has_feature('compliance.logs')) then
    raise exception 'You do not have access to Lot Traceability.' using errcode = '42501';
  end if;
  if char_length(v_q) < 2 then
    return;
  end if;
  v_like := '%' || replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  return query
    (select 'lot'::text, c.lot_id, c.internal_lot_id,
            concat_ws(' · ', c.material_name, case when c.supplier_lot_number is null then 'No lot number' else 'Supplier lot ' || c.supplier_lot_number end, c.supplier_name)
     from ingredient_lot_current c
     where c.internal_lot_id ilike v_like or c.supplier_lot_number ilike v_like
     order by c.received_at desc limit 15)
    union all
    (select 'batch'::text, b.id, b.batch_code, coalesce(p.name, 'Product')
     from finished_goods_batches b left join products p on p.id = b.product_id
     where b.batch_code ilike v_like
     order by b.submitted_at desc limit 15);
end;
$$;

do $$
declare f text;
begin
  foreach f in array array[
    'trace_forward(uuid)', 'trace_backward(uuid)', 'trace_search(text)'
  ] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
  foreach f in array array[
    '_trace_orders(uuid[])', '_trace_invoices(jsonb)', '_trace_lot_json(uuid)', '_trace_batch_json(uuid)'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;
grant execute on function public.trace_norm_order(text) to authenticated, service_role;

-- 4) submit_receiving_entry: exactly as in po_receiving_link.sql, plus the
-- optional payload key retest_date stored on the new receiving row.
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
    coa_received, notes, created_new_raw_material, supplier_id, entry_mode, coa_policy_at_receipt,
    retest_date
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
    v_policy,
    -- New (lot_expiry_traceability.sql): optional retest date, written only here at insert.
    case when payload->>'retest_date' is null or payload->>'retest_date' = '' then null else (payload->>'retest_date')::date end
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

notify pgrst, 'reload schema';

commit;
