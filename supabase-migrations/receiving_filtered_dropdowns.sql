-- Receiving Log: supplier and ingredient dropdowns filtered by each other,
-- using the Procurement supplier listings.
--
-- Run once in the Supabase SQL editor BEFORE pushing the code. Safe to run
-- more than once. Functions only: no table changes, and the existing
-- functions (list_suppliers_for_receiving, coa_policy_for, …) are unchanged.
--
-- receiving_suppliers_for_material(raw material): non-archived suppliers
--   with an active listing for it: id, name, is_pinned, is_preferred.
-- receiving_materials_for_supplier(supplier): raw materials with an active
--   listing with that (non-archived) supplier: id, name, unit, is_preferred.
-- Both need the Logs or Raw Materials feature, like
-- list_suppliers_for_receiving, and return nothing else (no contacts,
-- notes, prices, links or COA policy).

begin;

do $$
begin
  if to_regprocedure('public.list_suppliers_for_receiving(uuid)') is null then
    raise exception 'Run receiving_coa_modes.sql first.';
  end if;
end $$;

create or replace function public.receiving_suppliers_for_material(p_raw_material_id uuid)
returns table (id uuid, name text, is_pinned boolean, is_preferred boolean)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not (is_active_employee() and has_any_feature(array['compliance.logs', 'inventory.raw_materials'])) then
    raise exception 'You do not have access to the Receiving Log.' using errcode = '42501';
  end if;
  return query
    select s.id, s.name, s.is_pinned, bool_or(r.is_preferred) as is_preferred
    from suppliers s
    join raw_material_suppliers r on r.supplier_id = s.id and r.archived_at is null
    where s.archived_at is null and r.raw_material_id = p_raw_material_id
    group by s.id, s.name, s.is_pinned
    order by s.is_pinned desc, bool_or(r.is_preferred) desc, lower(s.name);
end;
$$;

-- inventory_items has no archived flag; every raw material counts as active.
create or replace function public.receiving_materials_for_supplier(p_supplier_id uuid)
returns table (id uuid, name text, unit text, is_preferred boolean)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not (is_active_employee() and has_any_feature(array['compliance.logs', 'inventory.raw_materials'])) then
    raise exception 'You do not have access to the Receiving Log.' using errcode = '42501';
  end if;
  return query
    select i.id, i.name, i.unit, bool_or(r.is_preferred) as is_preferred
    from raw_material_suppliers r
    join suppliers s on s.id = r.supplier_id and s.archived_at is null
    join inventory_items i on i.id = r.raw_material_id
    where r.supplier_id = p_supplier_id and r.archived_at is null
    group by i.id, i.name, i.unit
    order by lower(i.name);
end;
$$;

do $$
declare f text;
begin
  foreach f in array array['receiving_suppliers_for_material(uuid)', 'receiving_materials_for_supplier(uuid)'] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;

commit;
