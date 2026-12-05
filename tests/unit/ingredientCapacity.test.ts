// Ingredient capacity: units from on hand and quantity per unit, unit
// conversion, bottlenecks (with ties), next limit and gain, unknown data
// marked incomplete (never zero), and the ingredient calculator.
// Invented data only.
import { describe, expect, it } from "vitest";
import {
  convertQty,
  formatUnits,
  ingredientCalculator,
  productCapacity,
  productsUsingIngredient,
  unitsFromIngredient,
  weeksOfCover,
  type CapacityBomLine,
  type CapacityItem,
} from "@/lib/ingredientCapacity";

const items: CapacityItem[] = [
  { id: "a", name: "Ingredient A", unit: "g", quantity_on_hand: 1000 },
  { id: "b", name: "Ingredient B", unit: "g", quantity_on_hand: 300 },
  { id: "c", name: "Ingredient C", unit: "kg", quantity_on_hand: 2 },
  { id: "j", name: "Jar A", unit: "each", quantity_on_hand: 50 },
  { id: "n", name: "Ingredient N", unit: "g", quantity_on_hand: null },
];
const byId = new Map(items.map((i) => [i.id, i]));
const line = (product: string, item: string, qty: number | null, unit_label?: string, line_type = "inventory_item"): CapacityBomLine => ({
  product,
  line_type,
  inventory_item: item,
  qty_per_unit: qty,
  unit_label,
});

describe("unitsFromIngredient", () => {
  it("exact multiples, remainders and decimals", () => {
    expect(unitsFromIngredient(100, 10)).toEqual({ status: "ok", units: 10 });
    expect(unitsFromIngredient(105, 10)).toEqual({ status: "ok", units: 10 });
    expect(unitsFromIngredient(0.3, 0.1)).toEqual({ status: "ok", units: 3 }); // not 2 from floating point
    expect(unitsFromIngredient(7.5, 2.5)).toEqual({ status: "ok", units: 3 });
  });
  it("zero or blank quantity is not limiting; zero on hand makes 0; no stock record is unknown", () => {
    expect(unitsFromIngredient(100, 0)).toEqual({ status: "not_limiting" });
    expect(unitsFromIngredient(100, null)).toEqual({ status: "not_limiting" });
    expect(unitsFromIngredient(0, 5)).toEqual({ status: "ok", units: 0 });
    expect(unitsFromIngredient(null, 5)).toEqual({ status: "unknown", reason: "no_stock" });
  });
});

describe("unit conversion", () => {
  it("converts between mass units and refuses other differences", () => {
    expect(convertQty(1, "kg", "g")).toBeCloseTo(1000, 9);
    expect(convertQty(16, "oz", "lb")).toBeCloseTo(1, 9);
    expect(convertQty(5, "G", "g")).toBe(5);
    expect(convertQty(5, "", "g")).toBe(5);
    expect(convertQty(5, "ml", "g")).toBeNull();
  });
  it("a BOM line in grams against stock in kilograms", () => {
    const cap = productCapacity("p", [line("p", "c", 250, "g")], byId);
    expect(cap.maxUnits).toBe(8); // 2 kg / 0.25 kg
    expect(cap.rows[0].perUnit).toBeCloseTo(0.25, 9);
  });
});

describe("productCapacity", () => {
  const bom = [
    line("p1", "a", 10), // 100 units
    line("p1", "b", 10), // 30 units
    line("p1", "j", 1, undefined, "packaging"), // 50 units
    line("p1", "x", 0), // ignored (no item, zero)
    { product: "p1", line_type: "raw_microgreen", inventory_item: null, qty_per_unit: 4 },
  ];
  it("bottleneck, sort order, next limit and gain; packaging counts", () => {
    const cap = productCapacity("p1", bom, byId);
    expect(cap.rows.map((r) => r.name)).toEqual(["Ingredient B", "Jar A", "Ingredient A", "Unknown raw material"]);
    expect(cap.maxUnits).toBe(30);
    expect(cap.bottlenecks.map((r) => r.name)).toEqual(["Ingredient B"]);
    expect(cap.nextLimit).toMatchObject({ units: 50 });
    expect(cap.nextLimit!.rows.map((r) => r.name)).toEqual(["Jar A"]);
    expect(cap.gain).toBe(20);
    expect(cap.incomplete).toBe(false); // the zero-quantity line is listed as not limiting, not unknown
    expect(cap.rows[3].result).toEqual({ status: "not_limiting" });
  });
  it("ties: every tied ingredient is a bottleneck, the next limit skips them", () => {
    const cap = productCapacity("p2", [line("p2", "a", 20), line("p2", "j", 1), line("p2", "b", 3)], byId);
    expect(cap.maxUnits).toBe(50);
    expect(cap.bottlenecks.map((r) => r.name).sort()).toEqual(["Ingredient A", "Jar A"]);
    expect(cap.nextLimit).toMatchObject({ units: 100 });
    expect(cap.gain).toBe(50);
  });
  it("lines for the same ingredient are added", () => {
    const cap = productCapacity("p3", [line("p3", "a", 10), line("p3", "a", 15)], byId);
    expect(cap.rows).toHaveLength(1);
    expect(cap.maxUnits).toBe(40);
    expect(cap.nextLimit).toBeNull();
  });
  it("missing stock and unit mismatches are unknown and mark the maximum incomplete, never zero", () => {
    const cap = productCapacity("p4", [line("p4", "a", 10), line("p4", "n", 1), line("p4", "j", 1, "box")], byId);
    expect(cap.maxUnits).toBe(100);
    expect(cap.incomplete).toBe(true);
    const n = cap.rows.find((r) => r.itemId === "n")!;
    const j = cap.rows.find((r) => r.itemId === "j")!;
    expect(n.result).toEqual({ status: "unknown", reason: "no_stock" });
    expect(j.result).toEqual({ status: "unknown", reason: "unit_mismatch" });
    expect(cap.bottlenecks.map((r) => r.itemId)).toEqual(["a"]);
  });
  it("an empty BOM has no maximum", () => {
    const cap = productCapacity("none", bom, byId);
    expect(cap).toMatchObject({ hasBom: false, maxUnits: null, bottlenecks: [], nextLimit: null });
  });
});

describe("ingredientCalculator", () => {
  const products = [
    { id: "p1", name: "Product A" },
    { id: "p2", name: "Product B" },
    { id: "p3", name: "Product C" },
  ];
  const bom = [
    line("p1", "a", 10),
    line("p1", "b", 100), // p1's bottleneck is B (3 units)
    line("p2", "a", 2.5),
    line("p3", "b", 1),
  ];
  it("units per product for an amount, sorted most first, with each product's other bottleneck", () => {
    const rows = ingredientCalculator("a", 1000, bom, byId, products);
    expect(rows.map((r) => [r.product.name, r.result])).toEqual([
      ["Product B", { status: "ok", units: 400 }],
      ["Product A", { status: "ok", units: 100 }],
    ]);
    expect(rows[1].otherBottlenecks).toEqual(["Ingredient B"]);
    expect(rows[0].otherBottlenecks).toEqual([]);
    expect(rows[0].perUnit).toBe(2.5);
  });
  it("blank or zero amount gives 0 for every product", () => {
    for (const amt of [null, 0]) {
      expect(ingredientCalculator("a", amt, bom, byId, products).map((r) => r.result)).toEqual([
        { status: "ok", units: 0 },
        { status: "ok", units: 0 },
      ]);
    }
  });
  it("large numbers stay exact and format with separators", () => {
    const [top] = ingredientCalculator("a", 123_456_789, bom, byId, products);
    expect(top.result).toEqual({ status: "ok", units: 49_382_715 });
    expect(formatUnits(49_382_715)).toBe("49,382,715");
  });
  it("shared ingredients and weeks of cover", () => {
    expect(productsUsingIngredient("b", bom, products, "p1").map((p) => p.name)).toEqual(["Product C"]);
    expect(weeksOfCover(70, 2)).toBe(5);
    expect(weeksOfCover(70, 0)).toBeNull();
  });
});
