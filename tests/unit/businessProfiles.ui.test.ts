// @vitest-environment jsdom
// Business Profiles in the browser (invented data, example.test addresses):
// admin-only visibility (sidebar, dashboard Admin card, search pages, tab
// title, direct URL), the form with required fields and helper text, the
// live "Where this appears" preview, the incomplete banner, validation and
// saving (Save disabled while saving, toast), the unsaved-changes guard, the
// history list, the linked purchase order profile and other profiles; PO
// Settings' read-only letterhead for a linked profile; Invoice settings'
// read-only payment details.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

const env = vi.hoisted(() => ({
  search: "business=botaniqals",
  replace: [] as string[],
  isAdmin: true,
  companyProfiles: [] as Array<Record<string, unknown>>,
  managed: [] as string[],
  updates: [] as Array<Record<string, unknown>>,
  retail: null as unknown,
}));
const api = vi.hoisted(() => ({
  loadProfilesPage: vi.fn(),
  loadHistory: vi.fn(),
  saveProfile: vi.fn(),
  saveOtherProfile: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: (u: string) => env.replace.push(u), push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(env.search),
  usePathname: () => "/business-profiles",
}));
vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => createElement("a", { href, ...rest }, children) }));
vi.mock("@/components/AuthGuard", () => ({ AuthGuard: ({ children }: { children: ReactNode }) => children }));
vi.mock("@/components/access/AccessProvider", () => ({ useAccess: () => ({ me: { isAdmin: env.isAdmin }, has: () => true, hasAny: () => true, loading: false }) }));
const fakeSb = vi.hoisted(() => ({
  from: () => {
    const b: Record<string, unknown> = {};
    b.select = () => b;
    b.order = async () => ({ data: env.companyProfiles, error: null });
    b.update = (patch: Record<string, unknown>) => {
      env.updates.push(patch);
      return { eq: async () => ({ error: null }) };
    };
    return b;
  },
  rpc: async (fn: string) => (fn === "managed_company_profile_ids" ? { data: env.managed, error: null } : { data: null, error: null }),
  auth: { getSession: async () => ({ data: { session: { access_token: "t" } } }) },
}));
const fakeUser = vi.hoisted(() => ({ id: "u-admin" }));
vi.mock("@/components/InstantProvider", () => ({ useSupabase: () => ({ user: fakeUser, supabase: fakeSb, isLoading: false }) }));
vi.mock("@/lib/businessProfiles/client", async (orig) => ({ ...(await orig<typeof import("@/lib/businessProfiles/client")>()), ...api }));
vi.mock("@/lib/retail/client", async (orig) => ({ ...(await orig<typeof import("@/lib/retail/client")>()), fetchRetail: async () => env.retail }));

import { BusinessProfilesPage } from "@/components/businessProfiles/BusinessProfilesPage";
import PoSettingsPage from "@/app/inventory/purchase-orders/settings/client-page";
import RetailSettingsPage from "@/app/fulfillment/retail/settings/client-page";
import { CategoryCards } from "@/components/dashboard/CategoryCards";
import { toast } from "@/components/ui/Toast";
import { LEAVE_MESSAGE } from "@/components/ui/useUnsavedChangesGuard";
import { ProfileSaveError, type BusinessProfileRow } from "@/lib/businessProfiles/client";
import { INCOMPLETE_BANNER, type DocumentProfile } from "@/lib/businessProfiles/profile";
import { allows, buildSidebar, FEATURE_KEYS, pageRule } from "@/lib/access/catalog";
import { pageEntries } from "@/lib/globalSearch";
import { titleFromPath } from "@/lib/pageTitle";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;
const flush = () => act(async () => new Promise((r) => setTimeout(r, 0)));
const render = async (el: React.ReactElement) => {
  await act(async () => root.render(el));
  await flush();
  await flush();
};
const typeInto = async (el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) => {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  });
};
const click = async (el: Element) => {
  await act(async () => (el as HTMLElement).click());
  await flush();
};
const field = (name: string) => host.querySelector<HTMLInputElement | HTMLTextAreaElement>(`form [name="${name}"]`)!;
const button = (text: string) => [...host.querySelectorAll("button")].find((b) => b.textContent === text)!;

const cpA = { id: "cp-a", display_name: "BotanIQals", legal_name: "Company A LLC", po_prefix: "KCG-PO", archived_at: null, logo_path: null };
const cpB = { id: "cp-b", display_name: "MiniLeaf", legal_name: "Company B LLC", po_prefix: "ML-PO", archived_at: null, logo_path: null };
const cpOther = { id: "cp-o", display_name: "Other Co", legal_name: "Other Co LLC", po_prefix: "OTH-PO", archived_at: null, logo_path: null, email: "other@example.test" };
const row = (over: Partial<BusinessProfileRow> = {}): BusinessProfileRow => ({
  id: "bp-a", business_key: "botaniqals", company_profile_id: "cp-a", completed_at: null, updated_at: "2026-12-18T15:00:00Z",
  brand_name: "Brand A", legal_name: "Company A LLC", website: null, address_line1: "100 Example Street", address_line2: null, city: "Testville", state: "DE",
  zip: "19700", country: null, phone: "(555) 010-0100", email: "hello@company-a.example.test",
  invoice_email: null, purchase_order_email: null, line_sheet_email: null, contact_name: "Contact A", contact_email: null, contact_phone: null,
  payable_to: null, remit_to: "PO Box 1\nTestville, DE 19700", payment_instructions: null, invoice_footer: null, po_footer: null, ...over,
});
const rowB = (over: Partial<BusinessProfileRow> = {}) => row({ id: "bp-b", business_key: "minileaf", company_profile_id: null, brand_name: null, email: null, ...over });

beforeEach(() => {
  env.search = "business=botaniqals";
  env.replace = [];
  env.isAdmin = true;
  env.updates = [];
  env.managed = [];
  env.companyProfiles = [cpA, cpB, cpOther];
  api.loadProfilesPage.mockReset().mockImplementation(async () => ({ profiles: [row(), rowB()], companyProfiles: env.companyProfiles }));
  api.loadHistory.mockReset().mockResolvedValue([]);
  api.saveProfile.mockReset();
  api.saveOtherProfile.mockReset().mockResolvedValue(undefined);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

describe("admin-only visibility", () => {
  const staff = { active: true, isAdmin: false, features: new Set(FEATURE_KEYS) };
  const admin = { active: true, isAdmin: true, features: new Set<string>() };
  it("sidebar (last in Admin), search pages, tab title and direct URL: admins only, even against an employee with every feature", () => {
    const adminGroup = buildSidebar(admin).groups.find((g) => g.key === "admin")!;
    expect(adminGroup.items.at(-3)).toMatchObject({ href: "/business-profiles", label: "Business Profiles", icon: "Building2" }); // then Google Workspace and Activity Log
    expect(buildSidebar(staff).groups.some((g) => g.items.some((i) => i.href === "/business-profiles"))).toBe(false);
    expect(pageEntries(admin).some((p) => p.href === "/business-profiles")).toBe(true);
    expect(pageEntries(staff).some((p) => p.href === "/business-profiles")).toBe(false);
    expect(titleFromPath("/business-profiles", buildSidebar(admin))).toBe("Business Profiles");
    expect(titleFromPath("/business-profiles", buildSidebar(staff))).not.toBe("Business Profiles");
    expect(pageRule("/business-profiles")).toEqual({ kind: "admin" });
    expect(allows(pageRule("/business-profiles"), admin, true)).toBe(true);
    expect(allows(pageRule("/business-profiles"), staff, true)).toBe(false);
  });
  it("the dashboard Admin card lists it only for admins", async () => {
    await render(createElement(CategoryCards, { groups: buildSidebar(admin).groups }));
    await click(host.querySelector("#dash-card-admin")!);
    expect(host.querySelector('a[href="/business-profiles"]')?.textContent).toContain("Business Profiles");
    await render(createElement(CategoryCards, { groups: buildSidebar(staff).groups }));
    expect(host.querySelector('a[href="/business-profiles"]')).toBeNull();
  });
});

describe("the profile form", () => {
  it("BotanIQals | MiniLeaf switch, grouped sections, required fields and where each field appears", async () => {
    await render(createElement(BusinessProfilesPage));
    expect([...host.querySelectorAll("[role=tab]")].map((t) => [t.textContent, t.getAttribute("aria-selected")])).toEqual([
      ["BotanIQals", "true"],
      ["MiniLeaf", "false"],
    ]);
    expect([...host.querySelectorAll("form legend")].map((l) => l.textContent)).toEqual(["Business", "Address", "Contact", "Primary contact", "Invoices", "Documents"]);
    const required = [...host.querySelectorAll("form [aria-required=true]")].map((e) => e.getAttribute("name"));
    expect(required).toEqual(["brand_name", "legal_name", "address_line1", "city", "state", "zip", "phone", "email"]);
    const help = (name: string) => document.getElementById(field(name).getAttribute("aria-describedby")!)!.textContent;
    expect(help("address_line1")).toContain("Shown on invoices, purchase orders and line sheets.");
    expect(help("contact_name")).toContain("Line sheets: the Contact box");
    expect(help("invoice_footer")).toContain("Invoices: small print");
    expect(help("po_footer")).toContain("Purchase orders");
    expect(field("brand_name").value).toBe("Brand A");
    await click(host.querySelector('[data-business-tab="minileaf"]')!);
    expect(env.replace).toEqual(["/business-profiles?business=minileaf"]);
  });

  it("shows the incomplete banner until the profile is complete", async () => {
    await render(createElement(BusinessProfilesPage));
    const banner = host.querySelector('[data-testid="incomplete-banner"]')!;
    expect(banner.textContent).toContain(INCOMPLETE_BANNER);
    expect(banner.textContent).toContain("Everything required is filled in: save to switch.");
    await typeInto(field("phone"), "");
    expect(host.querySelector('[data-testid="incomplete-banner"]')!.textContent).toContain("Still needed: Phone.");
    act(() => root.unmount());
    root = createRoot(host);
    api.loadProfilesPage.mockImplementation(async () => ({ profiles: [row({ completed_at: "2026-12-18T15:00:00Z" }), rowB()], companyProfiles: env.companyProfiles }));
    await render(createElement(BusinessProfilesPage));
    expect(host.querySelector('[data-testid="incomplete-banner"]')).toBeNull();
  });

  it("the preview shows the invoice, purchase order and line sheet parts live as the admin types", async () => {
    await render(createElement(BusinessProfilesPage));
    const inv = () => host.querySelector('[data-preview="invoice"]')!.textContent!;
    const po = () => host.querySelector('[data-preview="purchase-order"]')!.textContent!;
    const ls = () => host.querySelector('[data-preview="line-sheet"]')!.textContent!;
    expect(inv()).toContain("Brand A");
    expect(inv()).toContain("PO Box 1");
    await typeInto(field("brand_name"), "Brand Z");
    await typeInto(field("email"), "new@company-a.example.test");
    await typeInto(field("invoice_footer"), "Thanks for your order.");
    await typeInto(field("po_footer"), "Ship to the dock.");
    await typeInto(field("contact_email"), "sales@company-a.example.test");
    await typeInto(field("payable_to"), "Payables Z");
    expect(inv()).toContain("Brand Z");
    expect(inv()).toContain("Questions about this invoice? Contact new@company-a.example.test");
    expect(inv()).toContain("Thanks for your order.");
    expect(inv()).toContain("Payable to: Payables Z");
    expect(po()).toContain("Company A LLC \u2014 Ship to the dock.");
    expect(po()).toContain("new@company-a.example.test");
    expect(ls()).toContain("Brand Z");
    expect(ls()).toContain("sales@company-a.example.test");
  });

  it("refuses blank required fields inline, then saves with Save disabled while saving and a toast", async () => {
    const success = vi.spyOn(toast, "success").mockImplementation(() => 0);
    await render(createElement(BusinessProfilesPage));
    await typeInto(field("email"), "  ");
    await typeInto(field("website"), "company.example.test");
    await click(button("Save profile"));
    expect(api.saveProfile).not.toHaveBeenCalled();
    expect(host.textContent).toContain("General email is required.");
    expect(host.textContent).toContain("Start the website with http:// or https://.");
    expect(field("email").getAttribute("aria-invalid")).toBe("true");

    let finish: (r: BusinessProfileRow) => void = () => undefined;
    api.saveProfile.mockImplementation(() => new Promise((r) => (finish = r)));
    await typeInto(field("email"), "new@company-a.example.test");
    await typeInto(field("website"), "https://company-a.example.test");
    await click(button("Save profile"));
    const saving = button("Saving…");
    expect(saving.disabled).toBe(true);
    expect(api.saveProfile).toHaveBeenCalledWith(fakeSb, "botaniqals", expect.objectContaining({ email: "new@company-a.example.test", company_profile_id: "cp-a" }));
    await act(async () => finish(row({ email: "new@company-a.example.test", website: "https://company-a.example.test", completed_at: "2026-12-20T15:00:00Z" })));
    await flush();
    expect(success).toHaveBeenCalledWith("BotanIQals profile saved.");
    expect(button("Save profile").disabled).toBe(false);
    expect(host.querySelector('[data-testid="incomplete-banner"]')).toBeNull();
    expect(api.loadHistory).toHaveBeenCalledTimes(2);
  });

  it("shows the database's field messages inline", async () => {
    api.saveProfile.mockRejectedValue(new ProfileSaveError("Business profile not saved: check the highlighted fields.", { company_profile_id: "That purchase order profile is linked to the other business." }));
    await render(createElement(BusinessProfilesPage));
    await click(button("Save profile"));
    expect(host.textContent).toContain("Business profile not saved: check the highlighted fields.");
    expect(host.textContent).toContain("That purchase order profile is linked to the other business.");
  });

  it("warns before leaving with unsaved changes", async () => {
    await render(createElement(BusinessProfilesPage));
    const a = document.createElement("a");
    a.href = "/inventory";
    a.textContent = "Somewhere";
    a.addEventListener("click", (e) => e.preventDefault()); // jsdom can't navigate; the guard runs first (capture)
    document.body.appendChild(a);
    await click(a);
    expect(document.body.textContent).not.toContain(LEAVE_MESSAGE);
    await typeInto(field("city"), "Newtown");
    await click(a);
    expect(document.body.textContent).toContain(LEAVE_MESSAGE);
    a.remove();
  });

  it("asks before switching business with unsaved changes", async () => {
    await render(createElement(BusinessProfilesPage));
    await typeInto(field("city"), "Newtown");
    await click(host.querySelector('[data-business-tab="minileaf"]')!);
    expect(document.body.textContent).toContain(LEAVE_MESSAGE);
    expect(env.replace).toEqual([]);
  });
});

describe("per-document emails", () => {
  it("three optional fields in Contact, with where each appears", async () => {
    await render(createElement(BusinessProfilesPage));
    const contact = host.querySelector('[data-section="Contact"]')!;
    expect([...contact.querySelectorAll("[name]")].map((e) => e.getAttribute("name"))).toEqual(["phone", "email", "invoice_email", "purchase_order_email", "line_sheet_email"]);
    const help = (name: string) => document.getElementById(field(name).getAttribute("aria-describedby")!)!.textContent;
    expect(contact.querySelector('label[for="bp-invoice_email"]')!.textContent).toBe("Invoice email");
    expect(help("invoice_email")).toContain("Shown on invoices; leave blank to use the general email.");
    expect(help("purchase_order_email")).toContain("Shown on purchase orders; leave blank to use the general email.");
    expect(help("line_sheet_email")).toContain("Shown in the line sheet header; leave blank to use the general email.");
    for (const n of ["invoice_email", "purchase_order_email", "line_sheet_email"]) expect(field(n).getAttribute("aria-required")).toBeNull();
  });

  it("the preview shows the address each document prints, falling back to the general email", async () => {
    await render(createElement(BusinessProfilesPage));
    const text = (k: string) => host.querySelector(`[data-preview="${k}"]`)!.textContent!;
    for (const k of ["invoice", "purchase-order", "line-sheet"]) expect(text(k)).toContain("hello@company-a.example.test");
    await typeInto(field("invoice_email"), "billing@company-a.example.test");
    await typeInto(field("purchase_order_email"), "purchasing@company-a.example.test");
    expect(text("invoice")).toContain("Questions about this invoice? Contact billing@company-a.example.test");
    expect(text("invoice")).not.toContain("hello@company-a.example.test");
    expect(text("purchase-order")).toContain("purchasing@company-a.example.test");
    expect(text("purchase-order")).not.toContain("hello@company-a.example.test");
    expect(text("line-sheet")).toContain("hello@company-a.example.test");
    await typeInto(field("line_sheet_email"), "sheets@company-a.example.test");
    expect(text("line-sheet")).toContain("sheets@company-a.example.test");
    expect(text("line-sheet")).not.toContain("hello@company-a.example.test");
  });

  it("validates them, marks the form unsaved and sends them on save", async () => {
    vi.spyOn(toast, "success").mockImplementation(() => 0);
    api.saveProfile.mockResolvedValue(row({ invoice_email: "billing@company-a.example.test", completed_at: "x" }));
    await render(createElement(BusinessProfilesPage));
    await typeInto(field("invoice_email"), "billing@");
    expect(host.textContent).toContain("Unsaved changes");
    await click(button("Save profile"));
    expect(api.saveProfile).not.toHaveBeenCalled();
    expect(host.querySelector('[data-field="invoice_email"]')!.textContent).toContain("Enter a valid email address.");
    await typeInto(field("invoice_email"), "billing@company-a.example.test");
    await click(button("Save profile"));
    expect(api.saveProfile).toHaveBeenCalledWith(fakeSb, "botaniqals", expect.objectContaining({ invoice_email: "billing@company-a.example.test", purchase_order_email: "", line_sheet_email: "" }));
  });
});

describe("linking, history and other profiles", () => {
  it("lists the purchase order profiles to link and warns when not linked", async () => {
    env.search = "business=minileaf";
    await render(createElement(BusinessProfilesPage));
    const select = host.querySelector<HTMLSelectElement>("#bp-link")!;
    // The profile linked to BotanIQals isn't offered for MiniLeaf.
    expect([...select.options].map((o) => o.textContent)).toEqual(["Not linked", "MiniLeaf (ML-PO)", "Other Co (OTH-PO)"]);
    expect(host.querySelector('[data-testid="link-warning"]')!.textContent).toContain("Not linked");
    await typeInto(select, "cp-b");
    expect(host.querySelector('[data-testid="link-warning"]')).toBeNull();
    expect(host.querySelector('[data-testid="incomplete-banner"]')!.textContent).toContain("Still needed: Brand name, General email.");
  });

  it("history is collapsed and lists field, old and new values, who and when (New York), newest first", async () => {
    api.loadHistory.mockResolvedValue([
      { id: "h2", profile_id: "bp-a", field_name: "company_profile_id", old_value: null, new_value: "cp-a", changed_by_name: "Avery Admin", changed_at: "2026-12-18T20:30:00Z" },
      { id: "h1", profile_id: "bp-a", field_name: "email", old_value: "old@company-a.example.test", new_value: "hello@company-a.example.test", changed_by_name: "Avery Admin", changed_at: "2026-12-18T15:05:00Z" },
    ]);
    await render(createElement(BusinessProfilesPage));
    const details = host.querySelector<HTMLDetailsElement>('[data-testid="history"]')!;
    expect(details.open).toBe(false);
    const rows = [...details.querySelectorAll("tbody tr")].map((r) => [...r.querySelectorAll("td")].map((c) => c.textContent));
    expect(rows[0].slice(0, 4)).toEqual(["Linked purchase order profile", "(blank)", "BotanIQals", "Avery Admin"]);
    expect(rows[1].slice(0, 4)).toEqual(["General email", "old@company-a.example.test", "hello@company-a.example.test", "Avery Admin"]);
    expect(rows[1][4]).toMatch(/10:05/); // 15:05 UTC is 10:05 in New York
    expect(api.loadHistory).toHaveBeenCalledWith(fakeSb, "bp-a");
  });

  it("purchase order profiles linked to neither business are listed and editable with the same fields", async () => {
    api.loadProfilesPage.mockImplementation(async () => ({ profiles: [row(), rowB({ company_profile_id: "cp-b" })], companyProfiles: env.companyProfiles }));
    await render(createElement(BusinessProfilesPage));
    const section = host.querySelector('[data-other-profile="cp-o"]')!;
    expect(host.textContent).toContain("Other profiles used on purchase orders");
    expect(host.querySelectorAll("[data-other-profile]").length).toBe(1);
    const email = section.querySelector<HTMLInputElement>('[name="email"]')!;
    expect(email.value).toBe("other@example.test");
    await typeInto(email, "orders@other.example.test");
    await click([...section.querySelectorAll("button")].find((b) => b.textContent === "Save")!);
    expect(api.saveOtherProfile).toHaveBeenCalledWith(fakeSb, "cp-o", expect.objectContaining({ email: "orders@other.example.test", brand_name: "Other Co" }));
  });
});

describe("Purchase Order settings", () => {
  const full = (p: Record<string, unknown>) => ({
    address_line1: "1 Old Road", address_line2: null, city: "Oldtown", state: "DE", zip: "19701", country: null, phone: "(555) 010-0001", email: "old@example.test",
    website: null, accent_color: "#1a472a", default_buyer_name: null, default_buyer_title: null, default_buyer_phone: null, default_buyer_email: null,
    default_payment_terms: "Net 30", default_shipping_method: null, default_freight_terms: null, default_special_instructions: null, default_terms_text: null,
    footer_note: "Old footer", ship_to_default: { same_as_bill_to: true, name: "", contact_name: "", phone: "", address_line1: "", address_line2: "", city: "", state: "", zip: "", country: "", delivery_instructions: "" },
    created_at: "2026-01-01T00:00:00Z", ...p,
  });
  it("a linked profile's letterhead is read-only with the note; PO defaults stay editable and save without the letterhead", async () => {
    env.companyProfiles = [full(cpA), full(cpOther)];
    env.managed = ["cp-a"];
    await render(createElement(PoSettingsPage));
    const cards = [...host.querySelectorAll("section")];
    const linked = cards.find((c) => c.textContent!.includes("Under Company A LLC"))!;
    const other = cards.find((c) => c.textContent!.includes("Under Other Co LLC"))!;
    expect(linked.querySelector('[data-testid="managed-note"]')!.textContent).toContain("Managed in Business Profiles. Ask an admin to change it.");
    expect(linked.querySelector('[data-testid="managed-note"] a')?.getAttribute("href")).toBe("/business-profiles");
    expect(linked.querySelectorAll("[data-letterhead-readonly]").length).toBe(12);
    const ro = [...linked.querySelectorAll<HTMLInputElement>("[data-letterhead-readonly]")];
    expect(ro.every((i) => i.readOnly)).toBe(true);
    expect(other.querySelector('[data-testid="managed-note"]')).toBeNull();
    expect(other.querySelectorAll("[data-letterhead-readonly]").length).toBe(0);
    const terms = [...linked.querySelectorAll<HTMLInputElement>("input")].find((i) => i.value === "Net 30")!;
    expect(terms.readOnly).toBe(false);
    await typeInto(terms, "Net 15");
    await click([...linked.querySelectorAll("button")].find((b) => b.textContent === "Save changes")!);
    expect(env.updates).toHaveLength(1);
    expect(env.updates[0]).toMatchObject({ default_payment_terms: "Net 15", po_prefix: "KCG-PO" });
    for (const k of ["display_name", "legal_name", "address_line1", "email", "website", "footer_note"]) expect(env.updates[0]).not.toHaveProperty(k);
  });
  it("non-admins see the note without the link", async () => {
    env.isAdmin = false;
    env.companyProfiles = [full(cpA)];
    env.managed = ["cp-a"];
    await render(createElement(PoSettingsPage));
    expect(host.querySelector('[data-testid="managed-note"]')!.textContent).toContain("Ask an admin to change it.");
    expect(host.querySelector('[data-testid="managed-note"] a')).toBeNull();
  });
});

describe("Invoice settings", () => {
  const settings = {
    id: "s-a", company_profile_id: "cp-a", invoice_prefix: "KCG-INV", payable_to: "Old Payables", remit_line1: "1 Remit Way", remit_line2: null, remit_city: "Payville",
    remit_state: "DE", remit_zip: "19702", remit_country: null, payment_instructions: "Old instructions", default_terms_type: "net", default_net_days: 30,
    default_tax_rate_percent: 0, footer_note: "Old footer", product_scope: "botaniqals", updated_at: "2026-12-01T00:00:00Z", updated_by_name: null,
  };
  const docProfile = (over: Partial<DocumentProfile> = {}): DocumentProfile =>
    ({ ...row({ completed_at: "x" }), business_key: "botaniqals", is_complete: true, payable_to: "Payables A", payment_instructions: "ACH please", invoice_footer: "Thanks.", ...over }) as unknown as DocumentProfile;
  const boot = (profiles: DocumentProfile[]) => ({
    businesses: [{ ...cpA, address_line1: null, address_line2: null, city: null, state: null, zip: null, country: null, phone: null, email: null, website: null, accent_color: "#1a472a" }],
    settings: [settings], retailers: [], terms: [], products: [], invoiceStats: {}, documentProfiles: profiles,
  });
  it("payable-to, remit-to, payment instructions and footer are read-only from a complete profile; the rest stays editable", async () => {
    env.retail = boot([docProfile()]);
    await render(createElement(RetailSettingsPage));
    const box = host.querySelector('[data-testid="managed-payment"]')!;
    expect(box.textContent).toContain("Managed in Business Profiles.");
    expect(box.querySelector("a")?.getAttribute("href")).toBe("/business-profiles");
    const v = (k: string) => box.querySelector(`[data-managed-value="${k}"]`)!.textContent;
    expect([v("Make checks payable to"), v("Mail checks to"), v("Payment instructions"), v("Footer note")]).toEqual(["Payables A", "PO Box 1\nTestville, DE 19700", "ACH please", "Thanks."]);
    expect(host.querySelector('[name="cp-a-payable"]')).toBeNull();
    expect(host.querySelector('[name="cp-a-footer"]')).toBeNull();
    expect(host.querySelector<HTMLInputElement>('[name="cp-a-prefix"]')!.disabled).toBe(false);
  });
  it("before the profile is complete it shows the values invoices still use", async () => {
    env.retail = boot([docProfile({ is_complete: false })]);
    await render(createElement(RetailSettingsPage));
    const box = host.querySelector('[data-testid="managed-payment"]')!;
    expect(box.textContent).toContain("Until that profile is complete, invoices keep using these values saved here earlier.");
    expect(box.querySelector('[data-managed-value="Mail checks to"]')!.textContent).toBe("1 Remit Way\nPayville, DE 19702");
    expect(box.querySelector('[data-managed-value="Footer note"]')!.textContent).toBe("Old footer");
  });
});
