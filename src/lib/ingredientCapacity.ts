/**
 * Ingredient capacity: how many more units of a product each raw material
 * allows with current stock, which ingredient is the bottleneck, and how
 * many units any amount of an ingredient can make. Pure and read-only.
 *
 * Numbers assume the product is made alone (no stock is reserved for other
 * products or for the production plan).
 *
 * Units: Products & BOM requires a BOM line's unit to match its raw
 * material's unit, so quantities are normally already in the raw
 * material's unit. Older lines with a different mass unit (g, kg, oz, lb)
 * are converted; any other difference is "unit mismatch" (unknown), never
 * guessed. Missing stock is "unknown", never zero or infinite.
 */
import { convertGramsTo, isMassUnit } from "@/lib/massUnits";

export type CapacityItem = {
  id: string;
  name: string;
  unit: string | null;
  quantity_on_hand: number | null;
};

export type CapacityBomLine = {
  product: string;
  line_type: string;
  inventory_item: string | null;
  qty_per_unit: number | string | null;
  unit_label?: string | null;
};

export type CapacityProduct = { id: string; name: string };

export type UnknownReason = "no_stock" | "unit_mismatch";

export type UnitsResult =
  | { status: "ok"; units: number }
  | { status: "not_limiting" }
  | { status: "unknown"; reason: UnknownReason };

const EPS = 1e-9;
const norm = (u: string | null | undefined) => (u ?? "").trim().toLowerCase();
const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/**
 * Converts a quantity from one unit to another. Same unit (or no unit
 * given) needs no conversion; mass units convert between each other.
 * Returns null when the units can't be converted.
 */
export function convertQty(qty: number, from: string | null | undefined, to: string | null | undefined): number | null {
  const f = norm(from);
  const t = norm(to);
  if (!f || !t || f === t) return qty;
  if (isMassUnit(f) && isMassUnit(t)) {
    const grams = qty / convertGramsTo(f, 1);
    return convertGramsTo(t, grams);
  }
  return null;
}

/** floor(on hand / quantity per unit), both in the same unit. Zero or blank quantity is not limiting. */
export function unitsFromIngredient(onHand: number | null | undefined, qtyPerUnit: number | null | undefined): UnitsResult {
  const q = num(qtyPerUnit);
  if (q == null || q <= 0) return { status: "not_limiting" };
  const h = num(onHand);
  if (h == null) return { status: "unknown", reason: "no_stock" };
  if (h <= 0) return { status: "ok", units: 0 };
  return { status: "ok", units: Math.floor(h / q + EPS) };
}

export type IngredientRow = {
  itemId: string;
  name: string;
  unit: string;
  onHand: number | null;
  /** Quantity per finished unit, in the raw material's unit (lines for the same item are added). */
  perUnit: number | null;
  /** The BOM line's own unit when it differs and couldn't be converted. */
  bomUnit: string | null;
  lineTypes: string[];
  result: UnitsResult;
};

export type ProductCapacity = {
  productId: string;
  hasBom: boolean;
  /** Sorted by units possible ascending; not-limiting and unknown rows last. */
  rows: IngredientRow[];
  /** Lowest units possible among known ingredients; null when none are known. */
  maxUnits: number | null;
  /** True when any ingredient is unknown: the real maximum may be lower. */
  incomplete: boolean;
  bottlenecks: IngredientRow[];
  /** If the bottleneck were unlimited: the next ingredient(s) and the units they allow. */
  nextLimit: { rows: IngredientRow[]; units: number } | null;
  /** nextLimit.units − maxUnits. */
  gain: number | null;
};

/** Raw-material BOM lines (ingredients and packaging) for one product, like the optimizer uses. */
export function materialLines(productId: string, bomLines: CapacityBomLine[]): CapacityBomLine[] {
  return bomLines.filter(
    (b) => b.product === productId && (b.line_type === "inventory_item" || b.line_type === "packaging") && !!b.inventory_item,
  );
}

function ingredientRows(productId: string, bomLines: CapacityBomLine[], itemsById: Map<string, CapacityItem>): IngredientRow[] {
  const byItem = new Map<string, CapacityBomLine[]>();
  for (const l of materialLines(productId, bomLines)) {
    const id = l.inventory_item as string;
    byItem.set(id, [...(byItem.get(id) ?? []), l]);
  }
  const rows: IngredientRow[] = [];
  for (const [itemId, lines] of byItem) {
    const item = itemsById.get(itemId);
    const unit = item?.unit ?? lines[0].unit_label ?? "";
    let perUnit = 0;
    let mismatch: string | null = null;
    for (const l of lines) {
      const q = num(l.qty_per_unit);
      if (q == null || q <= 0) continue;
      const converted = convertQty(q, l.unit_label, item?.unit);
      if (converted == null) mismatch = l.unit_label ?? "";
      else perUnit += converted;
    }
    let result: UnitsResult;
    if (mismatch != null) result = { status: "unknown", reason: "unit_mismatch" };
    else if (perUnit <= 0) result = { status: "not_limiting" };
    else if (!item) result = { status: "unknown", reason: "no_stock" };
    else result = unitsFromIngredient(item.quantity_on_hand, perUnit);
    rows.push({
      itemId,
      name: item?.name ?? "Unknown raw material",
      unit,
      onHand: item ? num(item.quantity_on_hand) : null,
      perUnit: mismatch != null ? null : perUnit,
      bomUnit: mismatch,
      lineTypes: Array.from(new Set(lines.map((l) => l.line_type))),
      result,
    });
  }
  return rows;
}

const rank = (r: IngredientRow) => (r.result.status === "ok" ? 0 : r.result.status === "unknown" ? 1 : 2);

export function productCapacity(
  productId: string,
  bomLines: CapacityBomLine[],
  itemsById: Map<string, CapacityItem>,
): ProductCapacity {
  const rows = ingredientRows(productId, bomLines, itemsById).sort((a, b) => {
    const r = rank(a) - rank(b);
    if (r !== 0) return r;
    if (a.result.status === "ok" && b.result.status === "ok") return a.result.units - b.result.units || a.name.localeCompare(b.name);
    return a.name.localeCompare(b.name);
  });
  const known = rows.filter((r): r is IngredientRow & { result: { status: "ok"; units: number } } => r.result.status === "ok");
  const incomplete = rows.some((r) => r.result.status === "unknown");
  if (!known.length) {
    return { productId, hasBom: rows.length > 0, rows, maxUnits: null, incomplete, bottlenecks: [], nextLimit: null, gain: null };
  }
  const maxUnits = known[0].result.units;
  const bottlenecks = known.filter((r) => r.result.units === maxUnits);
  const rest = known.filter((r) => r.result.units > maxUnits);
  const nextUnits = rest.length ? rest[0].result.units : null;
  const nextLimit = nextUnits == null ? null : { rows: rest.filter((r) => r.result.units === nextUnits), units: nextUnits };
  return {
    productId,
    hasBom: true,
    rows,
    maxUnits,
    incomplete,
    bottlenecks,
    nextLimit,
    gain: nextLimit ? nextLimit.units - maxUnits : null,
  };
}

/** Products (other than `excludeProductId`) whose BOM uses the raw material. */
export function productsUsingIngredient(
  itemId: string,
  bomLines: CapacityBomLine[],
  products: CapacityProduct[],
  excludeProductId?: string,
): CapacityProduct[] {
  const ids = new Set(
    bomLines
      .filter((b) => b.inventory_item === itemId && (b.line_type === "inventory_item" || b.line_type === "packaging"))
      .map((b) => b.product),
  );
  return products.filter((p) => ids.has(p.id) && p.id !== excludeProductId).sort((a, b) => a.name.localeCompare(b.name));
}

export type CalculatorRow = {
  product: CapacityProduct;
  /** Amount per finished unit, in the raw material's unit; null when the unit can't be converted. */
  perUnit: number | null;
  result: UnitsResult;
  /** The product's own current bottleneck(s), when they are other ingredients. */
  otherBottlenecks: string[];
};

/** For an amount of one raw material: how many units of each product that uses it the amount can make. */
export function ingredientCalculator(
  itemId: string,
  amount: number | null | undefined,
  bomLines: CapacityBomLine[],
  itemsById: Map<string, CapacityItem>,
  products: CapacityProduct[],
): CalculatorRow[] {
  const amt = num(amount);
  const out: CalculatorRow[] = [];
  for (const product of productsUsingIngredient(itemId, bomLines, products)) {
    const cap = productCapacity(product.id, bomLines, itemsById);
    const row = cap.rows.find((r) => r.itemId === itemId);
    if (!row) continue;
    let result: UnitsResult;
    if (row.result.status === "unknown" && row.result.reason === "unit_mismatch") result = row.result;
    else if (row.perUnit == null || row.perUnit <= 0) result = { status: "not_limiting" };
    else result = amt == null || amt <= 0 ? { status: "ok", units: 0 } : unitsFromIngredient(amt, row.perUnit);
    const otherBottlenecks = cap.bottlenecks.some((b) => b.itemId === itemId) ? [] : cap.bottlenecks.map((b) => b.name);
    out.push({ product, perUnit: row.perUnit, result, otherBottlenecks });
  }
  const units = (r: CalculatorRow) => (r.result.status === "ok" ? r.result.units : -1);
  return out.sort((a, b) => units(b) - units(a) || a.product.name.localeCompare(b.product.name));
}

/** Whole units with thousands separators. */
export const formatUnits = (n: number) => Math.floor(n).toLocaleString("en-US");

/** A quantity as entered or stored, with separators, up to 4 decimals. */
export const formatQty = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 4 });

/** Weeks of cover from a daily demand rate; null when there is no demand figure. */
export function weeksOfCover(units: number | null, dailyDemandRate: number | null | undefined): number | null {
  if (units == null || !dailyDemandRate || dailyDemandRate <= 0) return null;
  return units / (dailyDemandRate * 7);
}
