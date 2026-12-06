/**
 * Global search, server side (service role, after the route's access
 * checks). Reads only the groups the caller may open, only the columns a
 * result needs, from ERP tables and the orders cache (never Shopify), and
 * returns label / secondary / route per hit. Read-only.
 */
import { hasFeature, type AccessSummary } from "@/lib/access/catalog";
import {
  firstNameLastInitial,
  groupAndLimit,
  matches,
  normalizeOrderNumber,
  pageResults,
  searchableGroups,
  type SearchGroup,
  type SearchResult,
} from "@/lib/globalSearch";
import { fulfillmentStatusLabel, type FulfillmentStatus } from "@/lib/fulfillmentStatus";

/* eslint-disable @typescript-eslint/no-explicit-any -- Supabase client */
type Db = any;

const rows = async <T>(p: PromiseLike<{ data: unknown; error: { message: string } | null }>, what: string): Promise<T[]> => {
  const { data, error } = await p;
  if (error) throw new Error(`Could not search ${what}.`);
  return (data ?? []) as T[];
};
const enc = encodeURIComponent;

type Loader = (db: Db, q: string, access: AccessSummary) => Promise<SearchResult[]>;

const LOADERS: Partial<Record<SearchGroup, Loader>> = {
  async orders(db, q) {
    const cache = await rows<{ shopify_order_id: string; payload: { orderId?: string; name?: string; customerName?: string } }>(
      db.from("fulfillment_orders_cache").select("shopify_order_id, payload").neq("source", "test"),
      "orders",
    );
    const hits = cache.filter((r) => {
      const name = r.payload?.name ?? "";
      return matches(`${name} ${normalizeOrderNumber(name)} ${r.payload?.customerName ?? ""}`, q);
    });
    if (!hits.length) return [];
    const ids = hits.map((r) => r.shopify_order_id);
    const statuses = await rows<{ shopify_order_id: string; status: FulfillmentStatus }>(
      db.from("order_status").select("shopify_order_id, status").in("shopify_order_id", ids),
      "orders",
    );
    const statusOf = new Map(statuses.map((s) => [s.shopify_order_id, s.status]));
    return hits.map((r) => ({
      type: "orders",
      label: r.payload?.name || `#${r.shopify_order_id}`,
      secondary: [fulfillmentStatusLabel(statusOf.get(r.shopify_order_id) ?? null), firstNameLastInitial(r.payload?.customerName)].filter(Boolean).join(" · "),
      href: `/fulfillments/${enc(r.shopify_order_id)}`,
    }));
  },
  async products(db, q) {
    const list = await rows<{ id: string; name: string; is_microgreen: boolean | null }>(
      db.from("products").select("id, name, is_microgreen").is("deleted_at", null),
      "products",
    );
    return list
      .filter((p) => matches(p.name, q))
      .map((p) => ({ type: "products", label: p.name, secondary: p.is_microgreen ? "MiniLeaf" : "BotanIQals", href: `/products?product=${enc(p.id)}` }));
  },
  async ingredients(db, q, access) {
    const list = await rows<{ id: string; name: string; unit: string | null }>(db.from("inventory_items").select("id, name, unit"), "ingredients");
    const hits = list.filter((i) => matches(i.name, q));
    if (!hits.length) return [];
    const canSeeSuppliers = hasFeature(access, "inventory.purchase_orders");
    const canOpenRawMaterials = hasFeature(access, "inventory.raw_materials");
    const preferred = new Map<string, string>();
    if (canSeeSuppliers) {
      const links = await rows<{ raw_material_id: string; suppliers: { name: string } | null }>(
        db.from("raw_material_suppliers").select("raw_material_id, suppliers(name)").eq("is_preferred", true).is("archived_at", null).in("raw_material_id", hits.map((h) => h.id)),
        "ingredients",
      );
      for (const l of links) if (l.suppliers?.name) preferred.set(l.raw_material_id, l.suppliers.name);
    }
    return hits.map((i) => ({
      type: "ingredients",
      label: i.name,
      // Supplier names only for Procurement holders (who can open Suppliers).
      secondary: (canSeeSuppliers && preferred.get(i.id)) || (i.unit ? `Raw material (${i.unit})` : "Raw material"),
      href: canOpenRawMaterials ? `/inventory?q=${enc(i.name)}` : `/inventory/procurement?material=${enc(i.id)}`,
    }));
  },
  async suppliers(db, q) {
    const list = await rows<{ id: string; name: string }>(db.from("suppliers").select("id, name").is("archived_at", null), "suppliers");
    return list.filter((s) => matches(s.name, q)).map((s) => ({ type: "suppliers", label: s.name, secondary: "Supplier", href: `/inventory/procurement/suppliers?q=${enc(s.name)}` }));
  },
  async purchase_orders(db, q) {
    const list = await rows<{ id: string; po_number: string; vendor_name: string | null; status: string | null }>(
      db.from("purchase_orders").select("id, po_number, vendor_name, status").is("deleted_at", null),
      "purchase orders",
    );
    const label: Record<string, string> = { open: "Open", partially_received: "Partially received", received: "Received", cancelled: "Cancelled", legacy: "Before tracking" };
    return list
      .filter((p) => matches(`${p.po_number} ${p.vendor_name ?? ""}`, q))
      .map((p) => ({ type: "purchase_orders", label: `PO ${p.po_number}`, secondary: [p.vendor_name, p.status ? label[p.status] : null].filter(Boolean).join(" · "), href: `/inventory/purchase-orders/${enc(p.id)}` }));
  },
  async lots_batches(db, q, access) {
    const canTrace = hasFeature(access, "compliance.logs");
    const out: SearchResult[] = [];
    if (canTrace) {
      const lots = await rows<{ lot_id: string; internal_lot_id: string; supplier_lot_number: string | null; material_name: string | null }>(
        db.from("ingredient_lot_current").select("lot_id, internal_lot_id, supplier_lot_number, material_name"),
        "lots",
      );
      for (const l of lots) {
        if (!matches(`${l.internal_lot_id} ${l.supplier_lot_number ?? ""} ${l.material_name ?? ""}`, q)) continue;
        out.push({ type: "lots_batches", label: `Lot ${l.internal_lot_id}`, secondary: [l.material_name, l.supplier_lot_number ? `supplier lot ${l.supplier_lot_number}` : null].filter(Boolean).join(" · "), href: `/compliance/lot-traceability?lot=${enc(l.lot_id)}` });
      }
    }
    const batches = await rows<{ id: string; batch_code: string; products: { name: string } | null }>(db.from("finished_goods_batches").select("id, batch_code, products(name)"), "batches");
    for (const b of batches) {
      if (!matches(`${b.batch_code} ${b.products?.name ?? ""}`, q)) continue;
      out.push({
        type: "lots_batches",
        label: `Batch ${b.batch_code}`,
        secondary: b.products?.name ?? "Finished batch",
        href: canTrace ? `/compliance/lot-traceability?batch=${enc(b.id)}` : "/finished-products-inventory?view=batches",
      });
    }
    return out;
  },
  async sops(db, q) {
    const list = await rows<{ id: string; title: string; sop_number: string | null }>(db.from("sops").select("id, title, sop_number").is("archived_at", null), "SOPs");
    return list.filter((s) => matches(`${s.sop_number ?? ""} ${s.title}`, q)).map((s) => ({ type: "sops", label: s.title, secondary: s.sop_number ?? "SOP", href: `/compliance/sops/${enc(s.id)}` }));
  },
  async retailers(db, q) {
    const list = await rows<{ id: string; name: string; shipping_city: string | null; shipping_state: string | null }>(
      db.from("retailers").select("id, name, shipping_city, shipping_state").is("archived_at", null),
      "retailers",
    );
    return list
      .filter((r) => matches(r.name, q))
      .map((r) => ({ type: "retailers", label: r.name, secondary: [r.shipping_city, r.shipping_state].filter(Boolean).join(", ") || "Retailer", href: `/fulfillment/retail/retailers/${enc(r.id)}` }));
  },
};

/** Runs the search for one caller. A group that fails is skipped (the others still answer). */
export async function runSearch(db: Db, q: string, access: AccessSummary): Promise<{ results: SearchResult[]; failedGroups: number }> {
  const groups = searchableGroups(access);
  const found: SearchResult[] = pageResults(access, q);
  let failedGroups = 0;
  const loaders = [...groups].filter((g) => g !== "pages" && LOADERS[g]).map((g) => LOADERS[g]!);
  const settled = await Promise.allSettled(loaders.map((load) => load(db, q, access)));
  for (const s of settled) {
    if (s.status === "fulfilled") found.push(...s.value);
    else failedGroups += 1;
  }
  return { results: groupAndLimit(found), failedGroups };
}
