// @vitest-environment jsdom
// Pages indented under their sidebar group: every group's pages sit in an
// indented list (ul/li) with a guide line on the left, Dashboard is not
// indented, the active highlight and right-aligned badges stay, and the group
// headers are unchanged. Plus the Marketing Hub short description counter
// ("212 / 300") and its limit message (typed text is never cut, saving waits
// over the limit). Invented data only.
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
const growthApi = vi.hoisted(() => ({ saveProfileApi: vi.fn(async () => ({ ok: true })) }));
vi.mock("@/lib/growth/client", async (orig) => ({ ...(await orig<typeof import("@/lib/growth/client")>()), ...growthApi }));
vi.mock("next/navigation", () => ({ usePathname: () => env.pathname, useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));

import { Navigation } from "@/components/Navigation";
import { ProfileDialog } from "@/components/growth/MarketingTabs";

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
const render = async (el: React.ReactElement = createElement(Navigation)) => {
  await act(async () => root.render(el));
  await flush();
};
// The desktop sidebar (the mobile menu is closed).
const aside = () => host.querySelector("aside")!;
const groupEl = (key: string) => aside().querySelector<HTMLElement>(`[data-nav-group="${key}"]`);
const groupButton = (key: string) => groupEl(key)!.querySelector("button")!;
const link = (href: string) => aside().querySelector<HTMLAnchorElement>(`a[data-nav-href="${href}"]`);

const HEADER_CLASS =
  "flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-left text-[11px] font-semibold uppercase tracking-wide text-fg hover:bg-surface-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600";
const GROUPS = ["admin", "production", "inventory", "fulfillment", "compliance", "marketing_sales", "microgreens"];
const openAll = async () => {
  for (const key of GROUPS) if (groupButton(key).getAttribute("aria-expanded") !== "true") await act(async () => groupButton(key).click());
};

describe("indented pages under each group", () => {
  it("every group's pages are an indented list with a guide line; Dashboard is not indented", async () => {
    await render();
    await openAll();
    for (const key of GROUPS) {
      const list = groupEl(key)!.querySelector<HTMLUListElement>(":scope > ul")!;
      expect(list, key).not.toBeNull();
      expect(list.id).toBe(groupButton(key).getAttribute("aria-controls"));
      // 15 px margin + 1 px line + 4 px padding = 20 px from the header's left edge.
      for (const c of ["ml-[15px]", "border-l", "border-input-border", "pl-1"]) expect(list.classList.contains(c), `${key} ${c}`).toBe(true);
      const items = [...list.children];
      expect(items.length).toBeGreaterThan(0);
      for (const li of items) {
        expect(li.tagName).toBe("LI");
        expect(li.querySelector("a[data-nav-href]")).not.toBeNull();
      }
    }
    const dash = link("/")!;
    expect(dash.closest("ul")).toBeNull();
    expect(dash.closest("[data-nav-group]")).toBeNull();
  });

  it("the active page highlights its row from the indented position; badges stay at the right", async () => {
    env.counts = { pickList: 4 };
    await render();
    const active = link("/fulfillments/pick-list")!;
    expect(active.getAttribute("aria-current")).toBe("page");
    expect(active.parentElement!.tagName).toBe("LI");
    expect(active.closest("ul")!.classList.contains("ml-[15px]")).toBe(true);
    for (const c of ["flex", "bg-emerald-700", "text-white", "min-h-[34px]", "focus-visible:ring-2"]) expect(active.classList.contains(c), c).toBe(true);
    const label = active.querySelector("span")!;
    expect(label.classList.contains("flex-1")).toBe(true); // fills the row, pushing badges right
    expect(label.classList.contains("break-words")).toBe(true); // long names wrap inside the indent
    const badge = active.querySelector('[data-badge="pickList"]')!;
    expect(badge.textContent).toBe("4");
    expect(active.lastElementChild!.contains(badge)).toBe(true);
    expect(link("/fulfillments")!.classList.contains("bg-emerald-700")).toBe(false);
  });

  it("group headers are unchanged: icon, uppercase label, chevron, aria-expanded", async () => {
    await render();
    for (const key of GROUPS) {
      const b = groupEl(key)!.querySelector(":scope > button")!;
      expect(b.className).toBe(HEADER_CLASS);
      expect(b.getAttribute("aria-expanded")).toMatch(/^(true|false)$/);
      expect(b.querySelectorAll("svg").length).toBeGreaterThanOrEqual(2); // group icon and chevron
      expect(b.closest("ul")).toBeNull();
    }
    await act(async () => groupButton("compliance").click());
    expect(groupButton("compliance").getAttribute("aria-expanded")).toBe("true");
    await act(async () => groupButton("compliance").click());
    expect(groupEl("compliance")!.querySelector("ul")).toBeNull();
  });
});

describe("Marketing Hub short description", () => {
  const typeInto = async (el: HTMLTextAreaElement, value: string) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    await act(async () => {
      setter.call(el, value);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  const dialog = async () => {
    await render(
      createElement(ProfileDialog, {
        productName: "Product A",
        productId: "fp-a",
        profile: null,
        images: [],
        words: [],
        onClose: () => undefined,
        onSaved: () => undefined,
      }),
    );
    return host.querySelector<HTMLTextAreaElement>('textarea[name="p-short"]')!;
  };
  const counter = () => host.querySelector<HTMLElement>("#p-short-counter")!;

  it("shows a live \"212 / 300\" counter under the field", async () => {
    const field = await dialog();
    expect(field.hasAttribute("maxlength")).toBe(false);
    expect(counter().textContent).toBe("0 / 300");
    await typeInto(field, "a".repeat(212));
    expect(counter().textContent).toBe("212 / 300");
    expect(counter().getAttribute("aria-live")).toBe("polite");
    await typeInto(field, `  ${"a".repeat(212)}  `);
    expect(counter().textContent).toBe("212 / 300"); // surrounding spaces don't count
  });

  it("says when the limit is reached, never cuts typed text, and won't save over the limit", async () => {
    growthApi.saveProfileApi.mockClear();
    const field = await dialog();
    await typeInto(field, "b".repeat(300));
    expect(counter().dataset.state).toBe("at_limit");
    expect(counter().textContent).toContain("Limit reached: 300 characters.");
    await typeInto(field, "b".repeat(305));
    expect(field.value.length).toBe(305); // not cut
    expect(counter().dataset.state).toBe("over");
    expect(counter().textContent).toContain("305 / 300");
    expect(counter().textContent).toContain("5 characters over the 300 limit. Shorten it to save.");
    const save = [...host.querySelectorAll("button")].find((b) => b.textContent === "Save profile")!;
    await act(async () => save.click());
    expect(growthApi.saveProfileApi).not.toHaveBeenCalled();
    expect(host.textContent).toContain("Short description: 5 characters over the 300 limit. Shorten it to save.");
    expect(field.value.length).toBe(305);
    await typeInto(field, "b".repeat(300));
    await act(async () => save.click());
    expect(growthApi.saveProfileApi).toHaveBeenCalledTimes(1);
  });
});
