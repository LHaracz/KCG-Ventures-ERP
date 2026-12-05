// Margin on the Formulation tab: cost per unit from the formula lines, the
// incomplete state, zero and negative margins, and which sell prices show.
// Invented data only.
import { describe, expect, it } from "vitest";
import {
  computeFormulaCostDetail,
  formatMargin,
  formatMoney,
  marginRow,
  sellPrices,
} from "@/lib/formulaMargin";

const items = [
  { id: "a", name: "Ingredient A", unit: "g", cost_per_unit: 0.05 },
  { id: "b", name: "Ingredient B", unit: "ml", cost_per_unit: 0.1234 },
  { id: "j", name: "Jar A", unit: "each", cost_per_unit: 0.9 },
  { id: "n", name: "Ingredient N", unit: "g", cost_per_unit: 0 },
];

describe("computeFormulaCostDetail", () => {
  it("sums quantity x cost per unit across ingredients and packaging, unrounded", () => {
    const d = computeFormulaCostDetail(
      [
        { raw_material_id: "a", qty_per_unit: 30, line_type: "inventory_item" },
        { raw_material_id: "b", qty_per_unit: 3, line_type: "inventory_item" },
        { raw_material_id: "j", qty_per_unit: 1, line_type: "packaging" },
      ],
      items,
    );
    expect(d.complete).toBe(true);
    expect(d.total).toBeCloseTo(1.5 + 0.3702 + 0.9, 10);
    expect(d.lines.map((l) => l.lineType)).toEqual(["Ingredient", "Ingredient", "Packaging"]);
    expect(d.lines.reduce((s, l) => s + (l.share ?? 0), 0)).toBeCloseTo(1, 10);
    expect(formatMoney(d.total)).toBe("$2.77");
  });

  it("a missing cost (or unknown material) makes the cost incomplete and names it", () => {
    const d = computeFormulaCostDetail(
      [
        { raw_material_id: "a", qty_per_unit: 10 },
        { raw_material_id: "n", qty_per_unit: 5 },
        { raw_material_id: "zz", qty_per_unit: 1 },
      ],
      items,
    );
    expect(d.complete).toBe(false);
    expect(d.missing).toEqual(["Ingredient N", "Unknown material"]);
    expect(d.lines.every((l) => l.share == null)).toBe(true);
    expect(marginRow(null, 10, d).margin).toBeNull();
  });
});

describe("margin rows", () => {
  const cost = computeFormulaCostDetail([{ raw_material_id: "a", qty_per_unit: 77.6 }], items); // $3.88
  it("normal margin as dollars and percent of sell price", () => {
    expect(formatMargin(marginRow(null, 10, cost))).toBe("$6.12 (61.2%)");
  });
  it("zero sell price gives a margin with no percent", () => {
    const r = marginRow(null, 0, cost);
    expect(r.marginPct).toBeNull();
    expect(formatMargin(r)).toBe("-$3.88 (—)");
  });
  it("negative margin keeps the minus sign", () => {
    expect(formatMargin(marginRow(null, 2, cost))).toBe("-$1.88 (-94.0%)");
  });
});

describe("sellPrices", () => {
  it("one row per active priced variant, else the product price, else the draft price, else none", () => {
    const variants = [
      { name: "Size A", sale_price: 8, is_active: true },
      { name: "Size B", sale_price: 12, is_active: true },
      { name: "Size C", sale_price: 20, is_active: false },
    ];
    expect(sellPrices({ productPrice: 9, draftPrice: null, variants })).toEqual([
      { label: "Size A", price: 8 },
      { label: "Size B", price: 12 },
    ]);
    expect(sellPrices({ productPrice: 9, draftPrice: 7, variants: [] })).toEqual([{ label: null, price: 9 }]);
    expect(sellPrices({ productPrice: 0, draftPrice: 7, variants: [] })).toEqual([{ label: null, price: 7 }]);
    expect(sellPrices({ productPrice: null, draftPrice: null, variants: [] })).toEqual([]);
  });
});
