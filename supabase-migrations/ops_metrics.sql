-- Ops Metrics: append-only operations events, admin notes and admin-only read
-- functions. Run in the Supabase SQL editor AFTER every other file in this
-- folder (it reads order_status, fulfillment_log, fulfillment_orders_cache,
-- production_cycles, production_targets, botaniqals_production_batches,
-- log_entries, inventory_adjustments and employee_accounts). Safe to run
-- again: every statement is idempotent and the backfill skips rows it has
-- already written.
--
-- Who records what (one source per action):
--   * Server routes (service role) record their own actions with the signed-in
--     employee from the verified session: order_picked, order_staged,
--     label_generated, label_printed, label_voided, order_shipped,
--     address_edited, automatic out-of-stock flags (actor null, meta system),
--     unflagging an automatic flag, and BotanIQals production_produced /
--     production_status_changed / batch_created.
--   * Database triggers record only what the browser writes directly as the
--     signed-in user (auth.uid() is set): manual flag and unflag and address
--     verified (order_status), productions created, status changes and
--     MiniLeaf completion (production_cycles), and cycle counts
--     (inventory_adjustments). Receiving entries are recorded by a trigger
--     from the row's own created_by_account (nothing else records them).
--   * order_opened comes from the order page through record_ops_event().
-- Triggers never block the original statement: errors are swallowed with a
-- warning. Meta holds only allow-listed, non-personal fields.

-- 1) Events ------------------------------------------------------------------
create table if not exists public.ops_events (
  id uuid primary key default gen_random_uuid(),
  event_type text not null,
  subject_type text not null,
  subject_id text not null,
  actor_id uuid,                       -- employee_accounts.id (admins included); null = system
  occurred_at timestamptz not null default now(),
  source text not null default 'live',
  meta jsonb,
  dedupe_key text not null,
  recorded_at timestamptz not null default now()
);

-- Only these keys, only scalar values, short strings without "@": no
-- customer names, emails or addresses can be stored.
create or replace function public.ops_meta_ok(p jsonb) returns boolean
language sql immutable set search_path = public, pg_temp as $$
  select p is null or (
    jsonb_typeof(p) = 'object'
    and octet_length(p::text) <= 2000
    and not exists (
      select 1 from jsonb_each(p) e
      where e.key not in (
        'reason_code', 'lines', 'units', 'suggested_package', 'chosen_package', 'tare_oz',
        'parcel_weight_oz', 'carrier', 'service', 'cheapest_rate', 'label_cost', 'shipping_charged',
        'replacement', 'product_id', 'planned_qty', 'actual_qty', 'planned_date', 'from_status',
        'to_status', 'business', 'system', 'label_id', 'correction', 'box')
        or jsonb_typeof(e.value) not in ('string', 'number', 'boolean', 'null')
        or (jsonb_typeof(e.value) = 'string' and (char_length(e.value #>> '{}') > 80 or position('@' in e.value #>> '{}') > 0))
    )
  )
$$;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'ops_events_event_type_check') then
    alter table public.ops_events add constraint ops_events_event_type_check check (event_type in (
      'order_opened', 'order_picked', 'address_verified', 'address_edited', 'label_generated',
      'label_printed', 'label_voided', 'order_flagged', 'order_unflagged', 'order_staged', 'order_shipped',
      'production_created', 'production_status_changed', 'production_produced', 'batch_created',
      'receiving_logged', 'inventory_counted'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'ops_events_subject_type_check') then
    alter table public.ops_events add constraint ops_events_subject_type_check
      check (subject_type in ('order', 'production', 'batch', 'receiving', 'count'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'ops_events_source_check') then
    alter table public.ops_events add constraint ops_events_source_check check (source in ('live', 'backfill'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'ops_events_lengths_check') then
    alter table public.ops_events add constraint ops_events_lengths_check
      check (char_length(subject_id) between 1 and 100 and char_length(dedupe_key) between 1 and 300);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'ops_events_meta_check') then
    alter table public.ops_events add constraint ops_events_meta_check check (public.ops_meta_ok(meta));
  end if;
end $$;

create unique index if not exists ops_events_dedupe_key on public.ops_events (dedupe_key);
create index if not exists ops_events_type_time on public.ops_events (event_type, occurred_at);
create index if not exists ops_events_actor_time on public.ops_events (actor_id, occurred_at);
create index if not exists ops_events_subject on public.ops_events (subject_type, subject_id);

-- Append-only: no update or delete, for anyone.
create or replace function public.ops_events_immutable() returns trigger
language plpgsql as $$
begin
  raise exception 'ops_events is append-only' using errcode = 'P0001';
end $$;
drop trigger if exists ops_events_no_change on public.ops_events;
create trigger ops_events_no_change before update or delete on public.ops_events
  for each row execute function public.ops_events_immutable();

alter table public.ops_events enable row level security;
drop policy if exists ops_events_admin_read on public.ops_events;
create policy ops_events_admin_read on public.ops_events for select to authenticated using (public.is_admin());
revoke all on public.ops_events from public, anon, authenticated;
grant select on public.ops_events to authenticated;          -- RLS: admins only
grant select, insert on public.ops_events to service_role;    -- server routes record their own actions

-- 2) Internal recorder (triggers and record_ops_event only) -----------------
create or replace function public._ops_account_for_user(p_user uuid) returns uuid
language sql stable security definer set search_path = public, pg_temp as $$
  select id from public.employee_accounts where user_id = p_user
$$;
revoke all on function public._ops_account_for_user(uuid) from public, anon, authenticated;

create or replace function public._ops_ts(p timestamptz) returns text
language sql immutable as $$ select to_char(p at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') $$;

-- Never raises: a failed insert is a warning, never an error for the caller.
create or replace function public._ops_record(
  p_type text, p_subject_type text, p_subject_id text, p_actor uuid, p_at timestamptz,
  p_meta jsonb, p_key text, p_source text default 'live'
) returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_n integer;
begin
  insert into public.ops_events (event_type, subject_type, subject_id, actor_id, occurred_at, source, meta, dedupe_key)
  values (p_type, p_subject_type, p_subject_id, p_actor, coalesce(p_at, now()), p_source,
          case when p_actor is null and p_source = 'live' then coalesce(p_meta, '{}'::jsonb) || '{"system": true}'::jsonb else p_meta end,
          p_key)
  on conflict (dedupe_key) do nothing;
  get diagnostics v_n = row_count;
  return v_n > 0;
exception when others then
  raise warning 'ops_events: % not recorded (%)', p_type, sqlstate;
  return false;
end $$;
revoke all on function public._ops_record(text, text, text, uuid, timestamptz, jsonb, text, text) from public, anon, authenticated;

-- 3) Triggers (browser writes as the signed-in user) -------------------------
-- order_status: manual flag / unflag and address verified. Server-side
-- changes (auth.uid() is null) are recorded by the routes that make them.
create or replace function public._ops_tg_order_status() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_actor uuid;
begin
  begin
    if auth.uid() is null then return null; end if;
    v_actor := public.current_account_id();
    if new.is_flagged and (tg_op = 'INSERT' or not coalesce(old.is_flagged, false)) then
      perform public._ops_record('order_flagged', 'order', new.shopify_order_id, v_actor, coalesce(new.flagged_at, now()),
        jsonb_build_object('reason_code', case when new.flag_source = 'auto_out_of_stock' then 'out_of_stock' else 'manual' end),
        'order_flagged:' || new.shopify_order_id || ':' || public._ops_ts(coalesce(new.flagged_at, now())));
    elsif tg_op = 'UPDATE' and coalesce(old.is_flagged, false) and not coalesce(new.is_flagged, false) then
      perform public._ops_record('order_unflagged', 'order', new.shopify_order_id, v_actor, now(),
        jsonb_build_object('reason_code', case when old.flag_source = 'auto_out_of_stock' then 'out_of_stock' else 'manual' end),
        'order_unflagged:' || new.shopify_order_id || ':' || public._ops_ts(coalesce(old.flagged_at, now())));
    end if;
    if new.address_verified_at is not null
       and (tg_op = 'INSERT' or old.address_verified_at is distinct from new.address_verified_at) then
      perform public._ops_record('address_verified', 'order', new.shopify_order_id, v_actor, new.address_verified_at, null,
        'address_verified:' || new.shopify_order_id || ':' || public._ops_ts(new.address_verified_at));
    end if;
  exception when others then
    raise warning 'ops_events: order_status trigger skipped (%)', sqlstate;
  end;
  return null;
end $$;
drop trigger if exists ops_order_status_events on public.order_status;
create trigger ops_order_status_events after insert or update on public.order_status
  for each row execute function public._ops_tg_order_status();

-- production_cycles: created, status changes, MiniLeaf completion. BotanIQals
-- completion runs on the server and is recorded by its route.
create or replace function public._ops_tg_production() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_actor uuid;
  v_planned numeric;
  v_meta jsonb;
begin
  begin
    if auth.uid() is null then return null; end if;
    v_actor := coalesce(public.current_account_id(), public._ops_account_for_user(new.user_id));
    if tg_op = 'INSERT' then
      perform public._ops_record('production_created', 'production', new.id::text, v_actor, coalesce(new.created_at, now()),
        jsonb_strip_nulls(jsonb_build_object('business', new.business_type, 'planned_date', new.end_date::text, 'to_status', new.status)),
        'production_created:' || new.id);
    elsif old.status is distinct from new.status then
      perform public._ops_record('production_status_changed', 'production', new.id::text, v_actor, now(),
        jsonb_strip_nulls(jsonb_build_object('from_status', old.status, 'to_status', new.status, 'business', new.business_type)),
        'production_status_changed:' || new.id || ':' || coalesce(old.status, '') || '>' || coalesce(new.status, '') || ':' || public._ops_ts(now()));
      if new.status = 'completed' then
        if to_regclass('public.production_targets') is not null then
          execute 'select sum(coalesce(quantity_to_produce, target_units, 0)) from public.production_targets where production_cycle = $1'
            into v_planned using new.id;
        end if;
        v_meta := jsonb_strip_nulls(jsonb_build_object('business', new.business_type, 'planned_date', new.end_date::text, 'planned_qty', v_planned));
        perform public._ops_record('production_produced', 'production', new.id::text, v_actor, coalesce(new.completed_at, now()), v_meta,
          'production_produced:' || new.id);
      end if;
    end if;
  exception when others then
    raise warning 'ops_events: production trigger skipped (%)', sqlstate;
  end;
  return null;
end $$;
drop trigger if exists ops_production_events on public.production_cycles;
create trigger ops_production_events after insert or update of status on public.production_cycles
  for each row execute function public._ops_tg_production();

-- inventory_adjustments: cycle counts (written from the browser).
create or replace function public._ops_tg_count() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  begin
    if new.adjustment_type = 'cycle_count' then
      perform public._ops_record('inventory_counted', 'count', new.id::text,
        coalesce(public.current_account_id(), public._ops_account_for_user(new.user_id)),
        coalesce(new.created_at, now()), null, 'inventory_counted:' || new.id);
    end if;
  exception when others then
    raise warning 'ops_events: count trigger skipped (%)', sqlstate;
  end;
  return null;
end $$;
drop trigger if exists ops_count_events on public.inventory_adjustments;
create trigger ops_count_events after insert on public.inventory_adjustments
  for each row execute function public._ops_tg_count();

-- log_entries: receiving entries, actor from the row's created_by_account.
create or replace function public._ops_tg_receiving() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  begin
    if exists (select 1 from public.log_types t where t.id = new.log_type_id and t.special_type = 'receiving') then
      perform public._ops_record('receiving_logged', 'receiving', new.id::text,
        public._ops_account_for_user(new.created_by_account), coalesce(new.created_at, now()),
        case when new.corrects_entry_id is not null then '{"correction": true}'::jsonb end,
        'receiving_logged:' || new.id);
    end if;
  exception when others then
    raise warning 'ops_events: receiving trigger skipped (%)', sqlstate;
  end;
  return null;
end $$;
drop trigger if exists ops_receiving_events on public.log_entries;
create trigger ops_receiving_events after insert on public.log_entries
  for each row execute function public._ops_tg_receiving();

-- 4) Browser action: order opened ------------------------------------------
-- Signed-in employees with the order page's feature only; one event per
-- person and order within 30 minutes. Returns true when recorded.
create or replace function public.record_ops_event(p_event_type text, p_subject_type text, p_subject_id text, p_meta jsonb default null)
returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_actor uuid;
begin
  if auth.uid() is null then
    raise exception 'Not signed in.' using errcode = '42501';
  end if;
  if not public.has_feature('fulfillment.orders') then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  -- label_printed is recorded by the server's Print route (one source per event).
  if p_event_type is distinct from 'order_opened' or p_subject_type is distinct from 'order' then
    raise exception 'Only order_opened can be recorded here.' using errcode = '22023';
  end if;
  if p_subject_id is null or p_subject_id !~ '^[A-Za-z0-9_-]{1,40}$' then
    raise exception 'Invalid order.' using errcode = '22023';
  end if;
  if p_meta is not null and p_meta <> '{}'::jsonb then
    raise exception 'No details are accepted for order_opened.' using errcode = '22023';
  end if;
  v_actor := public.current_account_id();
  if exists (
    select 1 from public.ops_events
    where event_type = 'order_opened' and subject_id = p_subject_id
      and actor_id is not distinct from v_actor and occurred_at > now() - interval '30 minutes'
  ) then
    return false;
  end if;
  return public._ops_record('order_opened', 'order', p_subject_id, v_actor, now(), null,
    'order_opened:' || p_subject_id || ':' || coalesce(v_actor::text, '-') || ':' || public._ops_ts(now()));
end $$;
revoke all on function public.record_ops_event(text, text, text, jsonb) from public, anon;
grant execute on function public.record_ops_event(text, text, text, jsonb) to authenticated;

-- 5) Admin notes --------------------------------------------------------------
create table if not exists public.ops_annotations (
  id uuid primary key default gen_random_uuid(),
  note_date date not null,
  text text not null check (char_length(btrim(text)) between 1 and 200),
  created_by uuid default public.current_account_id(),
  created_at timestamptz not null default now()
);
alter table public.ops_annotations enable row level security;
drop policy if exists ops_annotations_admin_select on public.ops_annotations;
create policy ops_annotations_admin_select on public.ops_annotations for select to authenticated using (public.is_admin());
drop policy if exists ops_annotations_admin_insert on public.ops_annotations;
create policy ops_annotations_admin_insert on public.ops_annotations for insert to authenticated with check (public.is_admin());
drop policy if exists ops_annotations_admin_delete on public.ops_annotations;
create policy ops_annotations_admin_delete on public.ops_annotations for delete to authenticated using (public.is_admin());
revoke all on public.ops_annotations from public, anon, authenticated;
grant select, insert, delete on public.ops_annotations to authenticated;

-- 6) Admin-only read functions ------------------------------------------------
-- Up to 250 days (the page allows 120 plus an equal previous period) and
-- 50,000 rows.
create or replace function public.ops_events_in_range(p_from timestamptz, p_to timestamptz, p_actor_ids uuid[] default null)
returns table (id uuid, event_type text, subject_type text, subject_id text, actor_id uuid, occurred_at timestamptz, source text, meta jsonb)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not public.is_admin() then
    raise exception 'Admins only.' using errcode = '42501';
  end if;
  if p_from is null or p_to is null or p_to < p_from then
    raise exception 'Invalid range.' using errcode = '22023';
  end if;
  if p_to - p_from > interval '250 days' then
    raise exception 'The range is limited to 250 days.' using errcode = '22023';
  end if;
  return query
    select e.id::uuid, e.event_type::text, e.subject_type::text, e.subject_id::text, e.actor_id::uuid, e.occurred_at::timestamptz, e.source::text, e.meta::jsonb
    from public.ops_events e
    where e.occurred_at >= p_from and e.occurred_at < p_to
      and (p_actor_ids is null or e.actor_id = any (p_actor_ids))
    order by e.occurred_at
    limit 50000;
end $$;

-- Order facts only (no customer data): placed time, lines, units, latest
-- active label's carrier and service. Shipping charged is not stored in the
-- order cache, so it is always null.
create or replace function public.ops_order_context(p_order_ids text[])
returns table (order_id text, order_name text, placed_at timestamptz, line_count integer, unit_count integer, carrier text, service text, shipping_charged numeric)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not public.is_admin() then
    raise exception 'Admins only.' using errcode = '42501';
  end if;
  if coalesce(array_length(p_order_ids, 1), 0) > 5000 then
    raise exception 'Too many orders.' using errcode = '22023';
  end if;
  return query
    select ids.id::text,
           (c.payload->>'name')::text,
           (c.payload->>'createdAt')::timestamptz,
           coalesce(jsonb_array_length(case when jsonb_typeof(c.payload->'lineItems') = 'array' then c.payload->'lineItems' end), 0),
           coalesce((select sum(coalesce((li->>'quantity')::int, 0))::int
                     from jsonb_array_elements(case when jsonb_typeof(c.payload->'lineItems') = 'array' then c.payload->'lineItems' else '[]'::jsonb end) li), 0),
           l.carrier::text, l.service::text, null::numeric
    from unnest(p_order_ids) as ids(id)
    left join public.fulfillment_orders_cache c on c.shopify_order_id = ids.id
    left join lateral (
      select f.carrier, f.service from public.fulfillment_log f
      where f.shopify_order_id = ids.id and f.voided_at is null
      order by f.created_at desc limit 1
    ) l on true;
end $$;

-- Live backlog: orders not yet fulfilled, with stage and placed time.
create or replace function public.ops_open_orders()
returns table (order_id text, order_name text, status text, is_flagged boolean, placed_at timestamptz)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not public.is_admin() then
    raise exception 'Admins only.' using errcode = '42501';
  end if;
  return query
    select c.shopify_order_id::text, (c.payload->>'name')::text, coalesce(s.status::text, 'preparing_shipment'), coalesce(s.is_flagged, false)::boolean,
           (c.payload->>'createdAt')::timestamptz
    from public.fulfillment_orders_cache c
    left join public.order_status s on s.shopify_order_id = c.shopify_order_id
    where c.source = 'live' and coalesce(s.status, 'preparing_shipment') <> 'fulfilled'
    limit 5000;
end $$;

-- Everyone who can act: employee and admin accounts (names and status only).
create or replace function public.ops_people()
returns table (account_id uuid, name text, status text, is_admin boolean)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not public.is_admin() then
    raise exception 'Admins only.' using errcode = '42501';
  end if;
  return query
    select a.id::uuid, coalesce(nullif(btrim(concat_ws(' ', a.first_name, a.last_name)), ''), 'Unnamed account')::text, a.status::text,
           exists (select 1 from public.employee_roles er join public.roles r on r.id = er.role_id where er.employee_id = a.id and r.is_admin)
    from public.employee_accounts a
    order by 2;
end $$;

-- Production facts for on-time and planned vs actual (no customer data).
create or replace function public.ops_production_context(p_from timestamptz, p_to timestamptz)
returns table (production_id uuid, business text, status text, created_at timestamptz, completed_at timestamptz, planned_date date, planned_qty numeric, actual_qty numeric)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not public.is_admin() then
    raise exception 'Admins only.' using errcode = '42501';
  end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > interval '250 days' then
    raise exception 'The range is limited to 250 days.' using errcode = '22023';
  end if;
  return query execute
    -- Every column is cast to the declared type: sums of whole-number columns
    -- are bigint, and status or business columns may not be plain text.
    'select p.id::uuid, p.business_type::text, p.status::text, p.created_at::timestamptz, p.completed_at::timestamptz, p.end_date::date, '
    || case when to_regclass('public.production_targets') is not null
         then '(select sum(coalesce(t.quantity_to_produce, t.target_units, 0))::numeric from public.production_targets t where t.production_cycle = p.id)'
         else 'null::numeric' end
    || ', (select sum(b.quantity_produced)::numeric from public.botaniqals_production_batches b where b.production_cycle_id = p.id) '
    || 'from public.production_cycles p where (p.created_at >= $1 and p.created_at < $2) or (p.completed_at >= $1 and p.completed_at < $2) limit 5000'
    using p_from, p_to;
end $$;

do $$
declare f text;
begin
  foreach f in array array[
    'public.ops_events_in_range(timestamptz, timestamptz, uuid[])',
    'public.ops_order_context(text[])',
    'public.ops_open_orders()',
    'public.ops_people()',
    'public.ops_production_context(timestamptz, timestamptz)'
  ] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;

-- 7) Backfill (idempotent; only rows with both a time and a person) -----------
-- Address verified.
select public._ops_record('address_verified', 'order', s.shopify_order_id, public._ops_account_for_user(s.address_verified_by),
  s.address_verified_at, null, 'address_verified:' || s.shopify_order_id || ':' || public._ops_ts(s.address_verified_at), 'backfill')
from public.order_status s
where s.address_verified_at is not null and public._ops_account_for_user(s.address_verified_by) is not null;

-- Current manual flags with the employee who set them.
select public._ops_record('order_flagged', 'order', s.shopify_order_id, s.flagged_by_account_id, s.flagged_at,
  jsonb_build_object('reason_code', case when s.flag_source = 'auto_out_of_stock' then 'out_of_stock' else 'manual' end),
  'order_flagged:' || s.shopify_order_id || ':' || public._ops_ts(s.flagged_at), 'backfill')
from public.order_status s
where s.is_flagged and s.flagged_at is not null and s.flagged_by_account_id is not null;

-- Productions created (skips rows whose created_at was filled in bulk when the
-- column was added: three or more rows sharing the exact same instant).
select public._ops_record('production_created', 'production', p.id::text, public._ops_account_for_user(p.user_id), p.created_at,
  jsonb_strip_nulls(jsonb_build_object('business', p.business_type, 'planned_date', p.end_date::text)),
  'production_created:' || p.id, 'backfill')
from public.production_cycles p
where p.created_at is not null and public._ops_account_for_user(p.user_id) is not null
  and (select count(*) from public.production_cycles q where q.created_at = p.created_at) < 3;

-- BotanIQals batches.
select public._ops_record('batch_created', 'batch', b.batch_id, public._ops_account_for_user(b.user_id), b.created_at,
  jsonb_build_object('product_id', b.product_id::text, 'actual_qty', b.quantity_produced),
  'batch_created:' || b.batch_id, 'backfill')
from public.botaniqals_production_batches b
where b.created_at is not null and public._ops_account_for_user(b.user_id) is not null;

-- Receiving entries.
select public._ops_record('receiving_logged', 'receiving', e.id::text, public._ops_account_for_user(e.created_by_account), e.created_at,
  case when e.corrects_entry_id is not null then '{"correction": true}'::jsonb end,
  'receiving_logged:' || e.id, 'backfill')
from public.log_entries e join public.log_types t on t.id = e.log_type_id and t.special_type = 'receiving'
where public._ops_account_for_user(e.created_by_account) is not null;

-- Cycle counts.
select public._ops_record('inventory_counted', 'count', a.id::text, public._ops_account_for_user(a.user_id), a.created_at, null,
  'inventory_counted:' || a.id, 'backfill')
from public.inventory_adjustments a
where a.adjustment_type = 'cycle_count' and a.created_at is not null and public._ops_account_for_user(a.user_id) is not null;
