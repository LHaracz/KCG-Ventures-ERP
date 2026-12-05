// @vitest-environment jsdom
// Lot Traceability page: search autocomplete, the ingredient lot view and the
// finished batch view (summary, honest gaps, orders, retail rows with the
// "Matched by order number" chip, the standing retail note), and the access
// difference: customer fields and the CSV only with the fulfillment feature,
// retail rows only for Retail (admin). Supabase, access, the router and the
// customers route are mocked. Invented data only.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const env = vi.hoisted(() => ({
  params: new URLSearchParams(),
  replace: vi.fn(),
  features: new Set<string>(),
  admin: false,
  rpcCalls: [] as Array<[string, unknown]>,
}));
const LOT = "11111111-1111-4111-8111-111111111111";
const BATCH = "22222222-2222-4222-8222-222222222222";
const lotTrace = {
  kind: "lot",
  lot: {
    lot_id: LOT, internal_lot_id: "RM-20261110-001", supplier_lot_number: null, raw_material_id: "m1", material_name: "Ingredient A", material_unit: "g",
    supplier_name: "Supplier One", received_at: "2026-11-10T15:00:00Z", quantity_received: 500, unit_at_receipt: "g", coa_received: false,
    expiration_date: "2027-04-01", retest_date: null, status: "active", coa_files: [],
  },
  lots: [],
  batches: [{ batch_id: BATCH, batch_code: "000041", product_id: "p1", product_name: "Test Rinse", production_date: "2026-11-06", initial_qty: 20, remaining_qty: 14, expiration_date: "2028-11-05", status: "active", lot_usage_recorded: true, quantity_used: 40 }],
  orders: [
    { order_id: "9001", order_name: "#1001", status: "fulfilled", ship_date: "2026-11-09", tracking_number: "TRACK-1", tracking_url: null, units: 3, batches: [{ batch_code: "000041", qty: 3 }] },
    { order_id: "9002", order_name: "#1002", status: "label_printed", ship_date: null, tracking_number: null, tracking_url: null, units: 2, batches: [{ batch_code: "000041", qty: 2 }] },
  ],
  retail: { rows: [] as unknown[], matched_count: 1, ambiguous_count: 0, visible: false },
};
const batchTrace = {
  kind: "batch",
  batch: { batch_id: BATCH, batch_code: "000041", product_id: "p1", product_name: "Test Rinse", production_date: "2026-11-06", initial_qty: 20, remaining_qty: 14, expiration_date: "2020-01-01", status: "active", lot_usage_recorded: true },
  batches: [] as unknown[],
  lots: [
    { raw_material_id: "m1", material_name: "Ingredient A", material_unit: "g", quantity_used: 40, recorded: true, lot_id: LOT, internal_lot_id: "RM-20261110-001", supplier_lot_number: null, supplier_name: "Supplier One" },
    { raw_material_id: "m2", material_name: "Ingredient B", material_unit: "g", quantity_used: null, recorded: false },
  ],
  orders: [] as unknown[],
  retail: { rows: [], matched_count: 0, ambiguous_count: 0, visible: false },
};
batchTrace.batches = [batchTrace.batch];
const fakeSupabase = vi.hoisted(() => ({
  rpc: async (name: string, args: unknown) => {
    env.rpcCalls.push([name, args]);
    if (name === "trace_search") return { data: [{ kind: "lot", id: "11111111-1111-4111-8111-111111111111", label: "RM-20261110-001", detail: "Ingredient A · No lot number · Supplier One" }], error: null };
    return { data: null, error: { message: "unknown" } };
  },
  auth: { getSession: async () => ({ data: { session: { access_token: "token" } } }) },
}));
vi.mock("@/components/InstantProvider", () => ({ useSupabase: () => ({ user: { id: "u1" }, supabase: fakeSupabase, isLoading: false }) }));
vi.mock("@/components/AuthGuard", () => ({ AuthGuard: ({ children }: { children: unknown }) => children }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: env.replace, push: vi.fn() }), useSearchParams: () => env.params }));
vi.mock("@/components/access/AccessProvider", () => ({
  useAccess: () => ({ has: (k: string) => env.features.has(k), hasAny: (ks: string[]) => ks.some((k) => env.features.has(k)), me: { isAdmin: env.admin, active: true }, loading: false }),
}));

import TracePage from "@/app/compliance/lot-traceability/client-page";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;
const fetchMock = vi.fn();
beforeEach(() => {
  env.params = new URLSearchParams();
  env.replace.mockReset();
  env.features = new Set(["compliance.logs"]);
  env.admin = false;
  env.rpcCalls = [];
  fetchMock.mockReset();
  fetchMock.mockImplementation(async () => ({
    ok: true,
    json: async () => ({
      ok: true,
      customers: { "1001": { state: "found", name: "=Test Buyer", email: "buyer@example.test", city: "Testville", province: "DE", country: "US" }, "1002": { state: "unavailable" } },
    }),
  }));
  vi.stubGlobal("fetch", fetchMock);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
const flush = () => act(async () => new Promise((r) => setTimeout(r, 0)));
const render = async () => {
  await act(async () => root.render(createElement(TracePage)));
  for (let i = 0; i < 4; i++) await flush();
};
const withTrace = (t: unknown) => {
  const base = fakeSupabase.rpc;
  fakeSupabase.rpc = async (name: string, args: unknown) => {
    if (name === "trace_forward" || name === "trace_backward") {
      env.rpcCalls.push([name, args]);
      return { data: JSON.parse(JSON.stringify(t)), error: null };
    }
    return base(name, args);
  };
  return () => {
    fakeSupabase.rpc = base;
  };
};
const text = (sel: string) => host.querySelector(sel)?.textContent ?? "";
const heads = (sel: string) => [...host.querySelectorAll(`${sel} th`)].map((t) => t.textContent);

describe("search", () => {
  it("autocompletes lot numbers and opens the trace in the address", async () => {
    await render();
    const input = host.querySelector<HTMLInputElement>("#trace-search")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "RM-2026");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => new Promise((r) => setTimeout(r, 250)));
    await flush();
    expect(text('[data-testid="trace-hits"]')).toContain("Lot RM-20261110-001");
    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="trace-hits"] button')!.click());
    expect(env.replace).toHaveBeenCalledWith(`/compliance/lot-traceability?lot=${LOT}`);
  });
});

describe("ingredient lot view", () => {
  it("summary, lot details with No lot number, batches, orders; no customer fields or CSV without fulfillment; retail count note", async () => {
    env.params = new URLSearchParams(`lot=${LOT}`);
    const undo = withTrace(lotTrace);
    await render();
    undo();
    expect([...host.querySelectorAll('[data-testid="trace-summary"] dd')].map((d) => d.textContent)).toEqual(["1", "1", "2", "3"]);
    expect(text('[data-testid="lot-details"]')).toContain("No lot number");
    expect(text('[data-testid="trace-gaps"]')).toContain("No lot number from the supplier for this lot.");
    expect(text('[data-testid="trace-batches"]')).toContain("000041");
    expect(heads('[data-testid="trace-orders"]')).toEqual(["Order", "Ship date", "Tracking", "Batch", "Units"]);
    expect(host.textContent).not.toContain("Download CSV");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(text('[data-testid="retail-notes"]')).toContain("Retail invoices are linked to batches only through the order number typed on the invoice.");
    expect(text('[data-testid="retail-notes"]')).toContain("1 retail invoice matched. Retail access is needed to see them.");
  });

  it("with fulfillment: customer columns from the route, Not available fallback with Retry, and the CSV button; admins see matched invoices with the chip", async () => {
    env.params = new URLSearchParams(`lot=${LOT}`);
    env.features = new Set(["compliance.logs", "fulfillment.orders"]);
    env.admin = true;
    const t = { ...lotTrace, retail: { rows: [{ order_name: "#1001", invoice_number: "INV-2026-001", invoice_date: "2026-11-10", retailer: "Store One" }], matched_count: 1, ambiguous_count: 1, visible: true } };
    const undo = withTrace(t);
    await render();
    undo();
    expect(fetchMock).toHaveBeenCalledWith("/api/trace/customers", expect.objectContaining({ method: "POST" }));
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ kind: "lot", id: LOT, orderNames: ["#1001", "#1002"] });
    expect(heads('[data-testid="trace-orders"]')).toEqual(["Order", "Ship date", "Tracking", "Customer", "Email", "City, state", "Batch", "Units"]);
    const rows = [...host.querySelectorAll('[data-testid="trace-order-row"]')].map((r) => [...r.querySelectorAll("td")].map((td) => td.textContent));
    expect(rows[0].slice(3, 6)).toEqual(["=Test Buyer", "buyer@example.test", "Testville, DE"]);
    expect(rows[1].slice(3, 6)).toEqual(["Not available", "Not available", "Not available"]);
    expect(host.textContent).toContain("Customer details couldn't be loaded for 1 orders. Try again.");
    expect(text('[data-testid="trace-invoice-row"]')).toContain("Retail invoice INV-2026-001");
    expect(text('[data-testid="trace-invoice-row"]')).toContain("Matched by order number");
    expect(text('[data-testid="retail-notes"]')).toContain("1 order matched more than one retail invoice");
    expect(host.textContent).toContain("Download CSV");
  });
});

describe("finished batch view", () => {
  it("lists lots used with Lot not recorded and No lot number, and the expired label", async () => {
    env.params = new URLSearchParams(`batch=${BATCH}`);
    const undo = withTrace(batchTrace);
    await render();
    undo();
    expect(env.rpcCalls.find(([n]) => n === "trace_backward")?.[1]).toEqual({ p_batch_id: BATCH });
    expect(text('[data-testid="batch-details"]')).toContain("Expired");
    const lots = [...host.querySelectorAll('[data-testid="trace-lots"] tbody tr')].map((r) => [...r.querySelectorAll("td")].map((td) => td.textContent));
    expect(lots).toEqual([
      ["Ingredient A", "RM-20261110-001", "No lot number", "Supplier One", "40 g"],
      ["Ingredient B", "Lot not recorded", "—", "—", "— "],
    ]);
    expect(text('[data-testid="trace-gaps"]')).toContain("Lot not recorded for Ingredient B.");
  });

  it("an old batch says Lot usage not recorded", async () => {
    env.params = new URLSearchParams(`batch=${BATCH}`);
    const undo = withTrace({ ...batchTrace, batch: { ...batchTrace.batch, lot_usage_recorded: false }, batches: [{ ...batchTrace.batch, lot_usage_recorded: false }], lots: [] });
    await render();
    undo();
    expect(text('[data-testid="lot-usage-not-recorded"]')).toBe("Lot usage not recorded for this batch.");
    expect(text('[data-testid="trace-gaps"]')).toContain("Lot usage not recorded for batch 000041.");
  });
});
