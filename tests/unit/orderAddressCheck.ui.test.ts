// @vitest-environment jsdom
// Fulfillment order page: the new top layout (Customer card with the
// address and two buttons on the left, Package card on the right, no
// Package card further down), and Generate Label waiting for the Google
// Maps address check (enabled after the link is clicked, disabled again
// after the address is edited and saved). Supabase, Shopify and the
// routes are mocked. Invented data only.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const state = vi.hoisted(() => ({
  rpcCalls: [] as Array<{ fn: string; args: Record<string, unknown> }>,
  verification: null as null | { verifiedAt: string; verifiedByFirstName: string; hash: string },
}));

const ADDRESS = {
  name: "Customer A",
  address1: "100 Example Street",
  address2: null,
  city: "Testville",
  province: "DE",
  zip: "19700",
  country: "US",
  phone: null,
};
const ORDER = {
  orderId: "TEST-1001",
  name: "#TEST1001",
  createdAt: "2026-12-01T15:00:00Z",
  customerName: "Customer A",
  customerEmail: "customer-a@example.test",
  customerPhone: null,
  shippingAddress: ADDRESS,
  shippingMethodTitle: "Standard",
  lineItems: [],
  totalProductWeightOz: 4,
};

const tables: Record<string, unknown> = {
  package_presets: [{ id: "pp1", nickname: "Box A", length_in: 6, width_in: 4, height_in: 2, tare_weight_oz: 1, max_points: null }],
  variant_component_map: [],
  products: [],
  product_packaging_rules: [],
  order_packaging: null,
  staging_box_assignments: null,
  order_status: { status: "picked", is_flagged: false },
  fulfillment_log: [],
};
const fakeSupabase = vi.hoisted(() => ({
  from: (table: string) => {
    const c: Record<string, unknown> = {};
    for (const m of ["select", "eq", "order", "is", "in", "limit"]) c[m] = () => c;
    const result = () => ({ data: tables[table] ?? null, error: null });
    c.maybeSingle = async () => result();
    c.then = (resolve: (v: unknown) => void) => resolve(result());
    return c;
  },
  rpc: async (fn: string, args: Record<string, unknown>) => {
    // Ops Metrics "order opened" (fire and forget on load) is checked in opsMetrics tests.
    if (fn === "record_ops_event") return { data: true, error: null };
    state.rpcCalls.push({ fn, args });
    return { data: { verified_at: "2026-12-04T20:15:00Z", verified_by_first_name: "Tester" }, error: null };
  },
  auth: { getSession: async () => ({ data: { session: { access_token: "token" } } }) },
}));
const fakeUser = { id: "u1" };

vi.mock("@/components/InstantProvider", () => ({ useSupabase: () => ({ user: fakeUser, supabase: fakeSupabase, isLoading: false }) }));
vi.mock("@/components/AuthGuard", () => ({ AuthGuard: ({ children }: { children: unknown }) => children }));
vi.mock("@/components/access/AccessProvider", () => ({
  useAccess: () => ({ has: () => true, hasAny: () => true, me: { fullName: "Test Packer", active: true, isAdmin: true }, loading: false }),
}));
vi.mock("next/navigation", () => ({ useParams: () => ({ orderId: "TEST-1001" }), useRouter: () => ({ push: vi.fn() }) }));

import OrderPage from "@/app/fulfillments/[orderId]/client-page";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;
let currentAddress = { ...ADDRESS };

beforeEach(() => {
  state.rpcCalls = [];
  state.verification = null;
  currentAddress = { ...ADDRESS };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const json = (body: unknown, ok = true) => ({ ok, json: async () => body });
      if (url.endsWith("/update-address")) {
        const b = JSON.parse(String(init?.body));
        currentAddress = { ...currentAddress, ...b, address2: b.address2 || null };
        return json({ ok: true, shippingAddress: currentAddress });
      }
      if (url.endsWith("/batches")) return json({ picks: [], plan: null });
      if (url.endsWith("/TEST-1001")) return json({ ok: true, order: { ...ORDER, shippingAddress: currentAddress }, addressVerification: state.verification });
      return json({});
    }),
  );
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
const byText = (sel: string, text: string) =>
  [...host.querySelectorAll<HTMLElement>(sel)].find((e) => e.textContent?.trim() === text) ?? null;
const generateButton = () => byText('[data-testid="package-card"] button', "Generate Label") as HTMLButtonElement;

async function renderPage() {
  await act(async () => root.render(createElement(OrderPage)));
  await flush();
  await flush();
}

describe("order page layout", () => {
  it("Customer card with the address and two buttons on the left, Package card on the right, none at the bottom", async () => {
    await renderPage();
    const top = host.querySelector('[data-testid="order-top-cards"]')!;
    const cards = [...top.children] as HTMLElement[];
    expect(cards.map((c) => c.dataset.testid)).toEqual(["customer-card", "package-card"]);
    const customer = cards[0];
    expect(customer.querySelector("h2")?.textContent).toBe("Customer");
    expect(customer.textContent).toContain("customer-a@example.test");
    expect(customer.querySelector("h3")?.textContent).toBe("Shipping Address");
    expect(customer.querySelector("address")?.textContent).toContain("100 Example Street");
    const link = customer.querySelector<HTMLAnchorElement>('[data-testid="maps-check-link"]')!;
    expect(link.textContent).toContain("Check address on Google Maps");
    expect(link.target).toBe("_blank");
    expect(link.rel).toBe("noopener noreferrer");
    expect(link.href).toContain("https://www.google.com/maps/search/?api=1&query=100%20Example%20Street");
    expect(byText('[data-testid="customer-card"] button', "Edit")).not.toBeNull();
    expect(cards[1].querySelector("h2")?.textContent).toBe("Package");
    expect(cards[1].textContent).toContain("Total parcel weight");
    expect(cards[1].textContent).toContain("Mark Fulfilled");
    const packageHeadings = [...host.querySelectorAll("h2")].filter((h) => h.textContent === "Package");
    expect(packageHeadings).toHaveLength(1);
    expect(host.querySelectorAll('[data-testid="package-card"]')).toHaveLength(1);
  });
});

describe("Generate Label waits for the Google Maps check", () => {
  it("disabled until the link is clicked, enabled after, disabled again after the address is edited and saved", async () => {
    await renderPage();
    expect(generateButton().disabled).toBe(true);
    expect(host.querySelector('[data-testid="address-check-needed"]')?.textContent).toBe("Check the address on Google Maps first.");

    const link = host.querySelector<HTMLAnchorElement>('[data-testid="maps-check-link"]')!;
    link.addEventListener("click", (e) => e.preventDefault()); // jsdom cannot open tabs
    await act(async () => link.click());
    await flush();
    expect(state.rpcCalls).toHaveLength(1);
    expect(state.rpcCalls[0].fn).toBe("mark_order_address_verified");
    expect(state.rpcCalls[0].args.p_order_id).toBe("TEST-1001");
    expect(String(state.rpcCalls[0].args.p_address_hash)).toMatch(/^a1:/);
    expect(generateButton().disabled).toBe(false);
    expect(host.querySelector('[data-testid="address-check-needed"]')).toBeNull();
    expect(host.querySelector('[data-testid="address-check-status"]')?.textContent).toMatch(/^Address checked by Tester on 12\/4\/2026, 3:15 PM$/);

    // Edit: the address becomes fields; the Maps button is disabled while there are unsaved changes.
    await act(async () => byText("button", "Edit")!.click());
    const zip = host.querySelector<HTMLInputElement>('input[placeholder="ZIP"]')!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      setter.call(zip, "19701");
      zip.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const mapsWhileEditing = byText('[data-testid="address-edit"] button', "Check address on Google Maps") as HTMLButtonElement;
    expect(mapsWhileEditing.disabled).toBe(true);

    await act(async () => byText("button", "Save Address")!.click());
    await flush();
    expect(host.querySelector('[data-testid="address-text"]')?.textContent).toContain("19701");
    expect(generateButton().disabled).toBe(true);
    expect(host.querySelector('[data-testid="address-check-needed"]')).not.toBeNull();
  });

  it("an earlier check for the same address counts after a reload", async () => {
    const { addressHash } = await import("@/lib/addressCheck");
    state.verification = { verifiedAt: "2026-12-04T20:15:00Z", verifiedByFirstName: "Tester", hash: addressHash(ADDRESS) };
    await renderPage();
    expect(generateButton().disabled).toBe(false);
  });
});
