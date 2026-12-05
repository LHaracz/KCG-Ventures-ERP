// @vitest-environment jsdom
// The Receiving Log's "Against purchase order" field: never pre-selected,
// blank sends exactly the same request as before (no poLineId key), a chosen
// line is sent, an over-receipt only warns, a unit that can't be converted
// blocks the submit, and the choice is kept in the saved draft. Supabase,
// access and the router are mocked. Invented data only.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const state = vi.hoisted(() => ({ features: new Set<string>(["compliance.logs", "inventory.purchase_orders"]), push: vi.fn() }));
const materials = [
  { id: "mA", name: "Ingredient A", unit: "g", quantity_on_hand: 100 },
  { id: "mB", name: "Jar A", unit: "pcs", quantity_on_hand: 10 },
];
const suppliers = [
  { id: "sZ", name: "Supplier Z", is_pinned: false },
  { id: "sA", name: "Supplier A", is_pinned: false },
  { id: "sAm", name: "Amazon", is_pinned: true },
];
const poLines = [
  { line_id: "pl1", po_number: "BQ-2026-001", supplier_name: "Vendor One", quantity_ordered: 100, quantity_received: 40, unit: "g", po_date: "2026-11-02" },
  { line_id: "pl2", po_number: "BQ-2026-002", supplier_name: "Vendor One", quantity_ordered: 5, quantity_received: 0, unit: "pcs", po_date: "2026-11-03" },
];
const listings: Record<string, string> = { "mA|sA": "included", "mB|sA": "request", "mB|sZ": "not_available" };
const fakeSupabase = vi.hoisted(() => ({
  from: vi.fn(),
  rpc: vi.fn(),
  auth: { getSession: vi.fn(async () => ({ data: { session: { access_token: "token" } } })) },
  storage: { from: vi.fn() },
}));

vi.mock("@/components/InstantProvider", () => ({ useSupabase: () => ({ user: { id: "u1" }, supabase: fakeSupabase, isLoading: false }) }));
vi.mock("@/components/access/AccessProvider", () => ({
  useAccess: () => ({ has: (k: string) => state.features.has(k), hasAny: () => true, me: { fullName: "Test Person", active: true }, loading: false }),
}));
vi.mock("@/components/access/People", () => ({ YouName: ({ label }: { label: string }) => createElement("div", null, `${label}: Test Person`) }));
vi.mock("@/components/access/FeatureLink", () => ({
  FeatureLink: ({ children, href }: { children: unknown; href: string }) => createElement("a", { href }, children as never),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: state.push }) }));
vi.mock("@/lib/procurement/client", () => ({ createSupplierApi: vi.fn() }));

import { ReceivingEntryForm } from "@/components/ReceivingEntryForm";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const logType = { id: "lt1", name: "Receiving Log", slug: "receiving", special_type: "receiving", linked_sop_id: null } as never;

let host: HTMLDivElement;
let root: Root;
const fetchMock = vi.fn();
beforeEach(() => {
  window.localStorage.clear();
  state.features = new Set(["compliance.logs", "inventory.purchase_orders"]);
  state.push.mockReset();
  fakeSupabase.from.mockImplementation(() => ({ select: () => ({ order: async () => ({ data: materials, error: null }) }) }));
  fakeSupabase.rpc.mockImplementation(async (name: string, args: Record<string, string | null>) => {
    if (name === "list_suppliers_for_receiving") {
      return { data: suppliers.map((s) => ({ ...s, listed_for: !!listings[`${args.p_raw_material_id}|${s.id}`] })), error: null };
    }
    if (name === "po_lines_for_receiving") return { data: args.p_raw_material_id === "mA" ? poLines : [], error: null };
    if (name === "coa_policy_for") return { data: listings[`${args.p_raw_material_id}|${args.p_supplier_id}`] ?? null, error: null };
    return { data: null, error: { message: "unknown rpc" } };
  });
  fetchMock.mockReset();
  fetchMock.mockResolvedValue({ ok: true, json: async () => ({ entryId: "e1" }) });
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
  await act(async () => root.render(createElement(ReceivingEntryForm, { logType, correctsEntryId: null, preselectRawMaterialId: null })));
  await flush();
  await flush();
};
const byText = (re: RegExp, sel = "button") => [...host.querySelectorAll<HTMLElement>(sel)].find((b) => re.test(b.textContent ?? ""));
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
const chooseMaterial = async (id: string) => {
  const sel = host.querySelector<HTMLSelectElement>('select[aria-label="Raw material"]')!;
  await act(async () => {
    sel.value = id;
    sel.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await flush();
};
const chooseSupplier = async (name: string) => {
  await click(host.querySelector('[data-testid="supplier-button"]'));
  await click([...host.querySelectorAll('[data-testid="supplier-option"]')].find((o) => o.textContent?.startsWith(name)));
  await flush();
};

const chooseLine = async (id: string) => {
  const sel = host.querySelector<HTMLSelectElement>("#receiving-against-po")!;
  await act(async () => {
    sel.value = id;
    sel.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await flush();
};
const fill = async () => {
  await render();
  await chooseMaterial("mA");
  await chooseSupplier("Supplier Z"); // no listing: simple mode
};
const sentBody = () => JSON.parse(fetchMock.mock.calls[0][1].body);

describe("Against purchase order", () => {
  it("lists the open lines with PO number, ordered and received, and is never pre-selected", async () => {
    await fill();
    const sel = host.querySelector<HTMLSelectElement>("#receiving-against-po")!;
    expect(sel.value).toBe("");
    expect([...sel.options].map((o) => o.textContent)).toEqual([
      "None",
      "PO #BQ-2026-001, 100 g ordered, 40 g received (Vendor One)",
      "PO #BQ-2026-002, 5 pcs ordered, 0 pcs received (Vendor One)",
    ]);
  });

  it("blank sends the same request as before (no poLineId)", async () => {
    await fill();
    await type(host.querySelector<HTMLInputElement>("#receiving-simple-qty")!, "30");
    await click(byText(/^Save Entry$/));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect("poLineId" in sentBody()).toBe(false);
  });

  it("a chosen line is sent; receiving more than is left only warns", async () => {
    await fill();
    await chooseLine("pl1");
    await type(host.querySelector<HTMLInputElement>("#receiving-simple-qty")!, "70");
    await flush();
    expect(host.querySelector('[data-testid="against-po"] [role="status"]')?.textContent).toMatch(/10 g more than ordered on PO #BQ-2026-001/);
    await click(byText(/^Save Entry$/));
    expect(sentBody()).toMatchObject({ poLineId: "pl1", quantityAdded: 70, materialUnitAtReceipt: "g" });
  });

  it("a line whose unit can't be converted blocks the submit", async () => {
    await fill();
    await chooseLine("pl2");
    await type(host.querySelector<HTMLInputElement>("#receiving-simple-qty")!, "3");
    await flush();
    expect(host.querySelector('[data-testid="against-po"] [role="alert"]')?.textContent).toMatch(/can't be converted/);
    await click(byText(/^Save Entry$/));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("the choice is kept in the saved draft", async () => {
    await fill();
    await chooseLine("pl1");
    await act(async () => new Promise((r) => setTimeout(r, 1200)));
    const saved = Object.keys(window.localStorage).map((k) => window.localStorage.getItem(k) ?? "");
    expect(saved.some((v) => v.includes('"poLineId":"pl1"'))).toBe(true);
  });
});
