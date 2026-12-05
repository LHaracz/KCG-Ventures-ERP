// @vitest-environment jsdom
// The margin strip on the Formulation tab: the three figures, one row per
// variant, the incomplete state, and the cost breakdown expander.
// Invented data only.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MarginStrip } from "@/components/formulation/MarginStrip";
import { computeFormulaCostDetail } from "@/lib/formulaMargin";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const items = [
  { id: "a", name: "Ingredient A", unit: "g", cost_per_unit: 0.05 },
  { id: "j", name: "Jar A", unit: "each", cost_per_unit: 1.38 },
  { id: "n", name: "Ingredient N", unit: "g", cost_per_unit: 0 },
];
const complete = computeFormulaCostDetail(
  [
    { raw_material_id: "a", qty_per_unit: 50, line_type: "inventory_item" },
    { raw_material_id: "j", qty_per_unit: 1, line_type: "packaging" },
  ],
  items,
); // $3.88
const render = (el: ReturnType<typeof createElement>) => act(() => root.render(el));
const texts = (id: string) => [...host.querySelectorAll(`[data-testid="${id}"]`)].map((e) => e.textContent);

describe("MarginStrip", () => {
  it("shows sell price, total cost and margin", () => {
    render(createElement(MarginStrip, { cost: complete, prices: [{ label: null, price: 10 }] }));
    expect(texts("sell-price")).toEqual(["$10.00"]);
    expect(texts("total-cost")).toEqual(["$3.88"]);
    expect(texts("margin")).toEqual(["$6.12 (61.2%)"]);
    expect(host.textContent).toContain("Excludes labor and shipping.");
  });

  it("one row per variant, negative margins in red, and no price says so", () => {
    render(
      createElement(MarginStrip, {
        cost: complete,
        prices: [
          { label: "Size A", price: 3 },
          { label: "Size B", price: 12 },
        ],
      }),
    );
    expect(texts("margin-row")).toHaveLength(2);
    const margins = [...host.querySelectorAll('[data-testid="margin"]')];
    expect(margins[0].textContent).toBe("-$0.88 (-29.3%)");
    expect(margins[0].className).toContain("text-danger-700");
    render(createElement(MarginStrip, { cost: complete, prices: [] }));
    expect(texts("sell-price")).toEqual(["No sell price set"]);
    expect(texts("margin")).toEqual(["—"]);
  });

  it("incomplete cost names the materials missing a cost and shows no margin", () => {
    const incomplete = computeFormulaCostDetail([{ raw_material_id: "a", qty_per_unit: 5 }, { raw_material_id: "n", qty_per_unit: 2 }], items);
    render(createElement(MarginStrip, { cost: incomplete, prices: [{ label: null, price: 10 }] }));
    expect(texts("total-cost")).toEqual(["Incomplete"]);
    expect(texts("margin")).toEqual(["—"]);
    expect(texts("missing-costs")[0]).toContain("Ingredient N");
  });

  it("the cost breakdown is collapsed by default and lists each line with its share", () => {
    render(createElement(MarginStrip, { cost: complete, prices: [{ label: null, price: 10 }] }));
    expect(host.querySelector('[data-testid="cost-breakdown"]')).toBeNull();
    const btn = [...host.querySelectorAll("button")].find((b) => b.textContent === "Cost breakdown")!;
    expect(btn.getAttribute("aria-expanded")).toBe("false");
    act(() => btn.click());
    const rows = [...host.querySelectorAll('[data-testid="cost-breakdown"] tbody tr')].map((r) => r.textContent);
    expect(rows[0]).toContain("Ingredient A");
    expect(rows[0]).toContain("$2.50");
    expect(rows[0]).toContain("64.4%");
    expect(rows[1]).toContain("Packaging");
    expect(rows[1]).toContain("35.6%");
  });
});
