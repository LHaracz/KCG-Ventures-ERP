-- Fulfillment order page: "Check address on Google Maps" before a label
-- can be bought.
--
-- Run once in the Supabase SQL editor BEFORE pushing the code. Safe to run
-- more than once.
--
-- Orders live in Shopify; the ERP's per-order row is order_status (keyed
-- by shopify_order_id, text), so the check is recorded there:
--   address_verified_at    when the address was checked
--   address_verified_by    the user who checked it
--   address_verified_hash  fingerprint of the address that was checked
--                          (src/lib/addressCheck.ts addressHash)
-- The buy-label route compares the hash with the live Shopify address and
-- refuses to buy a label when it is missing or different. Editing the
-- address therefore needs a new check; an unchanged address keeps it
-- (including for a replacement label after a void).
--
-- mark_order_address_verified(order, hash) records the check. It needs the
-- Fulfillments feature (fulfillment.orders), like the order page.
-- No RLS, existing function, or other table is changed.

begin;

do $$
begin
  if to_regclass('public.order_status') is null then
    raise exception 'order_status is missing: run the fulfillment migrations first.';
  end if;
  if to_regprocedure('public.is_active_employee()') is null
     or to_regprocedure('public.has_feature(text)') is null then
    raise exception 'Run employee_accounts_roles.sql first.';
  end if;
end $$;

alter table public.order_status add column if not exists address_verified_at timestamptz;
alter table public.order_status add column if not exists address_verified_by uuid references auth.users(id) on delete set null;
alter table public.order_status add column if not exists address_verified_hash text;

create or replace function public.mark_order_address_verified(p_order_id text, p_address_hash text)
returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  v_at timestamptz := now();
  v_first text;
begin
  if not (is_active_employee() and has_feature('fulfillment.orders')) then
    raise exception 'You do not have access to Fulfillments.' using errcode = '42501';
  end if;
  if p_order_id is null or btrim(p_order_id) = '' then
    raise exception 'Missing order id.' using errcode = '22023';
  end if;
  if p_address_hash is null or p_address_hash !~ '^a1:[0-9a-f]{16}$' then
    raise exception 'Invalid address fingerprint.' using errcode = '22023';
  end if;

  insert into order_status (shopify_order_id, status)
  values (btrim(p_order_id), 'preparing_shipment')
  on conflict (shopify_order_id) do nothing;

  update order_status
     set address_verified_at = v_at,
         address_verified_by = auth.uid(),
         address_verified_hash = p_address_hash
   where shopify_order_id = btrim(p_order_id);

  select first_name into v_first from employee_accounts where user_id = auth.uid();

  return jsonb_build_object(
    'verified_at', v_at,
    'verified_by_first_name', v_first,
    'hash', p_address_hash
  );
end;
$$;

revoke all on function public.mark_order_address_verified(text, text) from public, anon;
grant execute on function public.mark_order_address_verified(text, text) to authenticated;

commit;
