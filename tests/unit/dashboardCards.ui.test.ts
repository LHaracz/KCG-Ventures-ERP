// @vitest-environment jsdom
// Dashboard category cards: seven cards in sidebar order, collapsed by
// default, toggling with click, Enter and Space (aria-expanded follows),
// pages listed in sidebar order with their descriptions, the page count and
// badges matching the sidebar, a limited employee seeing only their cards
// and pages, remembered open cards, and no more MiniLeaf / BotanIQals
// sections. Invented data only.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { buildSidebar } from "@/lib/access/catalog";

const env = vi.hoisted(() => ({ counts: {} as Record<string, number>, me: null as Record<string, unknown> | null }));
const fakeSupabase = vi.hoisted(() => ({
  auth: { getSession: async () => ({ data: { session: { access_token: "token" } } }), signOut: async () => ({}) },
  from: () => {
    const c: Record<string, unknown> = {};
    for (const m of ["select", "eq", "in", "order", "is", "limit"]) c[m] = () => c;
    c.maybeSingle = async () => ({ data: null, error: null });
    c.then = (resolve: (v: unknown) => void) => resolve({ data: [], error: null });
    return c;
  },
}));
const fakeUser = vi.hoisted(() => ({ id: "u1", email: "test.person@example.test" }));
vi.mock("@/components/InstantProvider", () => ({ useSupabase: () => ({ user: fakeUser, supabase: fakeSupabase, isLoading: false }) }));
vi.mock("@/components/AuthGuard", () => ({ AuthGuard: ({ children }: { children: unknown }) => children }));
vi.mock("@/components/access/AccessProvider", () => ({ useAccess: () => ({ me: env.me, has: () => false, hasAny: () => false, loading: false }) }));
vi.mock("next/navigation", () => ({ usePathname: () => "/", useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));

import Home from "@/app/client-page";
import { Navigation } from "@/components/Navigation";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;
const meFor = (features: string[], isAdmin = false) => ({
  active: true,
  isAdmin,
  firstName: "Test",
  lastName: "Person",
  fullName: "Test Person",
  roles: [],
  features,
  sidebar: buildSidebar({ active: true, isAdmin, features: new Set(features) }),
});
beforeEach(() => {
  localStorage.clear();
  env.counts = {};
  env.me = meFor([], true);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) =>
      url === "/api/nav/badges"
        ? { ok: true, json: async () => ({ ok: true, counts: env.counts }) }
        : { ok: true, json: async () => ({}) },
    ),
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
const render = async (el: ReturnType<typeof createElement> = createElement(Home)) => {
  await act(async () => root.render(el));
  await flush();
};
const cards = () => [...host.querySelectorAll<HTMLElement>("[data-card]")];
const header = (key: string) => host.querySelector<HTMLButtonElement>(`[data-card="${key}"] > button`)!;
const pages = (key: string) =>
  [...host.querySelectorAll<HTMLAnchorElement>(`[data-card="${key}"] a`)].map((a) => a.getAttribute("href"));

describe("dashboard category cards", () => {
  it("seven cards in sidebar order, collapsed, and no MiniLeaf or BotanIQals sections", async () => {
    await render();
    expect(cards().map((c) => c.querySelector("button span.flex-1")!.textContent)).toEqual([
      "Admin",
      "Production",
      "Inventory",
      "Fulfillment",
      "Compliance",
      "Marketing & Sales",
      "Microgreens",
    ]);
    for (const c of cards()) {
      const b = c.querySelector("button")!;
      expect(b.getAttribute("aria-expanded")).toBe("false");
      expect(document.getElementById(b.getAttribute("aria-controls")!)).toBeNull();
    }
    expect(host.textContent).not.toContain("BotanIQals");
    expect(host.textContent).not.toContain("MiniLeaf");
  });

  it("toggles with click, Enter and Space, and lists pages in sidebar order with descriptions", async () => {
    await render();
    await act(async () => header("production").click());
    expect(header("production").getAttribute("aria-expanded")).toBe("true");
    const panel = document.getElementById(header("production").getAttribute("aria-controls")!)!;
    expect(panel.getAttribute("role")).toBe("region");
    expect(panel.getAttribute("aria-labelledby")).toBe(header("production").id);
    expect(pages("production")).toEqual(["/calibration", "/products", "/formulation", "/cycles", "/production-optimization"]);
    expect(panel.textContent).toContain("Formulas, versions, test batches and margins.");
    await act(async () => header("production").click());
    expect(header("production").getAttribute("aria-expanded")).toBe("false");

    await act(async () => header("admin").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    expect(header("admin").getAttribute("aria-expanded")).toBe("true");
    expect(pages("admin")).toEqual(["/schedule", "/notifications", "/settings/notifications", "/employees", "/ops-metrics", "/business-profiles", "/google-workspace", "/activity-log"]);
    await act(async () => header("microgreens").dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true })));
    expect(header("microgreens").getAttribute("aria-expanded")).toBe("true");
    expect(header("admin").getAttribute("aria-expanded")).toBe("true"); // several open at once
    expect(host.querySelector(`[data-card="microgreens"]`)!.textContent).toContain("Log fresh and dried yields per tray and microgreen.");

    // Remembered in this browser, separately from the sidebar.
    expect(JSON.parse(localStorage.getItem("kcg-erp-dashboard-cards")!)).toMatchObject({ admin: true, microgreens: true, production: false });
    expect(localStorage.getItem("kcg-erp-sidebar-groups")).toBeNull();
    act(() => root.unmount());
    root = createRoot(host);
    await render();
    expect(header("admin").getAttribute("aria-expanded")).toBe("true");
    expect(header("production").getAttribute("aria-expanded")).toBe("false");
  });

  it("the page count and badges match the sidebar", async () => {
    env.counts = { pickList: 4, readyToShip: 3, flagged: 2 };
    await render(createElement("div", null, createElement(Navigation), createElement(Home)));
    const sidebarGroups = (env.me as ReturnType<typeof meFor>).sidebar.groups;
    for (const g of sidebarGroups) {
      const n = g.items.length;
      expect(host.querySelector(`[data-card="${g.key}"] [data-testid="card-count"]`)!.textContent).toBe(`${n} ${n === 1 ? "page" : "pages"}`);
    }
    await act(async () => header("fulfillment").click());
    await act(async () => host.querySelector<HTMLButtonElement>('aside [data-nav-group="fulfillment"] > button')!.click());
    const row = (href: string) => host.querySelector(`[data-card="fulfillment"] a[href="${href}"]`)!;
    const side = (href: string) => host.querySelector(`aside a[data-nav-href="${href}"]`)!;
    for (const [href, key] of [
      ["/fulfillments", "readyToShip"],
      ["/fulfillments", "flagged"],
      ["/fulfillments/pick-list", "pickList"],
    ]) {
      const a = row(href).querySelector(`[data-badge="${key}"]`)!;
      const b = side(href).querySelector(`[data-badge="${key}"]`)!;
      expect(a.textContent).toBe(b.textContent);
      expect(a.className).toBe(b.className);
    }
    expect(row("/fulfillments").textContent).toContain("Fulfillments, 3 ready to ship, 2 flagged");
  });

  it("a limited employee sees only their cards and pages", async () => {
    env.me = meFor(["fulfillment.pick_list", "minileaf.guide"]);
    await render();
    expect(cards().map((c) => c.dataset.card)).toEqual(["admin", "fulfillment", "microgreens"]);
    for (const key of ["fulfillment", "microgreens", "admin"]) await act(async () => header(key).click());
    expect(pages("fulfillment")).toEqual(["/fulfillments/pick-list"]);
    expect(pages("microgreens")).toEqual(["/microgreens"]);
    expect(pages("admin")).toEqual(["/schedule", "/notifications"]);
    expect(host.querySelector('[data-card="admin"] [data-testid="card-count"]')!.textContent).toBe("2 pages");

    env.me = meFor([]);
    act(() => root.unmount());
    root = createRoot(host);
    await render();
    expect(cards().map((c) => c.dataset.card)).toEqual(["admin"]);
  });
});
