/**
 * Purchase order tracking (po_receiving_link.sql): PO statuses, what's
 * still on order per raw material, last ordered, and the below-par rule.
 * Pure. The Raw Materials page (tag, filter, On order), the Alerts page
 * Reorder section, the Alerts sidebar badge and the capacity view's
 * "Include incoming purchase orders" all use these functions, so they
 * always agree.
 *
 * Quantities on PO lines are in the line's unit; on-order totals are
 * converted to the raw material's unit with convertQty (same unit, or two
 * mass units). A line that can't be converted makes that material's on-order
 * total unknown (never guessed).
 */
import { convertQty } from "@/lib/ingredientCapacity";
import { MASS_UNITS, isMassUnit } from "@/lib/massUnits";

export const PO_STATUSES = ["open", "partially_received", "received", "cancelled", "legacy"] as const;
export type PoStatus = (typeof PO_STATUSES)[number];

export const PO_STATUS_LABELS: Record<PoStatus, string> = {
  open: "Open",
  partially_received: "Partially received",
  received: "Received",
  cancelled: "Cancelled",
  legacy: "Before tracking",
};

/** Chip classes. Light "island" fills keep the same colors in both themes. */
export const PO_STATUS_CHIP: Record<PoStatus, string> = {
  open: "bg-blue-100 text-blue-800",
  partially_received: "bg-amber-100 text-amber-900",
  received: "bg-green-100 text-green-800",
  cancelled: "bg-gray-200 text-gray-800",
  legacy: "bg-gray-100 text-gray-700",
};

export const isPoStatus = (v: unknown): v is PoStatus => typeof v === "string" && (PO_STATUSES as readonly string[]).includes(v);
export const poStatusOf = (v: unknown): PoStatus => (isPoStatus(v) ? v : "legacy");
/** Open and partially received POs take receipts and count as on order. */
export const isReceivable = (s: PoStatus) => s === "open" || s === "partially_received";
/** Mark as received / Cancel are offered only on receivable POs (never legacy). */
export const canClose = isReceivable;

/** One row of po_lines_for_raw_materials(). */
export type TrackedLine = {
  line_id: string;
  po_id: string;
  po_number: string;
  supplier_name: string | null;
  po_date: string | null;
  po_status: string;
  raw_material_id: string | null;
  quantity_ordered: number | string;
  quantity_received: number | string;
  unit: string;
};

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

/** What's left to receive on a line, in its unit (0 when over-received or the PO is closed). */
export function lineRemaining(line: Pick<TrackedLine, "quantity_ordered" | "quantity_received" | "po_status">): number {
  if (!isReceivable(poStatusOf(line.po_status))) return 0;
  return Math.max(0, num(line.quantity_ordered) - num(line.quantity_received));
}

/** 0–100 for the progress bar (capped; over-receipt shows full). */
export function receivedPercent(ordered: number | string, received: number | string): number {
  const o = num(ordered);
  if (o <= 0) return 0;
  return Math.max(0, Math.min(100, (num(received) / o) * 100));
}

export const formatPoQty = (n: number | string) => num(n).toLocaleString("en-US", { maximumFractionDigits: 3 });

/** "40 of 100 g received". */
export const receivedLabel = (ordered: number | string, received: number | string, unit: string) =>
  `${formatPoQty(received)} of ${formatPoQty(ordered)} ${unit} received`;

export type OpenLine = TrackedLine & { remaining: number; remainingInMaterialUnit: number | null };

export type OnOrder = {
  /** Remaining quantity on open lines, in the material's unit; null when a line's unit can't be converted. */
  quantity: number | null;
  openLines: OpenLine[];
  lastOrdered: { date: string | null; supplier: string | null; poNumber: string } | null;
};

const EMPTY: OnOrder = { quantity: 0, openLines: [], lastOrdered: null };

/** On order and last ordered for every raw material that has tracked lines. */
export function onOrderByMaterial(lines: TrackedLine[], materials: { id: string; unit: string | null }[]): Map<string, OnOrder> {
  const unitOf = new Map(materials.map((m) => [m.id, m.unit]));
  const out = new Map<string, OnOrder>();
  for (const line of lines) {
    const id = line.raw_material_id;
    if (!id) continue;
    const status = poStatusOf(line.po_status);
    if (status === "cancelled" || status === "legacy") continue;
    const entry = out.get(id) ?? { quantity: 0, openLines: [], lastOrdered: null };
    const last = entry.lastOrdered;
    if (!last || (line.po_date ?? "") > (last.date ?? "") || ((line.po_date ?? "") === (last.date ?? "") && line.po_number > last.poNumber)) {
      entry.lastOrdered = { date: line.po_date, supplier: line.supplier_name, poNumber: line.po_number };
    }
    if (isReceivable(status)) {
      const remaining = lineRemaining(line);
      if (remaining > 0) {
        const converted = convertQty(remaining, line.unit, unitOf.get(id) ?? null);
        entry.openLines.push({ ...line, remaining, remainingInMaterialUnit: converted });
        entry.quantity = converted == null || entry.quantity == null ? null : entry.quantity + converted;
      }
    }
    out.set(id, entry);
  }
  for (const e of out.values()) e.openLines.sort((a, b) => (a.po_date ?? "").localeCompare(b.po_date ?? "") || a.po_number.localeCompare(b.po_number));
  return out;
}

export const onOrderFor = (map: Map<string, OnOrder>, id: string): OnOrder => map.get(id) ?? EMPTY;

// ---- Below par -------------------------------------------------------------

/** Both states are "below par" (on hand < par); the filter chip counts both. */
export type ParState = "below_par_on_order" | "reorder";

export type ParResult = {
  state: ParState | null;
  /** par − on hand − on order (in the material's unit), when positive. */
  shortfall: number | null;
};

const val = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/**
 * The one below-par rule. No par = ignored. On hand < par is below par;
 * if what's on order also doesn't reach par it's "Reorder needed"; if it
 * does, "Below par, on order". An unknown on-order total counts as 0 (so a
 * material is never hidden from reorder by a number we couldn't compute).
 */
export function parState(onHand: unknown, par: unknown, onOrder: number | null): ParResult {
  const p = val(par);
  if (p == null || p <= 0) return { state: null, shortfall: null };
  const h = val(onHand) ?? 0;
  if (h >= p) return { state: null, shortfall: null };
  const o = onOrder ?? 0;
  const short = p - h - o;
  if (short > 1e-9) return { state: "reorder", shortfall: short };
  return { state: "below_par_on_order", shortfall: null };
}

export const PAR_LABELS: Record<ParState, string> = {
  below_par_on_order: "Below par, on order",
  reorder: "Reorder needed",
};

export const isBelowPar = (r: ParResult) => r.state != null;

export type ParMaterial = { id: string; name: string; unit: string | null; quantity_on_hand: number | string | null; par_level: number | string | null };

export type ReorderRow = {
  id: string;
  name: string;
  unit: string | null;
  onHand: number;
  par: number;
  onOrder: number | null;
  shortBy: number;
};

/** Materials that need a reorder, most short relative to par first. */
export function reorderRows(materials: ParMaterial[], onOrder: Map<string, OnOrder>): ReorderRow[] {
  const rows: ReorderRow[] = [];
  for (const m of materials) {
    const o = onOrderFor(onOrder, m.id).quantity;
    const r = parState(m.quantity_on_hand, m.par_level, o);
    if (r.state !== "reorder" || r.shortfall == null) continue;
    rows.push({ id: m.id, name: m.name, unit: m.unit, onHand: val(m.quantity_on_hand) ?? 0, par: val(m.par_level) ?? 0, onOrder: o, shortBy: r.shortfall });
  }
  return rows.sort((a, b) => b.shortBy / b.par - a.shortBy / a.par || a.name.localeCompare(b.name));
}

/** The Alerts badge number: the same rule as the Reorder section. */
export const reorderCount = (materials: ParMaterial[], onOrder: Map<string, OnOrder>) => reorderRows(materials, onOrder).length;

/** Over-receipt warning for the receiving form (never blocks). */
export function overReceipt(line: { quantity_ordered: number | string; quantity_received: number | string }, addInLineUnit: number | null): number | null {
  if (addInLineUnit == null) return null;
  const over = num(line.quantity_received) + addInLineUnit - num(line.quantity_ordered);
  return over > 1e-9 ? over : null;
}

/** Units a PO line may use for a raw material: its own unit, or any mass unit when it is a mass unit. */
export function allowedUnitsFor(materialUnit: string | null | undefined): string[] {
  const u = (materialUnit ?? "").trim();
  if (!u) return [];
  if (isMassUnit(u.toLowerCase())) return [...MASS_UNITS];
  return [u];
}

/** The line-lock rule update_purchase_order enforces: any receipt, or the PO is received, cancelled or legacy. */
export const linesLocked = (status: unknown, anyReceipt: boolean) => anyReceipt || !isReceivable(poStatusOf(status ?? "open"));

export const LINES_LOCKED_NOTE =
  "This purchase order has receipts or is closed, so its lines can't be edited. Use Mark as received or Cancel, and create a new PO if the lines were wrong.";
