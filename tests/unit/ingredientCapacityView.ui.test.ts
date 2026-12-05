// @vitest-environment jsdom
// Optimization tab: the Production plan | Ingredient capacity switch (plan
// by default, kept in the address), the By product table (order,
// bottleneck highlight and badge, bar plus number, restock line, shared
// ingredient note), and the ingredient calculator (default amount, results,
// a new amount). Supabase and the address are mocked. Invented data only.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const env = vi.hoisted(() => ({ params: {} as Record<string, string>, setParams: vi.fn() }));
const tables = vi.hoisted(() => ({
  products: [
    { id: "p1", name: "Product A" },
    { id: "p2", name: "Product B" },
    { id: "p3", name: "Product C" },
  ],
  bom_lines: [
    { product: "p1", line_type: "inventory_item", inventory_item: "a", qty_per_unit: 10, unit_label: "g" }, // 100
    { product: "p1", line_type: "inventory_item", inventory_item: "b", qty_per_unit: 10, unit_label: "g" }, // 30
    { product: "p1", line_type: "packaging", inventory_item: "j", qty_per_unit: 1, unit_label: "each" }, // 50
    { product: "p2", line_type: "inventory_item", inventory_item: "a", qty_per_unit: 2.5, unit_label: "g" },
  ],
  inventory_items: [
    { id: "a", name: "Ingredient A", unit: "g", quantity_on_hand: 1000 },
    { id: "b", name: "Ingredient B", unit: "g", quantity_on_hand: 300 },
    { id: "j", name: "Jar A", unit: "each", quantity_on_hand: 50 },
  ],
  optimization_runs: [{ run_at: "2026-12-01T15:00:00Z", results: [{ productId: "p1", dailyDemandRate: 1 }] }],
}));
const fakeSupabase = vi.hoisted(() => ({
  from: (table: string) => {
    const c: Record<string, unknown> = {};
    for (const m of ["select", "eq", "is", "order", "limit", "in", "gte"]) c[m] = () => c;
    const result = () => ({ data: (tables as Record<string, unknown>)[table] ?? [], error: null });
    c.maybeSingle = async () => ({ data: null, error: null });
    c.then = (resolve: (v: unknown) => void) => resolve(result());
    return c;
  },
  auth: { getSession: async () => ({ data: { session: null } }) },
  rpc: vi.fn(async (name: string) =>
    name === "po_lines_for_raw_materials"
      ? {
          data: [
            // 0.2 kg left of Ingredient B: 300 g + 200 g = 500 g → 50 units, so Jar A (50) and B tie.
            { line_id: "l1", po_id: "po1", po_number: "BQ-2026-001", supplier_name: "Vendor One", po_date: "2026-11-02", po_status: "partially_received", raw_material_id: "b", quantity_ordered: 0.5, quantity_received: 0.3, unit: "kg" },
            // Cancelled: ignored.
            { line_id: "l2", po_id: "po2", po_number: "BQ-2026-002", supplier_name: "Vendor One", po_date: "2026-11-03", po_status: "cancelled", raw_material_id: "j", quantity_ordered: 100, quantity_received: 0, unit: "each" },
          ],
          error: null,
        }
      : { data: null, error: { message: "unknown rpc" } },
  ),
}));
const fakeUser = vi.hoisted(() => ({ id: "u1" }));
vi.mock("@/components/InstantProvider", () => ({ useSupabase: () => ({ user: fakeUser, supabase: fakeSupabase, isLoading: false }) }));
vi.mock("@/components/AuthGuard", () => ({ AuthGuard: ({ children }: { children: unknown }) => children }));
vi.mock("@/lib/finishedGoodsInventory", () => ({ preloadInventoryCache: async () => new Map() }));
vi.mock("@/components/growth/useUrlParams", () => ({
  useUrlParams: () => ({
    get: (k: string, d = "") => env.params[k] ?? d,
    set: (patch: Record<string, string | null>) => {
      env.setParams(patch);
      for (const [k, v] of Object.entries(patch)) {
        if (v === null || v === "") delete env.params[k];
        else env.params[k] = v;
      }
    },
    query: "",
  }),
}));

import OptimizationPage from "@/app/production-optimization/client-page";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  env.params = {};
  env.setParams.mockReset();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});
const flush = () => act(async () => new Promise((r) => setTimeout(r, 0)));
const render = async () => {
  await act(async () => root.render(createElement(OptimizationPage)));
  await flush();
  await flush();
};
const radio = (label: string) =>
  [...host.querySelectorAll<HTMLButtonElement>('[data-testid="optimization-view-switch"] [role="radio"]')].find((b) => b.textContent === label)!;
const pick = async (label: string, value: string) => {
  const select = host.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)!;
  await act(async () => {
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
};
const typeInto = async (input: HTMLInputElement, value: string) => {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

describe("Optimization view switch", () => {
  it("defaults to Production plan and keeps the choice in the address", async () => {
    await render();
    expect(radio("Production plan").getAttribute("aria-checked")).toBe("true");
    expect(host.querySelector('[data-testid="capacity-view"]')).toBeNull();
    await act(async () => radio("Ingredient capacity").click());
    expect(env.setParams).toHaveBeenCalledWith({ view: "capacity" });

    // Reload with ?view=capacity: the capacity view comes back.
    act(() => root.unmount());
    root = createRoot(host);
    await render();
    expect(radio("Ingredient capacity").getAttribute("aria-checked")).toBe("true");
    expect(host.querySelector('[data-testid="capacity-view"]')).not.toBeNull();
  });
});

describe("By product", () => {
  it("rows by units possible, bottleneck highlighted with a badge, bar plus number, restock line and shared note", async () => {
    env.params = { view: "capacity" };
    await render();
    await pick("Product", "p1");
    expect(host.querySelector('[data-testid="capacity-summary"]')!.textContent).toContain(
      "Can make up to 30 more units with current stock. Limited by Ingredient B. About 4.3 weeks of cover",
    );
    const rows = [...host.querySelectorAll<HTMLTableRowElement>('[data-testid="capacity-row"]')];
    expect(rows.map((r) => r.cells[0].querySelector("div")!.textContent)).toEqual(["Ingredient B", "Jar A", "Ingredient A"]);
    expect(rows[0].dataset.bottleneck).toBe("true");
    expect(rows[0].className).toContain("bg-amber-50");
    expect(rows[0].querySelector('[data-testid="bottleneck-badge"]')!.textContent).toBe("Bottleneck");
    expect(rows[1].cells[4].textContent).toBe("OK");
    expect(rows[0].cells[1].textContent).toBe("300 g");
    expect(rows[0].cells[2].textContent).toBe("10 g");
    // Bar scaled to the highest value (100), with the number beside it.
    expect(rows[0].querySelector<HTMLElement>('[data-testid="units-bar"]')!.style.width).toBe("30%");
    expect(rows[0].querySelector('[data-testid="units-cell"]')!.textContent).toBe("30");
    expect(rows[2].querySelector<HTMLElement>('[data-testid="units-bar"]')!.style.width).toBe("100%");
    expect(host.querySelector('[data-testid="restock-line"]')!.textContent).toBe(
      "Restock Ingredient B to make more. Next limit: Jar A at 50 units (+20 units).",
    );
    const shared = rows[2].querySelector('[data-testid="shared-note"]')!;
    expect(shared.textContent).toContain("Also used in 1 other product. These numbers assume you make only this product.");
    expect(shared.querySelector("li")!.textContent).toBe("Product B");
    expect(rows[0].querySelector('[data-testid="shared-note"]')).toBeNull();
  });

  it("products without a BOM are disabled in the picker", async () => {
    env.params = { view: "capacity" };
    await render();
    const option = [...host.querySelectorAll<HTMLOptionElement>('select[aria-label="Product"] option')].find((o) => o.value === "p3")!;
    expect(option.disabled).toBe(true);
    expect(option.textContent).toBe("Product C (no BOM)");
  });
});

describe("Ingredient calculator", () => {
  it("defaults the amount to current on hand, lists every product using it, and recalculates for a new amount", async () => {
    env.params = { view: "capacity" };
    await render();
    await pick("Raw material", "a");
    const amount = host.querySelector<HTMLInputElement>('input[aria-label="Amount in g"]')!;
    expect(amount.value).toBe("1000");
    const units = () => [...host.querySelectorAll('[data-testid="calculator-row"]')].map((r) => [r.querySelector("td div")!.textContent, r.querySelector('[data-testid="calculator-units"]')!.textContent]);
    expect(units()).toEqual([
      ["Product B", "400"],
      ["Product A", "100"],
    ]);
    expect(host.textContent).toContain("Other ingredients may limit these numbers.");
    expect(host.querySelectorAll('[data-testid="calculator-row"]')[1].textContent).toContain("Currently limited by Ingredient B.");

    await typeInto(amount, "25");
    expect(units()).toEqual([
      ["Product B", "10"],
      ["Product A", "2"],
    ]);
    await typeInto(amount, "");
    expect(units().map((u) => u[1])).toEqual(["0", "0"]);
    await typeInto(amount, "-3");
    expect(host.textContent).toContain("Enter a number of 0 or more.");

    const reset = [...host.querySelectorAll("button")].find((b) => b.textContent === "Use current on hand")!;
    await act(async () => reset.click());
    expect(amount.value).toBe("1000");
  });
});

describe("Include incoming purchase orders", () => {
  it("is off by default (no PO query); ticking it adds what's left on open POs", async () => {
    fakeSupabase.rpc.mockClear();
    env.params = { view: "capacity" };
    await render();
    const box = host.querySelector<HTMLInputElement>('[data-testid="include-incoming"]')!;
    expect(box.checked).toBe(false);
    expect(host.querySelector("#include-incoming-hint")!.textContent).toBe("Counts remaining quantity on open POs");
    await pick("Product", "p1");
    expect(fakeSupabase.rpc).not.toHaveBeenCalled();
    await act(async () => box.click());
    await flush();
    expect(fakeSupabase.rpc).toHaveBeenCalledWith("po_lines_for_raw_materials");
    expect(host.querySelector('[data-testid="capacity-summary"]')!.textContent).toContain(
      "Can make up to 50 more units with current stock and open purchase orders.",
    );
    await act(async () => box.click());
    expect(host.querySelector('[data-testid="capacity-summary"]')!.textContent).toContain("Can make up to 30 more units with current stock.");
  });
});
