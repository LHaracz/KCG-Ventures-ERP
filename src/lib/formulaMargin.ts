/**
 * Margin summary for the Formulation tab: sell price, total cost to produce
 * one finished unit, and margin. Pure and read-only; reuses the existing
 * per-line cost rule (quantity per unit x the raw material's cost per unit,
 * both in the raw material's own unit, so no unit conversion is involved).
 *
 * Unlike computeFormulaCost (which counts a missing cost as $0), a line
 * whose raw material has no cost per unit makes the total "incomplete", and
 * no margin is shown for it. The math is never rounded; only display is.
 */
import { computeMargin, type InventoryItemLite } from "@/lib/formulation";

export type CostLineInput = {
  raw_material_id: string;
  qty_per_unit: number | "";
  line_type?: string;
};

export type CostBreakdownLine = {
  name: string;
  lineType: string;
  qty: number;
  unit: string;
  unitCost: number | null;
  cost: number | null;
  /** Share of the total cost, 0..1; null when the total is incomplete or zero. */
  share: number | null;
};

export type FormulaCostDetail = {
  complete: boolean;
  total: number;
  /** Names of raw materials missing a cost per unit (or not found at all). */
  missing: string[];
  lines: CostBreakdownLine[];
};

const hasCost = (value: unknown): value is number =>
  value !== null && value !== undefined && value !== "" && Number.isFinite(Number(value)) && Number(value) > 0;

export function computeFormulaCostDetail(lines: CostLineInput[], items: InventoryItemLite[]): FormulaCostDetail {
  const missing: string[] = [];
  let total = 0;
  const out: CostBreakdownLine[] = [];
  for (const line of lines) {
    if (!line.raw_material_id) continue;
    const item = items.find((i) => i.id === line.raw_material_id);
    const qty = Number(line.qty_per_unit) || 0;
    const name = item?.name ?? "Unknown material";
    const unitCost = item && hasCost(item.cost_per_unit) ? Number(item.cost_per_unit) : null;
    if (unitCost == null) {
      if (!missing.includes(name)) missing.push(name);
    } else {
      total += qty * unitCost;
    }
    out.push({
      name,
      lineType: line.line_type === "packaging" ? "Packaging" : "Ingredient",
      qty,
      unit: item?.unit ?? "",
      unitCost,
      cost: unitCost == null ? null : qty * unitCost,
      share: null,
    });
  }
  const complete = missing.length === 0;
  if (complete && total > 0) {
    for (const l of out) l.share = (l.cost ?? 0) / total;
  }
  return { complete, total, missing, lines: out };
}

export type MarginRow = {
  label: string | null;
  salePrice: number | null;
  margin: number | null;
  marginPct: number | null;
};

/** One row per price: margin is null when the cost is incomplete or no price is set. */
export function marginRow(label: string | null, salePrice: number | null, cost: FormulaCostDetail): MarginRow {
  if (salePrice == null || !cost.complete) return { label, salePrice, margin: null, marginPct: null };
  const m = computeMargin(cost.total, salePrice);
  return { label, salePrice, margin: m.margin, marginPct: m.marginPct };
}

/** A usable sell price: a finite number above zero. Zero is how an unset price is saved. */
export function usablePrice(value: unknown): number | null {
  return hasCost(value) ? Number(value) : null;
}

export type PriceSource = { label: string | null; price: number | null };

/**
 * The sell prices to show. Active variants with a price get one row each;
 * otherwise the product's own price, or (not yet in Products & BOM) the
 * draft price. Returns [] when no price exists anywhere.
 */
export function sellPrices(input: {
  productPrice: unknown;
  draftPrice: unknown;
  variants: { name: string; sale_price: unknown; is_active?: boolean | null }[];
}): PriceSource[] {
  const priced = input.variants
    .filter((v) => v.is_active !== false && usablePrice(v.sale_price) != null)
    .map((v) => ({ label: v.name, price: usablePrice(v.sale_price) }));
  if (priced.length) return priced;
  const own = usablePrice(input.productPrice) ?? usablePrice(input.draftPrice);
  return own == null ? [] : [{ label: null, price: own }];
}

export const formatMoney = (n: number) =>
  `${n < 0 ? "-" : ""}$${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export function formatMargin(row: MarginRow): string | null {
  if (row.margin == null) return null;
  const pct = row.marginPct == null ? "—" : `${row.marginPct < 0 ? "-" : ""}${Math.abs(row.marginPct).toFixed(1)}%`;
  return `${formatMoney(row.margin)} (${pct})`;
}
