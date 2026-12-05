// @vitest-environment jsdom
// Raw Materials page in the browser: the columns in order, search narrows
// and resets to page 1, 50 per page with controls, the page and search come
// back from the address, the Actions menu (four options, keyboard), the
// adjustment popup (fixed item, live on-hand line, the same writes, the row
// updates), the new-item popup, Edit prefilled, popups surviving tab focus
// events, and full notes in Recent adjustments. Supabase, the address and
// the router are mocked. Invented data only.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const env = vi.hoisted(() => ({
  params: {} as Record<string, string>,
  setParams: vi.fn(),
  push: vi.fn(),
  tables: {} as Record<string, Array<Record<string, unknown>>>,
  writes: [] as Array<{ table: string; op: string; payload?: unknown; eq?: [string, unknown] }>,
}));

function builder(table: string) {
  let op = "select";
  let payload: unknown;
  const b: Record<string, unknown> = {};
  const result = () => {
    if (op === "insert") {
      const row = { id: `new-${env.writes.length}`, ...(payload as object) };
      env.tables[table] = [...(env.tables[table] ?? []), row];
      return { data: row, error: null };
    }
    return { data: env.tables[table] ?? [], error: null };
  };
  b.select = () => b;
  b.order = () => b;
  b.limit = () => b;
  b.single = async () => result();
  b.insert = (p: unknown) => {
    op = "insert";
    payload = p;
    env.writes.push({ table, op, payload: p });
    return b;
  };
  b.update = (p: unknown) => {
    op = "update";
    payload = p;
    return b;
  };
  b.delete = () => {
    op = "delete";
    return b;
  };
  b.eq = (k: string, v: unknown) => {
    env.writes.push({ table, op, payload, eq: [k, v] });
    if (op === "update") env.tables[table] = (env.tables[table] ?? []).map((r) => (r[k] === v ? { ...r, ...(payload as object) } : r));
    return b;
  };
  b.then = (resolve: (v: unknown) => void) => resolve(result());
  return b;
}
const fakeSupabase = { from: (t: string) => builder(t) };
vi.mock("@/components/InstantProvider", () => ({ useSupabase: () => ({ user: { id: "u1" }, supabase: fakeSupabase, isLoading: false }) }));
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
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: env.push }) }));

import RawMaterialsPage from "@/app/inventory/client-page";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;
const items = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    id: `i${i + 1}`,
    name: `Ingredient ${i + 1}`,
    unit: "g",
    cost_per_unit: 0.002381,
    quantity_on_hand: 14902,
    par_level: i === 0 ? 500 : null,
    last_count_date: i === 0 ? "2026-11-01" : null,
  }));
beforeEach(() => {
  window.localStorage.clear();
  env.params = {};
  env.setParams.mockReset();
  env.push.mockReset();
  env.writes = [];
  env.tables = {
    inventory_items: [{ id: "jar10", name: "Jar 10", unit: "pcs", cost_per_unit: 0.3838, quantity_on_hand: 5, par_level: null, last_count_date: null }, ...items(3)],
    inventory_adjustments: [{ id: "a1", inventory_item: "i1", adjustment_type: "usage", quantity_delta: -2, note: "A very long note that must be shown in full without being cut off at all", created_at: "2026-11-20T15:00:00Z" }],
  };
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});
const flush = () => act(async () => new Promise((r) => setTimeout(r, 0)));
const render = async () => {
  await act(async () => root.render(createElement(RawMaterialsPage)));
  await flush();
  await flush();
};
const rerender = async () => {
  act(() => root.unmount());
  root = createRoot(host);
  await render();
};
const names = () => [...host.querySelectorAll('[data-testid="item-row"] td:first-child')].map((td) => td.textContent);
const byText = (re: RegExp, scope: ParentNode = host) => [...scope.querySelectorAll<HTMLElement>("button")].find((b) => re.test(b.textContent ?? ""));
const click = async (el: Element | null | undefined) => {
  expect(el, "element").toBeTruthy();
  await act(async () => (el as HTMLElement).click());
  await flush();
};
const type = async (el: HTMLInputElement | HTMLTextAreaElement, value: string) => {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
};
const openActions = async (name: string) => click(host.querySelector(`[aria-label="Actions for ${name}"]`));

describe("Raw Materials table", () => {
  it("columns in order, formatting, natural sort", async () => {
    await render();
    expect([...host.querySelectorAll('[data-testid="items-table"] th')].map((th) => th.textContent)).toEqual(["Name", "QOH", "Cost per unit", "Par level", "Last count", "Actions"]);
    expect(names()).toEqual(["Ingredient 1", "Ingredient 2", "Ingredient 3", "Jar 10"]);
    const first = [...host.querySelectorAll('[data-testid="item-row"]')[0].querySelectorAll("td")].map((td) => td.textContent);
    expect(first.slice(0, 5)).toEqual(["Ingredient 1", "14,902 g", "0.002381 / g", "500 g", expect.any(String)]);
    expect([...host.querySelectorAll('[data-testid="item-row"]')[1].querySelectorAll("td")][3].textContent).toBe("—");
    expect([...host.querySelectorAll('[data-testid="item-row"]')[1].querySelectorAll("td")][4].textContent).toBe("Never");
    expect([...host.querySelectorAll('[data-testid="item-row"]')[3].querySelectorAll("td")][2].textContent).toBe("0.3838 / pcs");
  });

  it("50 per page with controls; search narrows, resets to page 1; page and search come back from the address", async () => {
    env.tables.inventory_items = items(120);
    env.params = { page: "2" };
    await render();
    expect(host.querySelectorAll('[data-testid="item-row"]')).toHaveLength(50);
    expect(host.querySelector('[data-testid="showing"]')?.textContent).toBe("Showing 51 to 100 of 120");
    expect(names()[0]).toBe("Ingredient 51");
    expect([...host.querySelectorAll('[data-testid="pager"] button')].map((b) => b.textContent)).toEqual(["Previous", "1", "2", "3", "Next"]);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await type(host.querySelector<HTMLInputElement>('input[aria-label="Search raw materials"]')!, "ingredient 11");
    await act(async () => vi.advanceTimersByTime(300));
    expect(env.setParams).toHaveBeenLastCalledWith({ q: "ingredient 11", page: null });
    await rerender(); // the address now has ?q= and no page
    expect(names()).toEqual(["Ingredient 11", "Ingredient 110", "Ingredient 111", "Ingredient 112", "Ingredient 113", "Ingredient 114", "Ingredient 115", "Ingredient 116", "Ingredient 117", "Ingredient 118", "Ingredient 119"]);
    expect(host.querySelector<HTMLInputElement>('input[aria-label="Search raw materials"]')!.value).toBe("ingredient 11");
    expect(host.querySelector('[data-testid="pager"]')).toBeNull();
    env.params = { q: "nothing here" };
    await rerender();
    expect(host.querySelector('[data-testid="no-match"]')?.textContent).toContain("No raw materials match “nothing here”");
  });

  it("the Actions menu has four options, opens with the keyboard and Escape returns focus", async () => {
    await render();
    const button = host.querySelector<HTMLButtonElement>('[aria-label="Actions for Ingredient 1"]')!;
    await click(button);
    const menu = host.querySelector('[role="menu"]')!;
    expect([...menu.querySelectorAll('[role="menuitem"]')].map((m) => m.textContent)).toEqual(["Receive Stock", "Inventory Adjustment", "Edit", "Delete"]);
    expect(menu.querySelectorAll('[role="menuitem"]')[3].className).toContain("text-danger-700");
    await act(async () => menu.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(host.querySelector('[role="menu"]')).toBeNull();
    expect(document.activeElement).toBe(button);
    await openActions("Ingredient 1");
    await click(byText(/^Receive Stock$/));
    expect(env.push).toHaveBeenCalledWith("/compliance/logs/receiving/new?rawMaterialId=i1");
  });

  it("the adjustment popup: fixed item, live on-hand line, the same writes, and the row updates", async () => {
    await render();
    await openActions("Ingredient 1");
    await click(byText(/^Inventory Adjustment$/));
    const form = host.querySelector('[data-testid="adjustment-form"]')!;
    expect(host.textContent).toContain("Inventory adjustment: Ingredient 1");
    expect(form.querySelector("select#adj-type")).toBeTruthy();
    expect(form.querySelectorAll("select")).toHaveLength(1); // no item dropdown
    await type(form.querySelector<HTMLInputElement>("#adj-delta")!, "-15000");
    expect(form.querySelector('[data-testid="onhand-preview"]')?.textContent).toBe("On hand will go from 14,902 to -98 g");
    expect(form.textContent).toContain("below zero");
    await type(form.querySelector<HTMLInputElement>("#adj-delta")!, "98");
    await type(form.querySelector<HTMLTextAreaElement>("#adj-note")!, "Restock");
    await click(byText(/^Save adjustment$/, form));
    expect(env.writes.find((w) => w.table === "inventory_adjustments" && w.op === "insert")?.payload).toMatchObject({ inventory_item: "i1", adjustment_type: "purchase", quantity_delta: 98, note: "Restock", user_id: "u1" });
    expect(env.writes.find((w) => w.table === "inventory_items" && w.op === "update")).toMatchObject({ payload: { quantity_on_hand: 15000 }, eq: ["id", "i1"] });
    expect(host.querySelector('[data-testid="adjustment-form"]')).toBeNull();
    expect([...host.querySelectorAll('[data-testid="item-row"]')[0].querySelectorAll("td")][1].textContent).toBe("15,000 g");
    expect(host.querySelector('[data-testid="adjustments-table"] tbody tr td:nth-child(5)')?.textContent).toBe("Restock");
    expect(host.querySelector('[data-testid="toast"]')?.textContent).toContain("Saved adjustment for Ingredient 1");
  });

  it("a cycle count sets the counted quantity and the Last count date", async () => {
    await render();
    await openActions("Ingredient 2");
    await click(byText(/^Inventory Adjustment$/));
    const form = host.querySelector('[data-testid="adjustment-form"]')!;
    const sel = form.querySelector<HTMLSelectElement>("#adj-type")!;
    await act(async () => {
      sel.value = "cycle_count";
      sel.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await type(form.querySelector<HTMLInputElement>("#adj-counted")!, "100");
    await click(byText(/^Save adjustment$/, form));
    const upd = env.writes.find((w) => w.table === "inventory_items" && w.op === "update")!;
    expect(upd.payload).toMatchObject({ quantity_on_hand: 100, last_count_date: expect.any(String) });
    expect([...host.querySelectorAll('[data-testid="item-row"]')[1].querySelectorAll("td")][4].textContent).not.toBe("Never");
  });

  it("the new-item popup creates an item that appears in the table; Edit opens prefilled", async () => {
    await render();
    await click(byText(/^New Inventory Item$/));
    await type(host.querySelector<HTMLInputElement>("#item-name")!, "Ingredient New");
    await type(host.querySelector<HTMLInputElement>("#item-unit")!, "kg");
    await type(host.querySelector<HTMLInputElement>("#item-cost")!, "2.5");
    await click(byText(/^Save item$/));
    expect(env.writes.find((w) => w.table === "inventory_items" && w.op === "insert")?.payload).toMatchObject({ name: "Ingredient New", unit: "kg", cost_per_unit: 2.5, last_count_date: null, user_id: "u1" });
    expect(names()).toContain("Ingredient New");
    await openActions("Jar 10");
    await click(byText(/^Edit$/));
    expect(host.textContent).toContain("Edit inventory item: Jar 10");
    expect(host.querySelector<HTMLInputElement>("#item-name")!.value).toBe("Jar 10");
    expect(host.querySelector<HTMLInputElement>("#item-unit")!.value).toBe("pcs");
    await type(host.querySelector<HTMLInputElement>("#item-name")!, "Ingredient 1");
    await click(byText(/^Save item$/));
    expect(host.textContent).toContain("An inventory item with this name already exists.");
  });

  it("popups survive tab focus events; Delete asks first", async () => {
    await render();
    await openActions("Ingredient 1");
    await click(byText(/^Inventory Adjustment$/));
    await type(host.querySelector<HTMLInputElement>("#adj-delta")!, "7");
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("focus"));
    });
    await flush();
    expect(host.querySelector<HTMLInputElement>("#adj-delta")!.value).toBe("7");
    await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    expect(host.textContent).toContain("Discard your changes?");
    await click(byText(/^Discard$/));
    expect(host.querySelector('[data-testid="adjustment-form"]')).toBeNull();
    await openActions("Jar 10");
    await click(byText(/^Delete$/));
    expect(host.textContent).toContain("Delete Jar 10?");
    await click([...host.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find((b) => b.textContent === "Delete"));
    expect(names()).not.toContain("Jar 10");
    expect(env.writes.filter((w) => w.op === "delete").map((w) => w.table)).toEqual(["bom_lines", "inventory_adjustments", "inventory_items"]);
  });

  it("Recent adjustments shows the full note", async () => {
    await render();
    expect([...host.querySelectorAll('[data-testid="adjustments-table"] th')].map((t) => t.textContent)).toEqual(["Date and time", "Item", "Type", "Delta", "Note"]);
    expect(host.querySelector('[data-testid="adjustment-note"]')?.textContent).toBe("A very long note that must be shown in full without being cut off at all");
    expect(host.querySelector('[data-testid="adjustment-note"]')?.className).toContain("whitespace-pre-wrap");
  });
});
