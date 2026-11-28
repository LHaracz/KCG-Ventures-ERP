// @vitest-environment jsdom
// Products & BOM: the business switch (counts, filtering, kept in the
// address), combined with search, the row labels in the All view, an empty
// result with Clear filters, and the selected product (with its Edit form
// and BOM) staying open when a filter hides it. Supabase and the address
// are mocked. Invented data only.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const env = vi.hoisted(() => ({ params: {} as Record<string, string>, setParams: vi.fn() }));
const tables: Record<string, unknown[]> = {
  products: [
    { id: "p1", name: "Product A Rinse", unit: "bottle", is_microgreen: false, microgreen: null },
    { id: "p2", name: "Product B Paste", unit: "tube", is_microgreen: false, microgreen: null },
    { id: "p3", name: "Product C Greens", unit: "box", is_microgreen: true, microgreen: "m1" },
  ],
  microgreens: [{ id: "m1", name: "Microgreen A" }],
};
function chain(table: string) {
  const c: Record<string, unknown> = {};
  for (const m of ["select", "is", "order", "eq", "in"]) c[m] = () => c;
  c.then = (resolve: (v: unknown) => void) => resolve({ data: tables[table] ?? [], error: null });
  return c;
}
const fakeSupabase = { from: chain };
const fakeUser = { id: "u1" };
vi.mock("@/components/InstantProvider", () => ({ useSupabase: () => ({ user: fakeUser, supabase: fakeSupabase, isLoading: false }) }));
vi.mock("@/components/AuthGuard", () => ({ AuthGuard: ({ children }: { children: unknown }) => children }));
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

import ProductsPage from "@/app/products/client-page";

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
  await act(async () => root.render(createElement(ProductsPage)));
  await flush();
  await flush();
};
const rerender = async () => {
  await act(async () => root.render(createElement("div")));
  await render();
};
const listed = () =>
  [...host.querySelectorAll("button")]
    .filter((b) => /^Product /.test(b.querySelector(":scope > div > div")?.textContent ?? ""))
    .map((b) => b.querySelector(":scope > div > div")!.childNodes[0].textContent);
const type = async (el: HTMLInputElement, value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
};
const switchButtons = () => [...host.querySelectorAll('[aria-label="Business"] button')];

describe("Products & BOM filter and search", () => {
  it("the switch shows counts and filters; the choice is kept in the address", async () => {
    await render();
    expect(switchButtons().map((b) => b.textContent)).toEqual(["All (3)", "BotanIQals (2)", "MiniLeaf (1)"]);
    expect(listed()).toEqual(["Product A Rinse", "Product B Paste", "Product C Greens"]);
    expect([...host.querySelectorAll('[data-testid="business-label"]')].map((l) => l.textContent)).toEqual(["BotanIQals", "BotanIQals", "MiniLeaf"]);
    await act(async () => (switchButtons()[2] as HTMLButtonElement).click());
    expect(env.setParams).toHaveBeenCalledWith({ business: "minileaf" });
    await rerender();
    expect(listed()).toEqual(["Product C Greens"]);
    expect(host.querySelector('[data-testid="business-label"]')).toBeNull(); // labels only in the All view
    expect(host.querySelector('[data-testid="product-count"]')?.textContent).toBe("Showing 1 of 3");
  });

  it("search combines with the switch; an empty result offers Clear filters", async () => {
    env.params = { business: "botaniqals" };
    await render();
    await type(host.querySelector<HTMLInputElement>('input[aria-label="Search products"]')!, "paste product");
    expect(listed()).toEqual(["Product B Paste"]);
    await type(host.querySelector<HTMLInputElement>('input[aria-label="Search products"]')!, "greens");
    expect(host.querySelector('[data-testid="no-products-match"]')?.textContent).toContain("No products match.");
    await act(async () => ([...host.querySelectorAll("button")].find((b) => b.textContent === "Clear filters") as HTMLButtonElement).click());
    expect(env.setParams).toHaveBeenLastCalledWith({ business: null });
    expect(host.querySelector<HTMLInputElement>('input[aria-label="Search products"]')!.value).toBe("");
  });

  it("the selected product stays open when a filter hides it", async () => {
    await render();
    const row = [...host.querySelectorAll("button")].find((b) => b.querySelector(":scope > div > div")?.textContent?.startsWith("Product A Rinse"))!;
    await act(async () => row.click());
    await act(async () => ([...row.querySelectorAll("button")].find((b) => b.textContent === "Edit") as HTMLButtonElement).click());
    expect(host.textContent).toContain("Edit product");
    await type(host.querySelector<HTMLInputElement>('input[aria-label="Search products"]')!, "greens");
    expect(listed()).toEqual(["Product C Greens"]);
    expect(host.querySelector('[data-testid="filtered-out-note"]')?.textContent).toBe("This product is not in the current filter.");
    expect(host.textContent).toContain("Edit product");
    expect(host.textContent).not.toContain("Select a product to view and edit its BOM lines.");
  });
});
