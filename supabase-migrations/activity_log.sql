-- Activity log: a permanent record of who changed what, and when, for
-- high-value changes only (prices and costs, formulas and BOMs, purchase
-- orders, invoices, production and inventory, permissions, business
-- settings and the Google connection). Admins read it on the Activity Log
-- page and in the History drawer on key records.
--
-- Run in the Supabase SQL editor AFTER every other migration, BEFORE pushing
-- the code that uses it. Safe to run again. Logging never blocks a save:
-- every trigger catches its own errors and raises a warning instead.
--
-- Who made the change:
--   * Browser writes (signed-in user): auth.uid(), matched to the employee.
--   * Server routes using the service role: the route sends the verified
--     employee's account id in the "x-erp-actor" request header on a
--     per-request client. The header is read ONLY when the database role is
--     service_role, and only if it names an active employee; anyone else's
--     header is ignored (browser sessions always use auth.uid()).
--   * Otherwise the entry says 'System'.
--
-- Never logged: customer names, emails, phones or addresses, Shopify data,
-- email bodies or recipients, tokens and secrets, reads, logins, syncs,
-- imports, cron housekeeping, Ops Metrics events and the log itself. Each
-- covered table has an allowed-column list; an update that changes none of
-- them (or only updated_at) writes nothing. Masked columns are recorded as
-- {"changed": true} without their values.

do $$
begin
  if to_regprocedure('public.is_admin()') is null then
    raise exception 'Run the employee access migrations first (is_admin() is missing).';
  end if;
end $$;

-- 1) The log (append-only) ------------------------------------------------------------------
create table if not exists activity_log (
  id uuid primary key default gen_random_uuid(),
  occurred_at timestamptz not null default now(),
  actor_id uuid,
  actor_name text not null default 'System',
  area text not null,
  action text not null,
  table_name text not null,
  record_id text,
  record_label text,
  changes jsonb,
  source text not null default 'database',
  constraint activity_log_action_ok check (action in ('created', 'updated', 'deleted', 'status_changed', 'permission_changed', 'connected', 'disconnected')),
  constraint activity_log_area_ok check (area in ('Pricing', 'Formulas', 'Purchase orders', 'Invoices', 'Production', 'Inventory', 'Permissions', 'Business settings', 'Integrations')),
  constraint activity_log_source_ok check (source in ('app', 'server', 'database')),
  constraint activity_log_label_len check (record_label is null or char_length(record_label) <= 200),
  constraint activity_log_name_len check (char_length(actor_name) between 1 and 200)
);
create index if not exists activity_log_occurred on activity_log (occurred_at desc);
create index if not exists activity_log_record on activity_log (table_name, record_id);
create index if not exists activity_log_actor on activity_log (actor_id);

create or replace function activity_log_append_only() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  raise exception 'The activity log is append-only.' using errcode = '42501';
end $$;
drop trigger if exists activity_log_no_change on activity_log;
create trigger activity_log_no_change before update or delete on activity_log
  for each row execute function activity_log_append_only();
drop trigger if exists activity_log_no_truncate on activity_log;
create trigger activity_log_no_truncate before truncate on activity_log
  for each statement execute function activity_log_append_only();

alter table activity_log enable row level security;
drop policy if exists activity_log_admin_select on activity_log;
create policy activity_log_admin_select on activity_log for select using (is_admin());
-- No insert, update or delete policy or grant: rows come only from log_activity().
revoke all on table activity_log from public, anon, authenticated, service_role;
grant select on table activity_log to authenticated, service_role;

-- 2) Who is acting --------------------------------------------------------------------------
create or replace function activity_actor(out actor_id uuid, out actor_name text, out source text)
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_role text;
  v_uid uuid;
  v_hdr text;
begin
  begin
    v_role := auth.role();
  exception when others then
    v_role := null;
  end;
  begin
    v_uid := auth.uid();
  exception when others then
    v_uid := null;
  end;
  actor_id := null;
  actor_name := 'System';
  if v_uid is not null and coalesce(v_role, '') <> 'service_role' then
    -- A signed-in browser session: always auth.uid(); any header is ignored.
    source := 'app';
    select e.id, coalesce(nullif(btrim(concat_ws(' ', e.first_name, e.last_name)), ''), 'A team member')
      into actor_id, actor_name
      from employee_accounts e where e.user_id = v_uid;
    if actor_id is null then actor_name := 'System'; end if;
    return;
  end if;
  if v_role = 'service_role' then
    source := 'server';
    begin
      v_hdr := nullif(current_setting('request.headers', true), '')::json ->> 'x-erp-actor';
    exception when others then
      v_hdr := null;
    end;
    if v_hdr ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      select e.id, coalesce(nullif(btrim(concat_ws(' ', e.first_name, e.last_name)), ''), 'A team member')
        into actor_id, actor_name
        from employee_accounts e where e.id = v_hdr::uuid and e.status = 'active';
      if actor_id is null then actor_name := 'System'; end if;
    end if;
    return;
  end if;
  source := 'database';
end $$;
revoke all on function activity_actor() from public, anon, authenticated;

-- 3) Writing one entry ----------------------------------------------------------------------
create or replace function log_activity(
  p_area text, p_action text, p_table text, p_record_id text, p_label text, p_changes jsonb,
  p_actor_id uuid default null, p_actor_name text default null, p_source text default null, p_occurred_at timestamptz default null
) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_id uuid := p_actor_id;
  v_name text := p_actor_name;
  v_source text := p_source;
begin
  if v_name is null then
    select x.actor_id, x.actor_name, x.source into v_id, v_name, v_source from activity_actor() x;
  end if;
  insert into activity_log (occurred_at, actor_id, actor_name, area, action, table_name, record_id, record_label, changes, source)
  values (
    coalesce(p_occurred_at, now()), v_id, left(coalesce(v_name, 'System'), 200),
    p_area, p_action, p_table, p_record_id, left(nullif(btrim(p_label), ''), 200),
    nullif(p_changes, '{}'::jsonb), coalesce(v_source, 'database')
  );
end $$;
revoke all on function log_activity(text, text, text, text, text, jsonb, uuid, text, text, timestamptz) from public, anon, authenticated;
grant execute on function log_activity(text, text, text, text, text, jsonb, uuid, text, text, timestamptz) to service_role;

-- The changed allowed columns: {"column": {"old": …, "new": …}}, or {"changed": true} when masked.
create or replace function activity_diff(p_old jsonb, p_new jsonb, p_allowed text[], p_masked text[])
returns jsonb language plpgsql immutable set search_path = public, pg_temp as $$
declare
  c text;
  o jsonb;
  n jsonb;
  out jsonb := '{}'::jsonb;
begin
  foreach c in array coalesce(p_allowed, '{}') loop
    c := btrim(c);
    continue when c = '' or c = 'updated_at';
    o := nullif(coalesce(p_old, '{}'::jsonb) -> c, 'null'::jsonb);
    n := nullif(coalesce(p_new, '{}'::jsonb) -> c, 'null'::jsonb);
    continue when o is not distinct from n;
    if c = any (coalesce(p_masked, '{}')) then
      out := out || jsonb_build_object(c, jsonb_build_object('changed', true));
    else
      out := out || jsonb_build_object(c, jsonb_build_object('old', o, 'new', n));
    end if;
  end loop;
  return out;
end $$;

-- 4) The generic trigger ------------------------------------------------------------------
-- Arguments: area, allowed columns (comma list), label expression (SQL on $1,
-- the row as jsonb), options (json): masked (comma list), status (column),
-- softDelete (column), idExpr (SQL on $1; default the id column), skip (SQL
-- on $1: true writes nothing), noInsert, onlyDelete, skipSystem (true: writes
-- with no known person, such as syncs and webhooks, are not logged).
create or replace function activity_track() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_area text := TG_ARGV[0];
  v_allowed text[] := string_to_array(coalesce(TG_ARGV[1], ''), ',');
  v_label_expr text := TG_ARGV[2];
  v_opts jsonb;
  o jsonb;
  n jsonb;
  r jsonb;
  ch jsonb;
  act text;
  lbl text;
  rid text;
  v_skip boolean;
  a record;
begin
  begin
    v_opts := coalesce(nullif(TG_ARGV[3], ''), '{}')::jsonb;
    if TG_OP <> 'INSERT' then o := to_jsonb(OLD); end if;
    if TG_OP <> 'DELETE' then n := to_jsonb(NEW); end if;
    r := coalesce(n, o);
    if (v_opts ->> 'onlyDelete') = 'true' and TG_OP <> 'DELETE' then return null; end if;
    if (v_opts ->> 'noInsert') = 'true' and TG_OP = 'INSERT' then return null; end if;
    if v_opts ? 'skip' then
      execute format('select coalesce((%s), false)', v_opts ->> 'skip') into v_skip using r;
      if v_skip then return null; end if;
    end if;
    if TG_OP = 'DELETE' then
      act := 'deleted';
      ch := null;
    elsif TG_OP = 'INSERT' then
      act := 'created';
      ch := activity_diff('{}'::jsonb, n, v_allowed, string_to_array(coalesce(v_opts ->> 'masked', ''), ','));
    else
      ch := activity_diff(o, n, v_allowed, string_to_array(coalesce(v_opts ->> 'masked', ''), ','));
      if ch = '{}'::jsonb then return null; end if;
      if v_opts ? 'softDelete' and (o ->> (v_opts ->> 'softDelete')) is null and (n ->> (v_opts ->> 'softDelete')) is not null then
        act := 'deleted';
      elsif v_opts ? 'status' and ch ? (v_opts ->> 'status') then
        act := 'status_changed';
      else
        act := 'updated';
      end if;
    end if;
    select * into a from activity_actor();
    if (v_opts ->> 'skipSystem') = 'true' and a.actor_id is null then return null; end if;
    execute format('select (%s)::text', coalesce(v_label_expr, 'null')) into lbl using r;
    if v_opts ? 'idExpr' then
      execute format('select (%s)::text', v_opts ->> 'idExpr') into rid using r;
    else
      rid := r ->> 'id';
    end if;
    perform log_activity(v_area, act, TG_TABLE_NAME, rid, lbl, ch, a.actor_id, a.actor_name, a.source);
  exception when others then
    raise warning 'activity log skipped for % (%): %', TG_TABLE_NAME, TG_OP, sqlerrm;
  end;
  return null;
end $$;
revoke all on function activity_track() from public, anon, authenticated;

-- 5) Permissions: readable entries ---------------------------------------------------------
-- role_features: "granted documents.send_emails to Manager" (skipped when the
-- role itself is being deleted; that delete is logged on roles).
create or replace function activity_role_feature() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  r record;
  v_role text;
begin
  begin
    r := case when TG_OP = 'DELETE' then OLD else NEW end;
    select name into v_role from roles where id = r.role_id;
    if v_role is null then return null; end if;
    perform log_activity('Permissions', 'permission_changed', 'role_features', r.role_id::text, v_role,
      jsonb_build_object('feature_key', jsonb_build_object('old', case when TG_OP = 'DELETE' then to_jsonb(r.feature_key) end, 'new', case when TG_OP = 'INSERT' then to_jsonb(r.feature_key) end)));
  exception when others then
    raise warning 'activity log skipped for role_features: %', sqlerrm;
  end;
  return null;
end $$;
revoke all on function activity_role_feature() from public, anon, authenticated;

-- employee_roles: "gave Manager to Sam Example" / "removed …" (skipped when the
-- person or the role is being deleted).
create or replace function activity_employee_role() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  r record;
  v_role text;
  v_person text;
begin
  begin
    r := case when TG_OP = 'DELETE' then OLD else NEW end;
    select name into v_role from roles where id = r.role_id;
    select coalesce(nullif(btrim(concat_ws(' ', first_name, last_name)), ''), 'An employee') into v_person from employee_accounts where id = r.employee_id;
    if v_role is null or v_person is null then return null; end if;
    perform log_activity('Permissions', 'permission_changed', 'employee_roles', r.employee_id::text, v_person,
      jsonb_build_object('role', jsonb_build_object('old', case when TG_OP = 'DELETE' then to_jsonb(v_role) end, 'new', case when TG_OP = 'INSERT' then to_jsonb(v_role) end)));
  exception when others then
    raise warning 'activity log skipped for employee_roles: %', sqlerrm;
  end;
  return null;
end $$;
revoke all on function activity_employee_role() from public, anon, authenticated;

-- 6) Google connection: connected, reconnected, disconnected (never tokens or scopes) ---
create or replace function activity_google_connection() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  o jsonb := case when TG_OP = 'INSERT' then '{}'::jsonb else to_jsonb(OLD) end;
  n jsonb := to_jsonb(NEW);
  ch jsonb;
  act text;
begin
  begin
    ch := activity_diff(o, n, array['status', 'archive_purchase_orders', 'archive_invoices', 'archive_line_sheets'], '{}');
    if (n ->> 'status') = 'connected' and ((o ->> 'status') is distinct from 'connected' or (o ->> 'connected_at') is distinct from (n ->> 'connected_at')) then
      act := 'connected';
      ch := ch || jsonb_build_object('connected_at', jsonb_build_object('changed', true));
    elsif (n ->> 'status') is distinct from (o ->> 'status') and (n ->> 'status') = 'disconnected' then
      act := 'disconnected';
    elsif ch = '{}'::jsonb then
      return null;
    elsif ch ? 'status' then
      act := 'status_changed';
    else
      act := 'updated';
    end if;
    perform log_activity('Integrations', act, 'google_connection', n ->> 'id', 'Google Workspace', ch);
  exception when others then
    raise warning 'activity log skipped for google_connection: %', sqlerrm;
  end;
  return null;
end $$;
revoke all on function activity_google_connection() from public, anon, authenticated;

-- 7) Formula ingredients: one row per save ---------------------------------------------
-- The formulation page saves a draft's lines by deleting them all and
-- inserting them again (two requests). The delete parks the old lines here;
-- the insert that follows compares and writes one "Ingredients edited"
-- entry with only the differences (nothing when identical). Lines deleted
-- with nothing re-inserted become "Ingredients cleared" when the parked set
-- is older than the grace period, the next time any formula line is saved or
-- the log is read (no scheduled job). Parks for a deleted formulation are
-- dropped (the formulation's own delete is logged).
create table if not exists activity_line_parks (
  formulation_id uuid primary key,
  lines jsonb not null,
  actor_id uuid,
  actor_name text not null,
  source text not null,
  parked_at timestamptz not null default now()
);
alter table activity_line_parks enable row level security;
revoke all on table activity_line_parks from public, anon, authenticated, service_role;

-- The lines as {key: {name, qty, unit}} (key = line type + raw material).
create or replace function activity_lines_json(p_rows jsonb) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  return (select coalesce(jsonb_object_agg(k, v), '{}'::jsonb) from (
    select (x ->> 'line_type') || ':' || coalesce(x ->> 'raw_material_id', '') as k,
      jsonb_build_object(
        'name', coalesce((select i.name from inventory_items i where i.id::text = x ->> 'raw_material_id'), 'Ingredient'),
        'qty', x -> 'qty_per_unit',
        'unit', (select i.unit from inventory_items i where i.id::text = x ->> 'raw_material_id')
      ) as v
    from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) x
  ) s);
end $$;
revoke all on function activity_lines_json(jsonb) from public, anon, authenticated;

-- Differences between two line sets: {"Ingredient": {"old": "2 g", "new": "3 g"}} (added: old null; removed: new null).
create or replace function activity_lines_diff(p_old jsonb, p_new jsonb) returns jsonb
language plpgsql immutable set search_path = public, pg_temp as $$
declare
  k text;
  o jsonb;
  n jsonb;
  ov text;
  nv text;
  out jsonb := '{}'::jsonb;
begin
  for k in select distinct key from (select jsonb_object_keys(coalesce(p_old, '{}'::jsonb)) as key union select jsonb_object_keys(coalesce(p_new, '{}'::jsonb))) s loop
    o := p_old -> k;
    n := p_new -> k;
    ov := case when o is null then null else btrim(concat_ws(' ', o ->> 'qty', o ->> 'unit')) end;
    nv := case when n is null then null else btrim(concat_ws(' ', n ->> 'qty', n ->> 'unit')) end;
    continue when o is not null and n is not null and (o -> 'qty') = (n -> 'qty') and (o ->> 'unit') is not distinct from (n ->> 'unit');
    out := out || jsonb_build_object(coalesce(n ->> 'name', o ->> 'name'), jsonb_build_object('old', to_jsonb(ov), 'new', to_jsonb(nv)));
  end loop;
  return out;
end $$;

-- The formulation's History key (its formulation product) and label ("Name v3").
create or replace function activity_formulation_ref(p_formulation uuid, out record_id text, out label text)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  select f.formulation_product_id::text, coalesce(fp.name, 'Formulation') || ' v' || f.version_number
    into record_id, label
    from formulations f left join formulation_products fp on fp.id = f.formulation_product_id
    where f.id = p_formulation;
end $$;
revoke all on function activity_formulation_ref(uuid) from public, anon, authenticated;

create or replace function settle_activity_parks(p_grace interval default interval '2 minutes') returns integer
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  p record;
  ref record;
  done integer := 0;
begin
  for p in delete from activity_line_parks where parked_at <= now() - p_grace returning * loop
    begin
      select * into ref from activity_formulation_ref(p.formulation_id);
      continue when ref.record_id is null; -- the formulation itself was deleted
      continue when p.lines = '{}'::jsonb;
      perform log_activity('Formulas', 'deleted', 'formulation_lines', ref.record_id, ref.label, activity_lines_diff(p.lines, '{}'::jsonb),
        p.actor_id, p.actor_name, p.source, p.parked_at);
      done := done + 1;
    exception when others then
      raise warning 'activity log skipped for cleared ingredients: %', sqlerrm;
    end;
  end loop;
  return done;
exception when others then
  raise warning 'activity log: could not settle parked ingredient lines: %', sqlerrm;
  return done;
end $$;
revoke all on function settle_activity_parks(interval) from public, anon, authenticated;
grant execute on function settle_activity_parks(interval) to service_role;

create or replace function activity_formulation_lines_deleted() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  g record;
  a record;
begin
  begin
    perform settle_activity_parks();
    select * into a from activity_actor();
    for g in select formulation_id, jsonb_agg(to_jsonb(o)) as rows from old_rows o group by formulation_id loop
      insert into activity_line_parks (formulation_id, lines, actor_id, actor_name, source)
      values (g.formulation_id, activity_lines_json(g.rows), a.actor_id, a.actor_name, a.source)
      on conflict (formulation_id) do nothing; -- keep the state from before the first delete
    end loop;
  exception when others then
    raise warning 'activity log skipped for formulation_lines (delete): %', sqlerrm;
  end;
  return null;
end $$;
revoke all on function activity_formulation_lines_deleted() from public, anon, authenticated;

create or replace function activity_formulation_lines_inserted() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  g record;
  a record;
  ref record;
  v_old jsonb;
  ch jsonb;
begin
  begin
    select * into a from activity_actor();
    for g in select formulation_id, jsonb_agg(to_jsonb(nr)) as rows from new_rows nr group by formulation_id loop
      v_old := null;
      delete from activity_line_parks where formulation_id = g.formulation_id returning lines into v_old;
      ch := activity_lines_diff(coalesce(v_old, '{}'::jsonb), activity_lines_json(g.rows));
      continue when ch = '{}'::jsonb;
      select * into ref from activity_formulation_ref(g.formulation_id);
      perform log_activity('Formulas', 'updated', 'formulation_lines', ref.record_id, ref.label, ch, a.actor_id, a.actor_name, a.source);
    end loop;
    perform settle_activity_parks();
  exception when others then
    raise warning 'activity log skipped for formulation_lines (insert): %', sqlerrm;
  end;
  return null;
end $$;
revoke all on function activity_formulation_lines_inserted() from public, anon, authenticated;

-- 8) The covered tables (only those that exist) ---------------------------------------------
-- Each entry: table, area, allowed columns, label expression, options.
do $$
declare
  t record;
begin
  for t in select * from (values
    -- Pricing and costs
    ('products', 'Pricing', 'sale_price_per_unit,deleted_at', $q$coalesce($1->>'name', 'Product')$q$, '{"softDelete":"deleted_at"}'),
    ('product_variants', 'Pricing', 'sale_price,unit_cost,is_active',
      $q$btrim(concat_ws(' ', (select p.name from products p where p.id::text = $1->>'product_id'), $1->>'name'))$q$, '{"idExpr":"coalesce($1->>''product_id'', $1->>''id'')"}'),
    ('inventory_items', 'Pricing', 'cost_per_unit,par_level', $q$coalesce($1->>'name', 'Raw material')$q$, '{}'),
    ('raw_material_suppliers', 'Pricing', 'supplier_id,is_preferred,archived_at',
      $q$concat_ws(' from ', (select i.name from inventory_items i where i.id::text = $1->>'raw_material_id'), (select s.name from suppliers s where s.id::text = $1->>'supplier_id'))$q$, '{"idExpr":"$1->>''raw_material_id''"}'),
    ('retailer_prices', 'Pricing', 'wholesale_price,msrp',
      $q$concat_ws(' for ', (select p.name from products p where p.id::text = $1->>'product_id'), (select r.name from retailers r where r.id::text = $1->>'retailer_id'))$q$, '{"idExpr":"$1->>''product_id''"}'),
    ('formulation_products', 'Pricing', 'draft_sale_price_per_unit,status,deleted_at', $q$coalesce($1->>'name', 'Formulation')$q$, '{"status":"status","softDelete":"deleted_at"}'),
    -- Formulas and BOMs
    ('formulations', 'Formulas', 'status,version_number',
      $q$coalesce((select fp.name from formulation_products fp where fp.id::text = $1->>'formulation_product_id'), 'Formulation') || ' v' || coalesce($1->>'version_number', '?')$q$,
      '{"status":"status","idExpr":"$1->>''formulation_product_id''"}'),
    ('bom_lines', 'Formulas', 'inventory_item,qty_per_unit,unit_label,line_type,sale_price',
      $q$concat_ws(': ', (select p.name from products p where p.id::text = $1->>'product'), coalesce((select i.name from inventory_items i where i.id::text = $1->>'inventory_item'), $1->>'material_name_snapshot'))$q$,
      '{"idExpr":"$1->>''product''"}'),
    -- Purchase orders and invoices
    ('purchase_orders', 'Purchase orders', 'status,total,vendor_name,deleted_at', $q$'PO ' || coalesce($1->>'po_number', '')$q$, '{"status":"status","softDelete":"deleted_at"}'),
    ('invoices', 'Invoices', 'total,due_date,deleted_at', $q$'Invoice ' || coalesce($1->>'invoice_number', '')$q$, '{"softDelete":"deleted_at"}'),
    -- Production and inventory
    ('finished_goods_batches', 'Production', 'batch_code,initial_qty,status,expiration_date',
      $q$'Batch ' || coalesce($1->>'batch_code', '') || coalesce(' (' || (select p.name from products p where p.id::text = $1->>'product_id') || ')', '')$q$, '{"status":"status"}'),
    ('botaniqals_production_batches', 'Production', 'batch_id,quantity_produced,completed_at',
      $q$'Batch ' || coalesce($1->>'batch_id', $1->>'batch_number', '') || coalesce(' (' || (select p.name from products p where p.id::text = $1->>'product_id') || ')', '')$q$, '{"skipSystem":"true"}'),
    ('inventory_adjustments', 'Inventory', 'adjustment_type,quantity_delta',
      $q$'Adjustment: ' || coalesce((select i.name from inventory_items i where i.id::text = $1->>'inventory_item'), 'raw material')$q$,
      '{"skip":"coalesce($1->>''adjustment_type'', '''') = ''usage''"}'),
    ('receiving_details', 'Inventory', 'supplier_id,supplier_lot_number,internal_lot_id,quantity_received_grams,quantity_added_in_material_unit,expiration_date,retest_date',
      $q$'Receiving: ' || coalesce((select i.name from inventory_items i where i.id::text = $1->>'raw_material_id'), 'raw material') || coalesce(' lot ' || ($1->>'supplier_lot_number'), '')$q$,
      '{"noInsert":"true","idExpr":"$1->>''log_entry_id''"}'),
    ('log_entries', 'Inventory', '', $q$'Log entry #' || coalesce($1->>'entry_number', '')$q$, '{"onlyDelete":"true"}'),
    -- Permissions and people
    ('roles', 'Permissions', 'name,is_admin', $q$coalesce($1->>'name', 'Role')$q$, '{}'),
    ('employee_accounts', 'Permissions', 'status', $q$coalesce(nullif(btrim(concat_ws(' ', $1->>'first_name', $1->>'last_name')), ''), 'An employee')$q$, '{"status":"status"}'),
    -- Business settings
    ('business_profiles', 'Business settings',
      'company_profile_id,brand_name,legal_name,website,address_line1,address_line2,city,state,zip,country,phone,email,invoice_email,purchase_order_email,line_sheet_email,contact_name,contact_email,contact_phone,payable_to,remit_to,payment_instructions,invoice_footer,po_footer,completed_at',
      $q$'Business profile: ' || coalesce(nullif($1->>'brand_name', ''), $1->>'business_key')$q$, '{"masked":"contact_name,contact_email,contact_phone","idExpr":"$1->>''business_key''"}'),
    ('document_email_templates', 'Business settings', 'subject,body,bcc_addresses',
      $q$'Email template: ' || ($1->>'business_key') || ' ' || replace($1->>'doc_type', '_', ' ')$q$, '{"masked":"subject,body,bcc_addresses","idExpr":"($1->>''business_key'') || '':'' || ($1->>''doc_type'')"}'),
    ('notification_config', 'Business settings', 'recipient_emails', $q$'Notification settings'$q$, '{"masked":"recipient_emails"}'),
    ('team_alert_settings', 'Business settings', 'enabled,recipient_email,send_flagged,send_reorder,send_expiry,send_aging', $q$'Team alert emails'$q$, '{"masked":"recipient_email"}')
  ) as v(tbl, area, cols, label, opts) loop
    if to_regclass('public.' || t.tbl) is null then
      raise notice 'activity log: % not found, skipped', t.tbl;
      continue;
    end if;
    execute format('drop trigger if exists activity_log_track on %I', t.tbl);
    execute format('create trigger activity_log_track after insert or update or delete on %I for each row execute function activity_track(%L, %L, %L, %L)',
      t.tbl, t.area, t.cols, t.label, t.opts);
  end loop;

  if to_regclass('public.role_features') is not null then
    drop trigger if exists activity_log_track on role_features;
    create trigger activity_log_track after insert or delete on role_features for each row execute function activity_role_feature();
  end if;
  if to_regclass('public.employee_roles') is not null then
    drop trigger if exists activity_log_track on employee_roles;
    create trigger activity_log_track after insert or delete on employee_roles for each row execute function activity_employee_role();
  end if;
  if to_regclass('public.google_connection') is not null then
    drop trigger if exists activity_log_track on google_connection;
    create trigger activity_log_track after insert or update on google_connection for each row execute function activity_google_connection();
  end if;
  if to_regclass('public.formulation_lines') is not null then
    drop trigger if exists activity_log_lines_deleted on formulation_lines;
    create trigger activity_log_lines_deleted after delete on formulation_lines referencing old table as old_rows
      for each statement execute function activity_formulation_lines_deleted();
    drop trigger if exists activity_log_lines_inserted on formulation_lines;
    create trigger activity_log_lines_inserted after insert on formulation_lines referencing new table as new_rows
      for each statement execute function activity_formulation_lines_inserted();
  end if;
end $$;

-- 9) Reading (admins; the server calls these with the service role) --------------------------
-- One page of the log with the filters, the total for them, the people who
-- appear in the log, and the footer (all rows and the oldest entry).
create or replace function activity_log_page(
  p_from timestamptz default null, p_to timestamptz default null, p_actors text[] default null,
  p_area text default null, p_action text default null, p_q text default null,
  p_limit integer default 50, p_offset integer default 0, p_entry uuid default null
) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_rows jsonb;
  v_total bigint;
  v_q text := nullif(btrim(coalesce(p_q, '')), '');
begin
  if not (auth.role() = 'service_role' or is_admin()) then
    raise exception 'Admins only.' using errcode = '42501';
  end if;
  with f as (
    select * from activity_log l
    where (p_entry is null or l.id = p_entry)
      and (p_from is null or l.occurred_at >= p_from)
      and (p_to is null or l.occurred_at < p_to)
      and (p_actors is null or cardinality(p_actors) = 0
           or coalesce(l.actor_id::text, 'system') = any (p_actors))
      and (p_area is null or l.area = p_area)
      and (p_action is null or l.action = p_action)
      and (v_q is null or l.record_label ilike '%' || replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_') || '%')
  )
  select (select count(*) from f),
    coalesce((select jsonb_agg(to_jsonb(x) order by x.occurred_at desc, x.id desc) from (
      select * from f order by occurred_at desc, id desc limit greatest(1, least(coalesce(p_limit, 50), 200)) offset greatest(0, coalesce(p_offset, 0))
    ) x), '[]'::jsonb)
  into v_total, v_rows;
  return jsonb_build_object(
    'rows', v_rows,
    'total', v_total,
    'people', coalesce((select jsonb_agg(jsonb_build_object('id', coalesce(p.actor_id::text, 'system'), 'name', p.actor_name) order by p.actor_name)
      from (select distinct on (coalesce(actor_id::text, 'system')) actor_id, actor_name from activity_log order by coalesce(actor_id::text, 'system'), occurred_at desc) p), '[]'::jsonb),
    'all_rows', (select count(*) from activity_log),
    'oldest', (select min(occurred_at) from activity_log)
  );
end $$;
revoke all on function activity_log_page(timestamptz, timestamptz, text[], text, text, text, integer, integer, uuid) from public, anon;
grant execute on function activity_log_page(timestamptz, timestamptz, text[], text, text, text, integer, integer, uuid) to authenticated, service_role;

-- One record's entries (the History drawer), newest first.
create or replace function activity_log_for_record(p_tables text[], p_record_id text, p_limit integer default 200) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not (auth.role() = 'service_role' or is_admin()) then
    raise exception 'Admins only.' using errcode = '42501';
  end if;
  return coalesce((select jsonb_agg(to_jsonb(x) order by x.occurred_at desc, x.id desc) from (
    select * from activity_log where table_name = any (p_tables) and record_id = p_record_id
    order by occurred_at desc, id desc limit greatest(1, least(coalesce(p_limit, 200), 500))
  ) x), '[]'::jsonb);
end $$;
revoke all on function activity_log_for_record(text[], text, integer) from public, anon;
grant execute on function activity_log_for_record(text[], text, integer) to authenticated, service_role;
