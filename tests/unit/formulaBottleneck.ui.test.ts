// @vitest-environment jsdom
// Formulation: a "Bottleneck" badge next to the ingredient that limits
// production with current stock (ties: every tied ingredient), with the
// "Limits production to N units" tooltip. Supabase is mocked. Invented data.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const tables = vi.hoisted(() => ({
  formulation_products: { id: "fp1", name: "Product A", product_id: null, status: "in_development", created_at: "2026-11-01T15:00:00Z", deleted_at: null, draft_sale_price_per_unit: 10 },
  formulations: [{ id: "f1", formulation_product_id: "fp1", version_number: 1, status: "final", source: "new", goal_notes: null, change_summary: null, created_at: "2026-11-01T15:00:00Z", finalized_at: null, created_by: null, finalized_by: null }],
  inventory_items: [
    { id: "a", name: "Ingredient A", unit: "g", cost_per_unit: 0.05, quantity_on_hand: 1000 },
    { id: "b", name: "Ingredient B", unit: "g", cost_per_unit: 0.1, quantity_on_hand: 300 },
    { id: "j", name: "Jar A", unit: "each", cost_per_unit: 1, quantity_on_hand: 30 },
  ],
  formulation_lines: [
    { id: "l1", formulation_id: "f1", line_type: "inventory_item", raw_material_id: "a", qty_per_unit: 10, reason: null, sort_order: 1 },
    { id: "l2", formulation_id: "f1", line_type: "inventory_item", raw_material_id: "b", qty_per_unit: 10, reason: null, sort_order: 2 },
    { id: "l3", formulation_id: "f1", line_type: "packaging", raw_material_id: "j", qty_per_unit: 1, reason: null, sort_order: 3 },
  ],
  test_batches: [],
}));
const fakeSupabase = vi.hoisted(() => ({
  from: (table: string) => {
    const c: Record<string, unknown> = {};
    for (const m of ["select", "eq", "is", "order", "in"]) c[m] = () => c;
    const data = (tables as Record<string, unknown>)[table];
    c.maybeSingle = async () => ({ data: Array.isArray(data) ? data[0] ?? null : data ?? null, error: null });
    c.then = (resolve: (v: unknown) => void) => resolve({ data: data ?? [], error: null });
    return c;
  },
  auth: { getSession: async () => ({ data: { session: null } }) },
}));
const fakeUser = vi.hoisted(() => ({ id: "u1" }));
vi.mock("@/components/InstantProvider", () => ({ useSupabase: () => ({ user: fakeUser, supabase: fakeSupabase, isLoading: false }) }));
vi.mock("@/components/AuthGuard", () => ({ AuthGuard: ({ children }: { children: unknown }) => children }));
vi.mock("@/components/access/FeatureLink", () => ({ FeatureLink: () => null }));
vi.mock("next/navigation", () => ({ useParams: () => ({ id: "fp1" }), useRouter: () => ({ push: vi.fn() }) }));

import FormulationDetailPage from "@/app/formulation/[id]/client-page";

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
const flush = () => act(async () => new Promise((r) => setTimeout(r, 0)));

describe("Formulation bottleneck badge", () => {
  it("marks every ingredient that limits production (a tie here) with the tooltip", async () => {
    await act(async () => root.render(createElement(FormulationDetailPage)));
    await flush();
    await flush();
    const badges = [...host.querySelectorAll<HTMLElement>('[data-testid="formula-bottleneck-badge"]')];
    // Ingredient B and Jar A both allow 30 units; Ingredient A allows 100.
    expect(badges.map((b) => b.closest("td")!.firstChild!.textContent)).toEqual(["Ingredient B", "Jar A"]);
    expect(badges[0].getAttribute("title")).toBe("Limits production to 30 units with current stock.");
    expect(badges[0].textContent).toContain("Bottleneck");
  });
});
