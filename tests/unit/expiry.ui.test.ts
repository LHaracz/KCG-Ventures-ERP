// @vitest-environment jsdom
// Expiry in the browser: the Alerts page Expiry section (bands, days left,
// lots vs batches by feature, Mark used up with a required note), the
// Receiving Log entry's lot panel (Add expiry, status, History), the batch
// "Exp Mon YYYY" / "Expired" label, the Ingredient lots used section
// (oldest active lot prefilled, Skip = Lot not recorded), and the Alerts
// badge's accessible name. Supabase and access are mocked. Invented data only.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { nyToday } from "@/lib/nyTime";

const env = vi.hoisted(() => ({
  features: new Set<string>(),
  rpc: vi.fn(),
  tables: {} as Record<string, Array<Record<string, unknown>>>,
  queries: [] as Array<{ table: string; filters: string[] }>,
}));
const addDays = (n: number) => {
  const [y, m, d] = nyToday().split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d) + n * 86_400_000).toISOString().slice(0, 10);
};
const fakeSupabase = vi.hoisted(() => ({
  rpc: (...args: unknown[]) => env.rpc(...args),
  from: (table: string) => {
    const filters: Array<(r: Record<string, unknown>) => boolean> = [];
    const q = { table, filters: [] as string[] };
    env.queries.push(q);
    const c: Record<string, unknown> = {};
    c.select = () => c;
    c.order = () => c;
    c.limit = () => c;
    c.eq = (k: string, v: unknown) => (q.filters.push(`eq:${k}`), filters.push((r) => r[k] === v), c);
    c.in = (k: string, v: unknown[]) => (filters.push((r) => v.includes(r[k])), c);
    c.not = (k: string) => (filters.push((r) => r[k] != null), c);
    c.lte = (k: string, v: string) => (filters.push((r) => String(r[k]) <= v), c);
    c.gt = (k: string, v: number) => (filters.push((r) => Number(r[k]) > v), c);
    c.then = (res: (v: unknown) => void) => res({ data: (env.tables[table] ?? []).filter((r) => filters.every((f) => f(r))), error: null });
    return c;
  },
}));
const fakeUser = vi.hoisted(() => ({ id: "u1" }));
vi.mock("@/components/InstantProvider", () => ({ useSupabase: () => ({ user: fakeUser, supabase: fakeSupabase, isLoading: false }) }));
vi.mock("@/components/access/AccessProvider", () => ({
  useAccess: () => ({ has: (k: string) => env.features.has(k), hasAny: (ks: readonly string[]) => ks.some((k) => env.features.has(k)), loading: false, me: null }),
}));

import { ExpirySection } from "@/components/alerts/ExpirySection";
import { LotStatusPanel } from "@/components/lots/LotStatusPanel";
import { BatchExpTag } from "@/components/batches/BatchExpTag";
import { IngredientLotsUsed, type LotRowInput } from "@/components/production/IngredientLotsUsed";
import { badgeAccessibleName } from "@/lib/navBadges";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  env.features = new Set();
  env.rpc = vi.fn(async () => ({ data: { event_id: "e1" }, error: null }));
  env.queries = [];
  env.tables = {
    ingredient_lot_current: [
      { lot_id: "l1", internal_lot_id: "RM-20260101-001", supplier_lot_number: null, material_name: "Ingredient A", expiration_date: addDays(-3), status: "active" },
      { lot_id: "l2", internal_lot_id: "RM-20260101-002", supplier_lot_number: "S-22", material_name: "Ingredient B", expiration_date: addDays(30), status: "active" },
      { lot_id: "l3", internal_lot_id: "RM-20260101-003", supplier_lot_number: null, material_name: "Ingredient C", expiration_date: addDays(10), status: "used_up" },
      { lot_id: "l4", internal_lot_id: "RM-20260101-004", supplier_lot_number: null, material_name: "Ingredient D", expiration_date: addDays(200), status: "active" },
    ],
    finished_goods_batches: [
      { id: "b1", batch_code: "000041", expiration_date: addDays(5), remaining_qty: 12, products: { name: "Test Rinse" } },
      { id: "b2", batch_code: "000042", expiration_date: addDays(5), remaining_qty: 0, products: { name: "Test Rinse" } },
    ],
  };
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});
const flush = () => act(async () => new Promise((r) => setTimeout(r, 0)));
const mount = async (el: ReturnType<typeof createElement>) => {
  await act(async () => root.render(el));
  for (let i = 0; i < 3; i++) await flush();
};
const rows = (sel: string) => [...host.querySelectorAll(`${sel} [data-testid="expiry-row"]`)].map((r) => [...r.querySelectorAll("td")].map((td) => td.textContent));
const byText = (re: RegExp) => [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => re.test(b.textContent ?? ""));
const setValue = async (el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) => {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  });
  await flush();
};

describe("Alerts Expiry section", () => {
  it("Logs holders see lots in two bands with days left; used-up and far-off lots are left out; batches need Finished Products", async () => {
    env.features = new Set(["compliance.logs"]);
    await mount(createElement(ExpirySection));
    expect(rows('[data-testid="expiry-band-expired"]')).toEqual([["Ingredient A", "Lot RM-20260101-001 · No lot number", expect.any(String), "Expired 3 days ago", "—", "Mark used upMark discarded"]]);
    expect(rows('[data-testid="expiry-band-expiring"]').map((r) => [r[0], r[3]])).toEqual([["Ingredient B", "30 days left"]]);
    expect(host.textContent).toContain("Expiring within 90 days");
    expect(env.queries.some((q) => q.table === "finished_goods_batches")).toBe(false);
  });

  it("Finished Products holders see batches with stock left and no lot actions", async () => {
    env.features = new Set(["inventory.finished_products"]);
    await mount(createElement(ExpirySection));
    expect(rows('[data-testid="expiry-band-expiring"]')).toEqual([["Test Rinse", "Batch 000041", expect.any(String), "5 days left", "12", "Open batches"]]);
    expect(env.queries.some((q) => q.table === "ingredient_lot_current")).toBe(false);
  });

  it("hidden without the features", async () => {
    env.features = new Set(["fulfillment.orders"]);
    await mount(createElement(ExpirySection));
    expect(host.querySelector('[data-testid="expiry-section"]')).toBeNull();
    expect(env.queries).toEqual([]);
  });

  it("Mark used up needs a note and records a status event (no other writes)", async () => {
    env.features = new Set(["inventory.raw_materials"]);
    await mount(createElement(ExpirySection));
    await act(async () => byText(/^Mark used up$/)!.click());
    const dialog = host.querySelector('[role="dialog"]')!;
    await act(async () => [...dialog.querySelectorAll("button")].find((b) => b.textContent === "Save")!.click());
    expect(dialog.querySelector('[role="alert"]')!.textContent).toBe("Add a note explaining the status change.");
    expect(env.rpc).not.toHaveBeenCalled();
    await setValue(dialog.querySelector("textarea")!, "Last bag used");
    await act(async () => [...dialog.querySelectorAll("button")].find((b) => b.textContent === "Save")!.click());
    await flush();
    expect(env.rpc).toHaveBeenCalledWith("record_lot_event", { p_lot_id: "l1", p_event_type: "status_changed", p_value: "used_up", p_note: "Last bag used" });
  });

  it("the badge's accessible name lists the parts", () => {
    expect(badgeAccessibleName("Alerts", ["reorder", "expiry"], { reorder: 4, expiry: 2 })).toBe("Alerts, 4 to reorder, 2 expired or expiring");
    expect(badgeAccessibleName("Alerts", ["reorder", "expiry"], { reorder: 0, expiry: 2 })).toBe("Alerts, 2 expired or expiring");
  });
});

describe("Receiving Log lot panel", () => {
  beforeEach(() => {
    env.tables.ingredient_lot_current = [
      { lot_id: "l9", internal_lot_id: "RM-20261001-009", supplier_lot_number: null, expiration_date: null, retest_date: null, status: "active", status_note: null, event_count: 1 },
    ];
    env.tables.ingredient_lot_events = [
      { id: "e1", receiving_log_id: "l9", event_type: "retest_set", expiration_date: null, retest_date: "2027-01-15", status: null, note: null, created_by_name: "Test Person", created_at: "2026-11-20T15:00:00Z" },
    ];
  });

  it("a receipt without an expiry offers Add expiry (no note needed) and shows the History", async () => {
    await mount(createElement(LotStatusPanel, { supabase: fakeSupabase, internalLotId: "RM-20261001-009", canEdit: true }));
    expect(host.querySelector('[data-testid="lot-expiry"]')!.textContent).toBe("None");
    expect(host.textContent).toContain("No lot number");
    await act(async () => byText(/^History \(1\)$/)!.click());
    expect(host.querySelector('[data-testid="lot-history"]')!.textContent).toContain("Retest date set to");
    await act(async () => byText(/^Add expiry$/)!.click());
    const dialog = host.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain("Note (optional)");
    await setValue(dialog.querySelector<HTMLInputElement>('input[type="date"]')!, "2027-05-01");
    await act(async () => [...dialog.querySelectorAll("button")].find((b) => b.textContent === "Save")!.click());
    await flush();
    expect(env.rpc).toHaveBeenCalledWith("record_lot_event", { p_lot_id: "l9", p_event_type: "expiry_set", p_value: "2027-05-01", p_note: null });
  });

  it("without the receiving feature it is read-only", async () => {
    await mount(createElement(LotStatusPanel, { supabase: fakeSupabase, internalLotId: "RM-20261001-009", canEdit: false }));
    expect(byText(/Add expiry|Mark used up/)).toBeUndefined();
  });
});

describe("batch expiry label", () => {
  it("shows Exp Mon YYYY, with Expired once past, nothing without a date", async () => {
    await mount(
      createElement(
        "div",
        null,
        createElement(BatchExpTag, { key: "a", date: "2027-03-31", today: "2026-12-05" }),
        createElement(BatchExpTag, { key: "b", date: "2026-12-04", today: "2026-12-05" }),
        createElement(BatchExpTag, { key: "c", date: null, today: "2026-12-05" }),
      ),
    );
    expect([...host.querySelectorAll('[data-testid="batch-exp"]')].map((e) => e.textContent)).toEqual(["Exp Mar 2027", "Exp Dec 2026Expired"]);
  });
});

describe("Ingredient lots used", () => {
  beforeEach(() => {
    env.tables.ingredient_lot_current = [
      { lot_id: "new", internal_lot_id: "RM-20261101-001", supplier_lot_number: "S-2", raw_material_id: "mA", received_at: "2026-11-01T15:00:00Z", expiration_date: null, status: "active" },
      { lot_id: "old", internal_lot_id: "RM-20261001-001", supplier_lot_number: null, raw_material_id: "mA", received_at: "2026-10-01T15:00:00Z", expiration_date: "2027-01-01", status: "active" },
    ].sort((a, b) => a.received_at.localeCompare(b.received_at));
  });

  it("prefills the oldest active lot per BOM ingredient; Skip records Lot not recorded", async () => {
    const changes: Array<[LotRowInput[], string | null]> = [];
    const lines = [{ productId: "p1", productName: "Test Rinse" }];
    const bom = [
      { product: "p1", inventory_item: "mA" },
      { product: "p1", inventory_item: "mB" },
      { product: "p2", inventory_item: "mC" },
    ];
    const items = [
      { id: "mA", name: "Ingredient A", unit: "g" },
      { id: "mB", name: "Ingredient B", unit: "g" },
    ];
    const onChange = (rows: LotRowInput[], error: string | null) => changes.push([rows, error]);
    await mount(createElement(IngredientLotsUsed, { supabase: fakeSupabase, lines, bomLines: bom, items, onChange }));
    const rowA = host.querySelector('[data-testid="lot-row-Test Rinse-Ingredient A"]')!;
    expect(rowA.querySelector("select")!.value).toBe("old");
    expect([...rowA.querySelectorAll("option")].map((o) => o.textContent)).toEqual([
      expect.stringContaining("RM-20261001-001 (no lot number)"),
      expect.stringContaining("RM-20261101-001 (supplier lot S-2)"),
      "Skip, lot not recorded",
    ]);
    // Ingredient B has no active lots: Skip is the only choice, shown as Lot not recorded.
    expect(host.querySelector('[data-testid="lot-row-Test Rinse-Ingredient B"]')!.textContent).toContain("Lot not recorded");
    expect(changes.at(-1)).toEqual([
      [
        { product_id: "p1", raw_material_id: "mA", lot_id: "old", quantity_used: null },
        { product_id: "p1", raw_material_id: "mB", lot_id: null, quantity_used: null },
      ],
      null,
    ]);
    await setValue(rowA.querySelector<HTMLInputElement>('input[type="number"]')!, "-1");
    expect(changes.at(-1)![1]).toBe("Quantity used must be a number, 0 or more.");
    await setValue(rowA.querySelector<HTMLInputElement>('input[type="number"]')!, "12.5");
    await setValue(rowA.querySelector("select")!, "");
    expect(changes.at(-1)).toEqual([
      [
        { product_id: "p1", raw_material_id: "mA", lot_id: null, quantity_used: 12.5 },
        { product_id: "p1", raw_material_id: "mB", lot_id: null, quantity_used: null },
      ],
      null,
    ]);
  });
});
