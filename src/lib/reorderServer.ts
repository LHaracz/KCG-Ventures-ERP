/**
 * Server-side (service role) inputs for the reorder count in the Alerts
 * sidebar badge (/api/nav/badges). Read-only. The count itself comes from
 * reorderCount() in poTracking.ts, the same rule the Alerts page Reorder
 * section and the Raw Materials tag use, so they always agree.
 */
import { reorderCount, onOrderByMaterial, type ParMaterial, type TrackedLine } from "@/lib/poTracking";

/* eslint-disable @typescript-eslint/no-explicit-any -- Supabase client */
type Db = any;

export async function loadReorderInputs(db: Db): Promise<{ materials: ParMaterial[]; lines: TrackedLine[] }> {
  const { data: items, error: itemsError } = await db.from("inventory_items").select("id, name, unit, quantity_on_hand, par_level");
  if (itemsError) throw new Error(`Could not read raw materials: ${itemsError.message}`);
  const materials = ((items ?? []) as ParMaterial[]).filter((m) => Number(m.par_level) > 0);
  if (!materials.length) return { materials, lines: [] };

  // Only open purchase orders count as on order.
  const { data: pos, error: posError } = await db
    .from("purchase_orders")
    .select("id, po_number, vendor_name, order_date, status")
    .in("status", ["open", "partially_received"])
    .is("deleted_at", null);
  if (posError) throw new Error(`Could not read purchase orders: ${posError.message}`);
  const poById = new Map(((pos ?? []) as Array<{ id: string; po_number: string; vendor_name: string | null; order_date: string | null; status: string }>).map((p) => [p.id, p]));
  if (!poById.size) return { materials, lines: [] };

  const { data: rawLines, error: linesError } = await db.from("po_lines").select("id, po_id, quantity, unit, raw_material_id").in("po_id", [...poById.keys()]);
  if (linesError) throw new Error(`Could not read purchase order lines: ${linesError.message}`);
  const linked = ((rawLines ?? []) as Array<{ id: string; po_id: string; quantity: number; unit: string; raw_material_id: string | null }>).filter((l) => !!l.raw_material_id);
  if (!linked.length) return { materials, lines: [] };

  const { data: totals, error: totalsError } = await db
    .from("po_line_receipt_totals")
    .select("po_line_id, quantity_received")
    .in("po_line_id", linked.map((l) => l.id));
  if (totalsError) throw new Error(`Could not read receipts: ${totalsError.message}`);
  const received = new Map(((totals ?? []) as Array<{ po_line_id: string; quantity_received: number }>).map((t) => [t.po_line_id, Number(t.quantity_received) || 0]));

  const lines: TrackedLine[] = linked.map((l) => {
    const po = poById.get(l.po_id)!;
    return {
      line_id: l.id,
      po_id: l.po_id,
      po_number: po.po_number,
      supplier_name: po.vendor_name,
      po_date: po.order_date,
      po_status: po.status,
      raw_material_id: l.raw_material_id,
      quantity_ordered: l.quantity,
      quantity_received: received.get(l.id) ?? 0,
      unit: l.unit,
    };
  });
  return { materials, lines };
}

export async function reorderCountFromDb(db: Db): Promise<number> {
  const { materials, lines } = await loadReorderInputs(db);
  return reorderCount(materials, onOrderByMaterial(lines, materials));
}
