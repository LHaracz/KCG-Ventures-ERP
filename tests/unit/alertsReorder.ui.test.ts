// @vitest-environment jsdom
// The Alerts page: the computed Reorder section (columns, order by shortfall
// relative to par, lead time only when recorded, Open link), hidden without
// Raw Materials or Procurement, existing stored notifications still listed
// as before, and nothing written to notifications on load. Supabase and
// access are mocked. Invented data only.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const env = vi.hoisted(() => ({
  features: new Set<string>(),
  writes: [] as string[],
  rpcCalls: [] as string[],
  leadTime: null as number | null,
}));
const fakeSupabase = vi.hoisted(() => ({
  from: (table: string) => {
    const c: Record<string, unknown> = {};
    for (const m of ["select", "eq", "order", "limit"]) c[m] = () => c;
    for (const m of ["insert", "update", "upsert", "delete"])
      c[m] = () => {
        env.writes.push(`${m}:${table}`);
        return c;
      };
    c.then = (resolve: (v: unknown) => void) =>
      resolve({
        data:
          table === "notifications"
            ? [{ id: "n1", user_id: "u1", type: "digest", title: "Low-stock digest", body: "Stored alert body", read_at: null, created_at: "2026-11-20T15:00:00Z" }]
            : [],
        error: null,
      });
    return c;
  },
  rpc: async (name: string) => {
    env.rpcCalls.push(name);
    if (name === "raw_materials_par_status")
      return {
        data: [
          { id: "m1", name: "Ingredient A", unit: "g", quantity_on_hand: 100, par_level: 500, preferred_supplier: "Supplier One", lead_time_days: env.leadTime },
          { id: "m3", name: "Ingredient C", unit: "pcs", quantity_on_hand: 0, par_level: 10, preferred_supplier: null, lead_time_days: null },
          { id: "m2", name: "Ingredient B", unit: "g", quantity_on_hand: 100, par_level: 300, preferred_supplier: null, lead_time_days: null },
        ],
        error: null,
      };
    if (name === "po_lines_for_raw_materials")
      return {
        data: [
          { line_id: "l1", po_id: "po1", po_number: "BQ-2026-001", supplier_name: "Vendor One", po_date: "2026-11-02", po_status: "partially_received", raw_material_id: "m1", quantity_ordered: 0.5, quantity_received: 0.25, unit: "kg" },
          { line_id: "l2", po_id: "po2", po_number: "BQ-2026-002", supplier_name: "Vendor One", po_date: "2026-11-03", po_status: "open", raw_material_id: "m2", quantity_ordered: 1, quantity_received: 0, unit: "kg" },
        ],
        error: null,
      };
    return { data: null, error: { message: "unknown rpc" } };
  },
}));
const fakeUser = vi.hoisted(() => ({ id: "u1" }));
vi.mock("@/components/InstantProvider", () => ({ useSupabase: () => ({ user: fakeUser, supabase: fakeSupabase, isLoading: false }) }));
vi.mock("@/components/AuthGuard", () => ({ AuthGuard: ({ children }: { children: unknown }) => children }));
vi.mock("@/components/access/AccessProvider", () => ({
  useAccess: () => ({
    has: (k: string) => env.features.has(k),
    hasAny: (ks: readonly string[]) => ks.some((k) => env.features.has(k)),
    loading: false,
  }),
}));

import NotificationsPage from "@/app/notifications/client-page";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;
const refreshes: Event[] = [];
const onRefresh = (e: Event) => refreshes.push(e);
beforeEach(() => {
  env.features = new Set(["inventory.raw_materials"]);
  env.writes = [];
  env.rpcCalls = [];
  env.leadTime = null;
  refreshes.length = 0;
  window.addEventListener("kcg:nav-badges-refresh", onRefresh);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  window.removeEventListener("kcg:nav-badges-refresh", onRefresh);
});
const flush = () => act(async () => new Promise((r) => setTimeout(r, 0)));
const render = async () => {
  await act(async () => root.render(createElement(NotificationsPage)));
  await flush();
  await flush();
};
const headers = () => [...host.querySelectorAll('[data-testid="reorder-table"] th')].map((th) => th.textContent);
const cells = () => [...host.querySelectorAll('[data-testid="reorder-row"]')].map((r) => [...r.querySelectorAll("td")].map((td) => td.textContent));

describe("Alerts page Reorder section", () => {
  it("lists what needs a reorder, most short relative to par first, and asks the sidebar to refresh", async () => {
    await render();
    expect(headers()).toEqual(["Name", "On hand", "Par", "On order", "Short by", "Preferred supplier", "Open"]);
    expect(cells()).toEqual([
      ["Ingredient C", "0 pcs", "10 pcs", "—", "10 pcs", "—", "Open"],
      ["Ingredient A", "100 g", "500 g", "250 g", "150 g", "Supplier One", "Open"],
    ]);
    expect(host.querySelector('[data-testid="reorder-row"] a')!.getAttribute("href")).toBe("/inventory?q=Ingredient%20C");
    expect(refreshes.length).toBe(1);
  });

  it("shows Lead time only when one is recorded", async () => {
    env.leadTime = 14;
    await render();
    expect(headers()).toContain("Lead time");
    expect(cells()[1]).toContain("14 days");
  });

  it("is hidden without Raw Materials or Procurement, and never queried", async () => {
    env.features = new Set(["compliance.logs"]);
    await render();
    expect(host.querySelector('[data-testid="reorder-section"]')).toBeNull();
    expect(env.rpcCalls).toEqual([]);
  });

  it("stored notifications still render as before, and nothing is written on load", async () => {
    env.features = new Set(["inventory.purchase_orders"]);
    await render();
    expect(host.textContent).toContain("Low-stock digest");
    expect(host.textContent).toContain("Stored alert body");
    expect(host.querySelector('[data-testid="reorder-row"] a')!.getAttribute("href")).toBe("/inventory/procurement");
    expect(env.writes).toEqual([]);
  });
});
