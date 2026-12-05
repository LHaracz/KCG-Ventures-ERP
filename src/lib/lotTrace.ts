/**
 * Lot Traceability: the shape trace_forward / trace_backward return, the
 * summary and honest gaps shown at the top of the report, the order-name
 * rule (shared with the database's trace_norm_order), and the CSV download
 * (formula-safe cells, UTF-8 byte order mark). Pure.
 */

export type TraceLot = {
  lot_id: string;
  internal_lot_id: string;
  supplier_lot_number: string | null;
  raw_material_id: string;
  material_name: string | null;
  material_unit: string | null;
  supplier_name: string | null;
  received_at: string | null;
  quantity_received: number | string | null;
  unit_at_receipt: string | null;
  coa_received: boolean | null;
  expiration_date: string | null;
  retest_date: string | null;
  status: string;
  coa_files: Array<{ file_id: string; name: string }>;
};
/** A lot row on a batch: recorded = false means "Lot not recorded" for that ingredient. */
export type TraceLotUse = Partial<TraceLot> & {
  raw_material_id: string;
  material_name: string | null;
  material_unit: string | null;
  quantity_used: number | string | null;
  recorded: boolean;
};
export type TraceBatch = {
  batch_id: string;
  batch_code: string;
  product_id: string;
  product_name: string | null;
  production_date: string | null;
  initial_qty: number;
  remaining_qty: number;
  expiration_date: string | null;
  status: string;
  lot_usage_recorded: boolean;
  quantity_used?: number | string | null;
};
export type TraceOrder = {
  order_id: string;
  order_name: string;
  status: string | null;
  ship_date: string | null;
  tracking_number: string | null;
  tracking_url: string | null;
  units: number;
  batches: Array<{ batch_code: string; qty: number }>;
};
export type TraceRetail = {
  rows: Array<{ order_name: string; invoice_number: string; invoice_date: string; retailer: string | null }>;
  matched_count: number;
  ambiguous_count: number;
  visible: boolean;
};
export type TraceResult =
  | { kind: "lot"; lot: TraceLot; batches: TraceBatch[]; lots: TraceLot[]; orders: TraceOrder[]; retail: TraceRetail }
  | { kind: "batch"; batch: TraceBatch; batches: TraceBatch[]; lots: TraceLotUse[]; orders: TraceOrder[]; retail: TraceRetail };

/** Same rule as trace_norm_order in SQL: trim, drop one leading "#", exact otherwise. */
export function normalizeOrderName(name: string | null | undefined): string | null {
  const s = String(name ?? "").trim().replace(/^#\s*/, "");
  return s === "" ? null : s;
}

export type TraceSummary = { lots: number; batches: number; orders: number; unitsShipped: number; unitsToOrders: number };

export function traceSummary(t: TraceResult): TraceSummary {
  const lots = t.kind === "lot" ? 1 : new Set(t.lots.filter((l) => l.recorded && l.lot_id).map((l) => l.lot_id)).size;
  return {
    lots,
    batches: t.batches.length,
    orders: t.orders.length,
    unitsShipped: t.orders.filter((o) => o.status === "fulfilled").reduce((s, o) => s + (Number(o.units) || 0), 0),
    unitsToOrders: t.orders.reduce((s, o) => s + (Number(o.units) || 0), 0),
  };
}

/** Honest gaps, never inferred links. */
export function traceGaps(t: TraceResult): string[] {
  const gaps: string[] = [];
  const unrecordedBatches = t.batches.filter((b) => !b.lot_usage_recorded);
  if (unrecordedBatches.length) {
    gaps.push(
      unrecordedBatches.length === 1
        ? `Lot usage not recorded for batch ${unrecordedBatches[0].batch_code}.`
        : `Lot usage not recorded for ${unrecordedBatches.length} batches.`,
    );
  }
  if (t.kind === "batch") {
    const notRecorded = t.lots.filter((l) => !l.recorded);
    if (notRecorded.length) gaps.push(`Lot not recorded for ${notRecorded.map((l) => l.material_name ?? "an ingredient").join(", ")}.`);
    const noNumber = t.lots.filter((l) => l.recorded && !l.supplier_lot_number);
    if (noNumber.length) gaps.push(`No lot number from the supplier for ${noNumber.length === 1 ? "1 lot" : `${noNumber.length} lots`}.`);
  } else if (!t.lot.supplier_lot_number) {
    gaps.push("No lot number from the supplier for this lot.");
  }
  return gaps;
}

export const RETAIL_NOTE =
  "Retail invoices are linked to batches only through the order number typed on the invoice. Invoices with a missing or mistyped order number can't be traced here.";

// ---- Customers (live from Shopify, fulfillment feature only) ---------------

export type TraceCustomer =
  | { state: "found"; name: string | null; email: string | null; city: string | null; province: string | null; country: string | null }
  | { state: "not_found" }
  | { state: "unavailable" };

export const NOT_AVAILABLE = "Not available";
export const NOT_IN_SHOPIFY = "Not found in Shopify";

export function customerCells(c: TraceCustomer | undefined): { name: string; email: string; city: string; state: string } {
  if (!c || c.state === "unavailable") return { name: NOT_AVAILABLE, email: NOT_AVAILABLE, city: NOT_AVAILABLE, state: NOT_AVAILABLE };
  if (c.state === "not_found") return { name: NOT_IN_SHOPIFY, email: NOT_IN_SHOPIFY, city: NOT_IN_SHOPIFY, state: NOT_IN_SHOPIFY };
  return { name: c.name ?? "", email: c.email ?? "", city: c.city ?? "", state: c.province ?? "" };
}

// ---- CSV -------------------------------------------------------------------

/** Formula-safe: a cell starting with =, +, - or @ gets a leading quote; then CSV-quoted. */
export function csvCell(value: unknown): string {
  let s = value == null ? "" : String(value);
  if (/^[=+\-@]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) || s !== s.trim() ? `"${s.replace(/"/g, '""')}"` : s;
}

export const CSV_BOM = "﻿";

/** Order list CSV (fulfillment holders only); a retail section only for Retail + fulfillment holders. */
export function traceCsv(t: TraceResult, customers: Map<string, TraceCustomer>, opts: { includeRetail: boolean }): string {
  const lines: string[] = [];
  const row = (cells: unknown[]) => lines.push(cells.map(csvCell).join(","));
  row(["Order number", "Customer", "Email", "City", "State", "Ship date", "Tracking", "Batch"]);
  for (const o of t.orders) {
    const c = customerCells(customers.get(normalizeOrderName(o.order_name) ?? ""));
    row([o.order_name, c.name, c.email, c.city, c.state, o.ship_date ?? "", o.tracking_number ?? "", o.batches.map((b) => b.batch_code).join(" ")]);
  }
  if (opts.includeRetail && t.retail.visible) {
    lines.push("");
    row(["Retail invoices (matched by order number)"]);
    row(["Invoice number", "Retailer", "Invoice date", "Order number"]);
    for (const r of t.retail.rows) row([r.invoice_number, r.retailer ?? "", r.invoice_date, r.order_name]);
  }
  return CSV_BOM + lines.join("\r\n") + "\r\n";
}
