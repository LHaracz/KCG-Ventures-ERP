// @vitest-environment jsdom
// Purchase order receiving in the browser: the PO editor's optional raw
// material picker (fills description and unit, only convertible units,
// sent with the line) and locked lines with the note; the PO detail
// Receiving section ("40 of 100 g received" with a progress bar, Record
// receipt with an over-receipt warning, Mark as received / Cancel need a
// note, legacy shows Before tracking and no actions); and the status chip.
// Supabase and the router are mocked. Invented data only.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const env = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
const fakeSupabase = vi.hoisted(() => ({
  rpc: vi.fn(async (name: string) =>
    name === "raw_materials_for_po"
      ? {
          data: [
            { id: "mG", name: "Ingredient G", unit: "g" },
            { id: "mP", name: "Jar P", unit: "pcs" },
          ],
          error: null,
        }
      : { data: null, error: { message: "unknown rpc" } },
  ),
  from: vi.fn(),
  auth: { getSession: async () => ({ data: { session: { access_token: "token" } } }) },
}));
const fakeUser = vi.hoisted(() => ({ id: "u1" }));
vi.mock("@/components/InstantProvider", () => ({ useSupabase: () => ({ user: fakeUser, supabase: fakeSupabase, isLoading: false }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: env.push, refresh: env.refresh }) }));
vi.mock("@/components/access/People", () => ({
  YouName: ({ label }: { label: string }) => createElement("div", null, `${label}: Test Person`),
  EmployeeNameField: ({ label }: { label: string }) => createElement("div", null, label),
}));
vi.mock("@/lib/companyProfiles", () => ({
  fetchActiveCompanyProfiles: async () => [{ id: "cp1", display_name: "Test Co", legal_name: "Test Co LLC", po_prefix: "TC", accent_color: "#1a472a", ship_to_default: {} }],
}));

import { PurchaseOrderForm } from "@/components/PurchaseOrderForm";
import { PoReceivingSection } from "@/components/purchaseOrders/PoReceivingSection";
import { PoStatusChip } from "@/components/purchaseOrders/PoStatusChip";
import type { PoLine, PurchaseOrderWithLines } from "@/lib/purchaseOrders";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  env.push.mockReset();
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
  await flush();
  await flush();
};
const setValue = async (el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) => {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  });
  await flush();
};
const byText = (re: RegExp) => [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => re.test(b.textContent ?? ""));
const click = async (el: Element | null | undefined) => {
  expect(el, "element").toBeTruthy();
  await act(async () => (el as HTMLElement).click());
  await flush();
};

const line = (o: Partial<PoLine> = {}): PoLine => ({
  id: "l1",
  po_id: "po1",
  line_number: 1,
  item_number: null,
  description: "Ingredient G",
  quantity: 100,
  unit: "g",
  unit_price: 1,
  line_total: 100,
  raw_material_id: "mG",
  ...o,
});
const po = (o: Partial<PurchaseOrderWithLines> = {}) =>
  ({
    id: "po1",
    po_number: "TC-2026-001",
    company_profile_id: "cp1",
    company_snapshot: {},
    order_date: "2026-11-02",
    needed_by_date: "2026-11-20",
    vendor_name: "Vendor One",
    vendor_address_line1: "1 Test St",
    vendor_city: "Testville",
    vendor_state: "DE",
    vendor_zip: "19700",
    vendor_country: "US",
    ship_to: {},
    payment_terms: "Net 30",
    shipping_method: "Ground",
    freight_terms: "FOB",
    prepared_by_name: "Test Person",
    authorized_by_name: "Test Person",
    authorized_by_title: "Owner",
    buyer_phone: "(555) 010-0000",
    buyer_email: "buyer@example.test",
    shipping_cost: 0,
    tax_exempt: true,
    tax_rate_percent: 0,
    terms_text: "",
    status: "open",
    po_lines: [line()],
    ...o,
  }) as unknown as PurchaseOrderWithLines;

describe("PO editor", () => {
  it("the raw material picker fills description and unit and limits units to convertible ones", async () => {
    await mount(createElement(PurchaseOrderForm, { mode: "create" }));
    expect(fakeSupabase.rpc).toHaveBeenCalledWith("raw_materials_for_po");
    const picker = host.querySelector<HTMLInputElement>('input[aria-label="Line 1 raw material"]')!;
    await setValue(picker, "Ingredient G");
    const row = picker.closest("tr")!;
    const inputs = [...row.querySelectorAll<HTMLInputElement>("input")];
    expect(inputs.some((i) => i.value === "Ingredient G" && i !== picker)).toBe(true);
    const unit = row.querySelector<HTMLSelectElement>('select[aria-label="Line 1 unit"]')!;
    expect(unit.value).toBe("g");
    expect([...unit.options].map((o) => o.value)).toEqual(["g", "kg", "oz", "lb"]);
    await setValue(picker, "Jar P");
    expect([...row.querySelector<HTMLSelectElement>('select[aria-label="Line 1 unit"]')!.options].map((o) => o.value)).toEqual(["pcs"]);
    // Clearing the picker leaves a free-text line with a free-text unit.
    await setValue(picker, "");
    expect(row.querySelector('select[aria-label="Line 1 unit"]')).toBeNull();
  });

  it("locked lines: fields and add/remove are disabled with the note", async () => {
    await mount(createElement(PurchaseOrderForm, { mode: "edit", poId: "po1", initialPo: po(), linesLocked: true }));
    expect(host.querySelector('[data-testid="po-lines-locked"]')!.textContent).toBe(
      "This purchase order has receipts or is closed, so its lines can't be edited. Use Mark as received or Cancel, and create a new PO if the lines were wrong.",
    );
    const row = host.querySelector<HTMLInputElement>('input[aria-label="Line 1 raw material"]')!.closest("tr")!;
    expect([...row.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLButtonElement>("input, select, button")].every((el) => el.disabled)).toBe(true);
    expect(byText(/\+ Add line/)!.disabled).toBe(true);
  });

  it("unlocked edits keep the fields enabled", async () => {
    await mount(createElement(PurchaseOrderForm, { mode: "edit", poId: "po1", initialPo: po() }));
    expect(host.querySelector('[data-testid="po-lines-locked"]')).toBeNull();
    expect(host.querySelector<HTMLInputElement>('input[aria-label="Line 1 raw material"]')!.value).toBe("Ingredient G");
    expect(byText(/\+ Add line/)!.disabled).toBe(false);
  });
});

describe("PO detail Receiving", () => {
  const actions = () => ({ recordReceipt: vi.fn(async () => {}), setStatus: vi.fn(async () => {}) });

  it("shows each line's progress, and Record receipt warns on over-receipt and sends the line's quantity", async () => {
    const a = actions();
    await mount(createElement(PoReceivingSection, { status: "partially_received", lines: [line()], received: new Map([["l1", 40]]), deleted: false, actions: a }));
    const bar = host.querySelector('[role="progressbar"]')!;
    expect(bar.getAttribute("aria-valuenow")).toBe("40");
    expect(host.textContent).toContain("40 of 100 g received");
    await click(byText(/^Record receipt$/));
    const dialog = host.querySelector('[role="dialog"]')!;
    await setValue(dialog.querySelector<HTMLInputElement>('input[type="number"]')!, "70");
    expect(dialog.querySelector('[role="status"]')!.textContent).toContain("10 g more than ordered");
    await click([...dialog.querySelectorAll("button")].find((b) => b.textContent === "Record receipt"));
    expect(a.recordReceipt).toHaveBeenCalledWith(expect.objectContaining({ lineId: "l1", quantity: 70, note: "" }));
    const sent = (a.recordReceipt.mock.calls[0] as unknown as [{ receivedAt: string }])[0];
    expect(sent.receivedAt).toMatch(/^\d{4}-\d{2}-\d{2}T12:00:00-0[45]:00$/);
  });

  it("a correction needs a note; Mark as received and Cancel need a note", async () => {
    const a = actions();
    await mount(createElement(PoReceivingSection, { status: "open", lines: [line()], received: new Map(), deleted: false, actions: a }));
    await click(byText(/^Record receipt$/));
    let dialog = host.querySelector('[role="dialog"]')!;
    await setValue(dialog.querySelector<HTMLInputElement>('input[type="number"]')!, "-5");
    await click([...dialog.querySelectorAll("button")].find((b) => b.textContent === "Record receipt"));
    expect(dialog.querySelector('[role="alert"]')!.textContent).toMatch(/needs a note/);
    expect(a.recordReceipt).not.toHaveBeenCalled();
    await click([...dialog.querySelectorAll("button")].find((b) => b.textContent === "Close"));

    await click(byText(/^Cancel PO$/));
    dialog = host.querySelector('[role="dialog"]')!;
    await click([...dialog.querySelectorAll("button")].find((b) => b.textContent === "Cancel purchase order"));
    expect(dialog.querySelector('[role="alert"]')!.textContent).toBe("Add a note explaining why.");
    await setValue(dialog.querySelector("textarea")!, "Ordered elsewhere");
    await click([...dialog.querySelectorAll("button")].find((b) => b.textContent === "Cancel purchase order"));
    expect(a.setStatus).toHaveBeenCalledWith("cancelled", "Ordered elsewhere");
  });

  it("legacy POs say Before tracking and offer no receiving actions; closed POs show no actions", async () => {
    await mount(createElement(PoReceivingSection, { status: "legacy", lines: [line()], received: new Map(), deleted: false, actions: actions() }));
    expect(host.textContent).toContain("Before tracking");
    expect(host.textContent).toContain("created before receiving was tracked");
    expect(byText(/Record receipt|Mark as received|Cancel PO/)).toBeUndefined();
    await mount(createElement(PoReceivingSection, { status: "cancelled", statusNote: "Ordered elsewhere", lines: [line()], received: new Map(), deleted: false, actions: actions() }));
    expect(host.textContent).toContain("Cancelled: Ordered elsewhere");
    expect(byText(/Record receipt|Mark as received|Cancel PO/)).toBeUndefined();
  });

  it("status chips read the five statuses", async () => {
    await mount(
      createElement(
        "div",
        null,
        ...["open", "partially_received", "received", "cancelled", "legacy"].map((s) => createElement(PoStatusChip, { key: s, status: s })),
      ),
    );
    expect([...host.querySelectorAll("[data-po-status]")].map((c) => c.textContent)).toEqual(["Open", "Partially received", "Received", "Cancelled", "Before tracking"]);
  });
});
