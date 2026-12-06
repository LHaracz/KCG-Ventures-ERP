// @vitest-environment jsdom
// The global search dialog: Ctrl+K / Cmd+K open and close, Escape and a click
// outside close and focus returns, empty input lists your pages grouped as in
// the sidebar, debounced search with loading state and an older answer
// ignored, keyboard navigation and Enter, combobox / listbox roles and the
// live region, results as real links, empty state. Invented data only.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { buildSidebar } from "@/lib/access/catalog";

const env = vi.hoisted(() => ({ push: vi.fn() }));
const fakeSupabase = vi.hoisted(() => ({ auth: { getSession: async () => ({ data: { session: { access_token: "token" } } }) } }));
const me = vi.hoisted(() => ({ value: null as unknown }));
vi.mock("@/components/InstantProvider", () => ({ useSupabase: () => ({ user: { id: "u1" }, supabase: fakeSupabase, isLoading: false }) }));
vi.mock("@/components/access/AccessProvider", () => ({ useAccess: () => ({ me: me.value, has: () => true, hasAny: () => true, loading: false }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: env.push, replace: vi.fn() }), usePathname: () => "/" }));
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: unknown }) => createElement("a", { href, ...rest }, children as never),
}));

import { GlobalSearch, SearchButton } from "@/components/GlobalSearch";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;
const pending: Array<{ url: string; resolve: (body: unknown) => void; signal: AbortSignal }> = [];
const fetchMock = vi.fn((url: string, init: { signal: AbortSignal }) => new Promise((resolve) => pending.push({ url, signal: init.signal, resolve: (body) => resolve({ ok: true, json: async () => body }) })));

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: false });
  env.push.mockReset();
  pending.length = 0;
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
  me.value = { active: true, isAdmin: false, features: [], sidebar: buildSidebar({ active: true, isAdmin: false, features: new Set(["compliance.logs", "compliance.sops"]) }) };
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
const tick = (ms = 0) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const mount = async () => {
  await act(async () => root.render(createElement("div", null, createElement("button", { id: "before" }, "Before"), createElement(SearchButton), createElement(GlobalSearch))));
  await tick();
};
const press = async (key: string, opts: KeyboardEventInit = {}, target: EventTarget = window) => {
  await act(async () => void target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...opts })));
  await tick();
};
const input = () => host.querySelector<HTMLInputElement>('[role="combobox"]');
const type = async (value: string) => {
  const el = input()!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
};
const options = () => [...host.querySelectorAll<HTMLAnchorElement>('[role="option"]')];
const live = () => host.querySelector('[data-testid="search-live"]')!.textContent;

describe("opening and closing", () => {
  it("Ctrl+K and Cmd+K open and close; Escape and a click outside close; focus returns", async () => {
    await mount();
    const before = host.querySelector<HTMLButtonElement>("#before")!;
    before.focus();
    await press("k", { ctrlKey: true });
    expect(host.querySelector('[role="dialog"]')).toBeTruthy();
    expect(document.activeElement).toBe(input());
    await press("k", { ctrlKey: true });
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    await tick();
    expect(document.activeElement).toBe(before);
    await press("K", { metaKey: true });
    expect(host.querySelector('[role="dialog"]')).toBeTruthy();
    await press("Escape", {}, input()!);
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="search-button"]')!.click());
    await tick();
    expect(host.querySelector('[role="dialog"]')).toBeTruthy();
    await act(async () => host.querySelector('[data-testid="search-overlay"]')!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })));
    expect(host.querySelector('[role="dialog"]')).toBeNull();
  });
});

describe("empty input", () => {
  it("lists your pages grouped as in the sidebar, as links", async () => {
    await mount();
    await press("k", { ctrlKey: true });
    const groups = [...host.querySelectorAll('[role="listbox"] [role="group"]')].map((g) => g.querySelector("div")!.textContent);
    expect(groups).toEqual(["Pages", "Admin", "Compliance"]);
    expect(options().map((o) => o.getAttribute("href"))).toEqual(["/", "/schedule", "/notifications", "/compliance/sops", "/compliance/logs", "/compliance/lot-traceability"]);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("searching", () => {
  it("debounces, shows loading, ignores an older answer, announces the count; bold matches; arrows and Enter", async () => {
    await mount();
    await press("k", { ctrlKey: true });
    await type("pe");
    await tick(100);
    await type("pep");
    await tick(100);
    expect(fetchMock).not.toHaveBeenCalled(); // still within 200 ms of the last keystroke
    await tick(120);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe("/api/search?q=pep");
    expect(host.querySelector('[data-testid="search-loading"]')).toBeTruthy();
    expect(live()).toBe("Searching…");
    // A newer query cancels the older request; the older answer is ignored even if it arrives.
    await type("pepper");
    await tick(220);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(pending[0].signal.aborted).toBe(true);
    await act(async () => pending[1].resolve({ ok: true, results: [
      { type: "products", label: "Peppermint Paste", secondary: "BotanIQals", href: "/products?product=p1" },
      { type: "ingredients", label: "Peppermint Oil", secondary: "Raw material (g)", href: "/inventory?q=Peppermint%20Oil" },
    ] }));
    await act(async () => pending[0].resolve({ ok: true, results: [{ type: "sops", label: "Old answer", secondary: "", href: "/compliance/sops/x" }] }));
    await tick();
    expect(options().map((o) => o.textContent)).toEqual(["Peppermint PasteBotanIQals", "Peppermint OilRaw material (g)"]);
    expect(live()).toBe("2 results");
    expect(options()[0].querySelector("strong")!.textContent).toBe("Pepper");
    const combo = input()!;
    expect(combo.getAttribute("aria-controls")).toBe(host.querySelector('[role="listbox"]')!.id);
    expect(combo.getAttribute("aria-activedescendant")).toBe(options()[0].id);
    expect(options()[0].getAttribute("aria-selected")).toBe("true");
    await press("ArrowDown", {}, combo);
    expect(combo.getAttribute("aria-activedescendant")).toBe(options()[1].id);
    await press("ArrowDown", {}, combo);
    expect(combo.getAttribute("aria-activedescendant")).toBe(options()[0].id);
    await press("ArrowUp", {}, combo);
    await press("Enter", {}, combo);
    expect(env.push).toHaveBeenCalledWith("/inventory?q=Peppermint%20Oil");
    expect(host.querySelector('[role="dialog"]')).toBeNull();
  });

  it("no results: the empty state and its announcement; the typed text never goes into the page URL", async () => {
    await mount();
    await press("k", { ctrlKey: true });
    await type("zzz");
    await tick(220);
    await act(async () => pending[0].resolve({ ok: true, results: [] }));
    await tick();
    expect(host.querySelector('[data-testid="search-empty"]')!.textContent).toBe("No results for “zzz”");
    expect(live()).toBe("No results for zzz");
    expect(window.location.href).not.toContain("zzz");
  });

  it("Tab stays inside the dialog", async () => {
    await mount();
    await press("k", { ctrlKey: true });
    const close = host.querySelector<HTMLButtonElement>('[aria-label="Close search"]')!;
    close.focus();
    await press("Tab", {}, close);
    expect(document.activeElement).toBe(input());
    await press("Tab", { shiftKey: true }, input()!);
    expect(document.activeElement).toBe(close);
  });
});
