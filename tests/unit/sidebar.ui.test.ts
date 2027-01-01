// @vitest-environment jsdom
// The simplified sidebar: no BotanIQals or MiniLeaf headers, a Microgreens
// group with the former MiniLeaf pages, the current page's group open and
// the others closed, a remembered open/closed choice, an icon and a visible
// label on every item, count badges only above zero (matching the counts
// returned), accessible names with the counts, the narrow-width rule, the
// settings gear link, and the Dashboard's welcome title. Invented data only.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { buildSidebar } from "@/lib/access/catalog";

const env = vi.hoisted(() => ({
  pathname: "/fulfillments/pick-list",
  counts: {} as Record<string, number>,
  fetches: 0,
  me: null as Record<string, unknown> | null,
}));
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
vi.mock("next/navigation", () => ({ usePathname: () => env.pathname, useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));

import { Navigation } from "@/components/Navigation";
import Home from "@/app/client-page";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;
const adminMe = () => ({
  active: true,
  isAdmin: true,
  firstName: "Test",
  lastName: "Person",
  fullName: "Test Person",
  roles: ["Admin"],
  features: [],
  sidebar: buildSidebar({ active: true, isAdmin: true, features: new Set() }),
});
beforeEach(() => {
  localStorage.clear();
  env.pathname = "/fulfillments/pick-list";
  env.counts = {};
  env.fetches = 0;
  env.me = adminMe();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url === "/api/nav/badges") {
        env.fetches++;
        return { ok: true, json: async () => ({ ok: true, counts: env.counts }) };
      }
      return { ok: true, json: async () => ({}) };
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
const render = async (el = createElement(Navigation)) => {
  await act(async () => root.render(el));
  await flush();
};
// The desktop sidebar (the mobile menu is closed).
const aside = () => host.querySelector("aside")!;
const groupEl = (key: string) => aside().querySelector<HTMLElement>(`[data-nav-group="${key}"]`);
const groupButton = (key: string) => groupEl(key)!.querySelector("button")!;
const link = (href: string) => aside().querySelector<HTMLAnchorElement>(`a[data-nav-href="${href}"]`);

describe("sidebar structure", () => {
  it("no business headers; groups in order with Microgreens last holding the former MiniLeaf pages", async () => {
    await render();
    expect(aside().textContent).not.toContain("BotanIQals");
    expect(aside().textContent).not.toContain("MiniLeaf");
    const titles = [...aside().querySelectorAll("[data-nav-group] > button")].map((b) => b.textContent);
    expect(titles).toEqual(["Admin", "Production", "Inventory", "Fulfillment", "Compliance", "Marketing & Sales", "Microgreens"]);
    await act(async () => groupButton("microgreens").click());
    expect([...groupEl("microgreens")!.querySelectorAll("a")].map((a) => a.textContent)).toEqual([
      "Microgreens Guide",
      "Yield Logging",
      "Microgreens Optimization",
    ]);
  });

  it("the current page's group is open and the others are closed; the choice is remembered", async () => {
    await render();
    expect(groupButton("fulfillment").getAttribute("aria-expanded")).toBe("true");
    for (const key of ["production", "inventory", "compliance", "marketing_sales", "microgreens", "admin"]) {
      expect(groupButton(key).getAttribute("aria-expanded")).toBe("false");
    }
    expect(link("/fulfillments/pick-list")!.getAttribute("aria-current")).toBe("page");
    await act(async () => groupButton("compliance").click());
    expect(groupButton("compliance").getAttribute("aria-expanded")).toBe("true");
    expect(JSON.parse(localStorage.getItem("kcg-erp-sidebar-groups")!)).toMatchObject({ compliance: true });

    // Reload: Compliance comes back open; navigating into Inventory opens it too.
    act(() => root.unmount());
    root = createRoot(host);
    await render();
    expect(groupButton("compliance").getAttribute("aria-expanded")).toBe("true");
    env.pathname = "/inventory";
    await render();
    expect(groupButton("inventory").getAttribute("aria-expanded")).toBe("true");
  });

  it("every item has an icon and a visible label", async () => {
    await render();
    for (const key of ["production", "inventory", "compliance", "marketing_sales", "microgreens", "admin"]) await act(async () => groupButton(key).click());
    const links = [...aside().querySelectorAll<HTMLAnchorElement>("nav a")];
    expect(links.length).toBe(32); // Dashboard + 31 group pages (Lot Traceability, Ops Metrics, Business Profiles, Google Workspace and Activity Log added)
    for (const a of links) {
      const icon = a.querySelector("svg[data-icon]");
      expect(icon, a.href).not.toBeNull();
      expect(icon!.getAttribute("aria-hidden")).toBe("true");
      expect(a.querySelector("span")!.textContent!.trim().length).toBeGreaterThan(0);
    }
    expect(link("/")!.textContent).toBe("Dashboard");
  });
});

describe("Admin group", () => {
  it("Dashboard is alone at the top; Schedule, Alerts, Notification Settings, Employees, Ops Metrics, Business Profiles, Google Workspace and Activity Log are in Admin, in that order", async () => {
    env.pathname = "/schedule";
    await render();
    const nav = aside().querySelector("nav")!;
    const topLinks = [...nav.children].filter((el) => el.tagName === "A").map((a) => a.textContent);
    expect(topLinks).toEqual(["Dashboard"]);
    expect(groupButton("admin").getAttribute("aria-expanded")).toBe("true"); // the current page's group
    expect([...groupEl("admin")!.querySelectorAll("a")].map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
      ["Schedule", "/schedule"],
      ["Alerts", "/notifications"],
      ["Notification Settings", "/settings/notifications"],
      ["Employees", "/employees"],
      ["Ops Metrics", "/ops-metrics"],
      ["Business Profiles", "/business-profiles"],
      ["Google Workspace", "/google-workspace"],
      ["Activity Log", "/activity-log"],
    ]);
  });

  it("an employee without Admin sees only Schedule and Alerts there", async () => {
    env.me = { ...adminMe(), isAdmin: false, sidebar: buildSidebar({ active: true, isAdmin: false, features: new Set() }) };
    env.pathname = "/notifications";
    await render();
    expect([...aside().querySelectorAll("[data-nav-group] > button")].map((b) => b.textContent)).toEqual(["Admin"]);
    expect([...groupEl("admin")!.querySelectorAll("a")].map((a) => a.textContent)).toEqual(["Schedule", "Alerts"]);
  });
});

describe("count badges", () => {
  it("only above zero, matching the counts, with the counts in the accessible name", async () => {
    env.counts = { pickList: 0, readyToShip: 3, flagged: 2 };
    await render();
    const pill = (href: string, key: string) => link(href)!.querySelector(`[data-badge="${key}"]`);
    expect(pill("/fulfillments/pick-list", "pickList")).toBeNull();
    expect(link("/fulfillments/pick-list")!.getAttribute("aria-label")).toBeNull();
    expect(pill("/fulfillments", "readyToShip")!.textContent).toBe("3");
    expect(pill("/fulfillments", "flagged")!.textContent).toBe("2");
    expect(pill("/fulfillments", "flagged")!.className).toContain("bg-red-600");
    expect(pill("/fulfillments", "readyToShip")!.className).toContain("bg-pill-neutral");
    expect(link("/fulfillments")!.getAttribute("aria-label")).toBe("Fulfillments, 3 ready to ship, 2 flagged");
    expect(link("/fulfillments")!.querySelector("[data-badge]")!.parentElement!.getAttribute("aria-hidden")).toBe("true");
  });

  it("99+ above 99, and refetches when a page asks (after the Pick List loads)", async () => {
    env.counts = { pickList: 120 };
    await render();
    expect(link("/fulfillments/pick-list")!.querySelector('[data-badge="pickList"]')!.textContent).toBe("99+");
    const before = env.fetches;
    env.counts = { pickList: 4 };
    await act(async () => window.dispatchEvent(new Event("kcg:nav-badges-refresh")));
    await flush();
    expect(env.fetches).toBe(before + 1);
    expect(link("/fulfillments/pick-list")!.querySelector('[data-badge="pickList"]')!.textContent).toBe("4");
  });

  it("at the narrowest width a row with a red pill keeps only the red one", async () => {
    localStorage.setItem("kcg-erp-sidebar-width", "190");
    env.counts = { readyToShip: 3, flagged: 2 };
    await render();
    expect(link("/fulfillments")!.querySelector('[data-badge="readyToShip"]')).toBeNull();
    expect(link("/fulfillments")!.querySelector('[data-badge="flagged"]')).not.toBeNull();
    expect(link("/fulfillments")!.getAttribute("aria-label")).toBe("Fulfillments, 3 ready to ship, 2 flagged");
  });

  it("no badge requests or pills for someone without the features", async () => {
    env.me = { ...adminMe(), isAdmin: false, sidebar: buildSidebar({ active: true, isAdmin: false, features: new Set(["compliance.sops"]) }) };
    env.counts = { pickList: 5 };
    await render();
    expect(env.fetches).toBe(0);
    expect(aside().querySelector("[data-badge]")).toBeNull();
  });
});

describe("account block and dashboard", () => {
  it("the name and gear link to /account with the tooltip and accessible name; Log out stays", async () => {
    await render();
    const a = aside().querySelector<HTMLAnchorElement>('[data-testid="account-link"]')!;
    expect(a.getAttribute("href")).toBe("/account");
    expect(a.getAttribute("title")).toBe("Account settings");
    expect(a.getAttribute("aria-label")).toBe("Account settings (Test Person)");
    expect(a.textContent).toBe("Test Person");
    expect(a.querySelector('[data-testid="account-gear"]')).not.toBeNull();
    expect(a.className).toContain("focus-visible:ring-2");
    expect([...aside().querySelectorAll("button")].some((b) => b.textContent === "Log out")).toBe(true);
  });

  it("the dashboard says Welcome with the first name", async () => {
    await render(createElement(Home));
    expect(host.querySelector('[data-testid="dashboard-title"]')!.textContent).toBe("Welcome, Test");
    expect(host.textContent).not.toContain("Production Dashboard");
  });
});
