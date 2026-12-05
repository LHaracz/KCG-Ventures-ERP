// @vitest-environment jsdom
// Account Settings: the page shows email, role and the password form; the
// sidebar's account name links to /account and has no Change password link
// (Log out stays); the Light / Dark switch puts the dark class on the page,
// is remembered after a reload (cookie and localStorage), and is announced.
// Supabase and access are mocked. Invented data only.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const state = vi.hoisted(() => ({
  me: {
    active: true, status: "active", isAdmin: false, features: [], roles: ["Packer", "Receiver"],
    firstName: "Test", lastName: "Person", fullName: "Test Person", accountId: "a1",
    sidebar: { top: [], employees: null, sections: [] },
  } as Record<string, unknown>,
}));
const fakeUser = { id: "u1", email: "test.person@example.test" };
const fakeSupabase = vi.hoisted(() => ({ auth: { signOut: async () => ({}), getSession: async () => ({ data: { session: null } }) } }));
vi.mock("@/components/InstantProvider", () => ({ useSupabase: () => ({ user: fakeUser, supabase: fakeSupabase, isLoading: false }) }));
vi.mock("@/components/AuthGuard", () => ({ AuthGuard: ({ children }: { children: unknown }) => children }));
vi.mock("@/components/access/AccessProvider", () => ({ useAccess: () => ({ me: state.me, has: () => true, hasAny: () => true, loading: false }) }));
vi.mock("next/navigation", () => ({ usePathname: () => "/account", useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
vi.mock("@/lib/supabaseClient", () => ({ supabase: fakeSupabase }));

import AccountPage from "@/app/account/client-page";
import { Navigation } from "@/components/Navigation";
import { THEME_INIT_SCRIPT, THEME_KEY } from "@/lib/theme";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;
const clearCookie = () => (document.cookie = `${THEME_KEY}=; Path=/; Max-Age=0`);
beforeEach(() => {
  localStorage.clear();
  clearCookie();
  document.documentElement.className = "";
  document.documentElement.style.colorScheme = "";
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});
const render = (el: ReturnType<typeof createElement>) => act(async () => root.render(el));
const radio = (label: string) =>
  [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find((b) => b.textContent?.includes(label))!;
/** A reload: the page loses its class, then the head script runs again. */
const reload = () => {
  document.documentElement.className = "";
  document.documentElement.style.colorScheme = "";
  new Function(THEME_INIT_SCRIPT)();
};

describe("Account Settings page", () => {
  it("shows name, email, roles and the password form", async () => {
    await render(createElement(AccountPage));
    const details = host.querySelector('[data-testid="account-details"]')!.textContent!;
    expect(details).toContain("Test Person");
    expect(details).toContain("test.person@example.test");
    expect(details).toContain("RolesPacker, Receiver");
    const form = host.querySelector('[data-testid="password-card"] [data-testid="set-password-form"]');
    expect(form).not.toBeNull();
    expect(form!.querySelector("#new-password")).not.toBeNull();
    expect(form!.querySelector("#confirm-password")).not.toBeNull();
    expect(host.querySelector('[data-testid="password-checklist"]')!.textContent).toContain("11");
  });

  it("shows Admin for admins", async () => {
    state.me = { ...state.me, isAdmin: true, roles: ["Admin"] };
    await render(createElement(AccountPage));
    expect(host.querySelector('[data-testid="account-details"]')!.textContent).toContain("RoleAdmin");
    state.me = { ...state.me, isAdmin: false, roles: ["Packer", "Receiver"] };
  });
});

describe("sidebar account block", () => {
  it("links the account name to /account, has no Change password link, keeps Log out", async () => {
    await render(createElement(Navigation));
    const links = [...host.querySelectorAll<HTMLAnchorElement>('[data-testid="account-link"]')];
    expect(links.length).toBeGreaterThan(0);
    for (const l of links) {
      expect(l.getAttribute("href")).toBe("/account");
      expect(l.textContent).toBe("Test Person");
      expect(l.className).toContain("focus-visible:ring-2");
    }
    expect(host.textContent).not.toContain("Change password");
    expect(host.querySelector('a[href="/set-password"]')).toBeNull();
    expect([...host.querySelectorAll("button")].some((b) => b.textContent === "Log out")).toBe(true);
  });
});

describe("theme switch", () => {
  it("defaults to Light, applies the dark class, persists after a reload, and is announced", async () => {
    await render(createElement(AccountPage));
    expect(radio("Light").getAttribute("aria-checked")).toBe("true");
    expect(document.documentElement.classList.contains("dark")).toBe(false);

    await act(async () => radio("Dark").click());
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(document.documentElement.style.colorScheme).toBe("dark");
    expect(radio("Dark").getAttribute("aria-checked")).toBe("true");
    expect(host.querySelector('[data-testid="theme-announcement"]')!.textContent).toBe("Dark theme on.");
    expect(host.querySelector('[data-testid="theme-announcement"]')!.getAttribute("aria-live")).toBe("polite");
    expect(localStorage.getItem(THEME_KEY)).toBe("dark");
    expect(document.cookie).toContain(`${THEME_KEY}=dark`);

    reload();
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    // Cookie alone (no localStorage) is enough too.
    localStorage.clear();
    reload();
    expect(document.documentElement.classList.contains("dark")).toBe(true);

    await act(async () => radio("Light").click());
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(host.querySelector('[data-testid="theme-announcement"]')!.textContent).toBe("Light theme on.");
    reload();
    expect(document.documentElement.classList.contains("dark")).toBe(false);
  });

  it("an invalid stored value falls back to Light", () => {
    localStorage.setItem(THEME_KEY, "purple");
    document.cookie = `${THEME_KEY}=purple; Path=/`;
    reload();
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(document.documentElement.style.colorScheme).toBe("light");
  });
});
