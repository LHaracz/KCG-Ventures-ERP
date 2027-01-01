// @vitest-environment jsdom
// Activity log in the browser (invented data): the page is admins only
// (nothing loads for anyone else); filters and pagination reach the route;
// rows expand to "Field: old -> new" lines; the History button is hidden for
// non-admins, and for admins opens a drawer that loads lazily (Skeleton,
// then entries or the EmptyState) and expands an entry's changes.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

const env = vi.hoisted(() => ({ isAdmin: true }));
const nav = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const s = { qs: "", listeners };
  return s;
});
vi.mock("next/navigation", async () => {
  const React = await import("react");
  const subscribe = (l: () => void) => {
    nav.listeners.add(l);
    return () => nav.listeners.delete(l);
  };
  return {
    usePathname: () => "/activity-log",
    useRouter: () => ({
      push: vi.fn(),
      replace: (url: string) => {
        nav.qs = url.includes("?") ? url.split("?")[1] : "";
        nav.listeners.forEach((l) => l());
      },
    }),
    useSearchParams: () => {
      const qs = React.useSyncExternalStore(subscribe, () => nav.qs);
      return new URLSearchParams(qs);
    },
  };
});
const fakeSb = vi.hoisted(() => ({ auth: { getSession: async () => ({ data: { session: { access_token: "tok" } } }) } }));
vi.mock("@/components/access/AccessProvider", () => ({ useAccess: () => ({ me: { active: true, isAdmin: env.isAdmin }, has: () => env.isAdmin, hasAny: () => env.isAdmin, loading: false }) }));
vi.mock("@/components/InstantProvider", () => ({ useSupabase: () => ({ user: { id: "u1" }, supabase: fakeSb, isLoading: false }) }));
vi.mock("@/lib/supabaseClient", () => ({ supabase: fakeSb }));
vi.mock("@/components/AuthGuard", () => ({ AuthGuard: ({ children }: { children: ReactNode }) => children }));

import { ActivityLogInner } from "@/app/activity-log/client-page";
import { HistoryButton } from "@/components/activity/HistoryButton";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;
const flush = () => act(async () => new Promise((r) => setTimeout(r, 0)));
const render = async (el: React.ReactElement) => {
  await act(async () => root.render(el));
  for (let i = 0; i < 4; i++) await flush();
};
const click = async (el: Element) => {
  await act(async () => (el as HTMLElement).click());
  for (let i = 0; i < 4; i++) await flush();
};
const byTestId = (id: string) => document.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
const button = (text: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === text) as HTMLButtonElement | undefined;

const row = (i: number, over: Record<string, unknown> = {}) => ({
  id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
  occurred_at: "2027-01-05T15:00:00Z",
  actor_id: null,
  actor_name: "Avery Admin",
  area: "Purchase orders",
  action: "updated",
  table_name: "purchase_orders",
  record_id: "po-1",
  record_label: `PO ${1000 + i}`,
  changes: { total: { old: 100, new: 250 } },
  source: "app",
  ...over,
});
let calls: string[] = [];
let responder: (url: string) => unknown;
beforeEach(() => {
  env.isAdmin = true;
  nav.qs = "";
  calls = [];
  responder = (url) =>
    url.startsWith("/api/activity-log/history")
      ? { rows: [row(1, { action: "status_changed", changes: { status: { old: "open", new: "sent" } } })] }
      : { rows: Array.from({ length: 50 }, (_, i) => row(i)), total: 75, page: url.includes("page=2") ? 2 : 1, pageSize: 50, people: [{ id: "system", name: "System" }], all_rows: 80, oldest: "2026-11-01T12:00:00Z" };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      calls.push(url);
      return new Response(JSON.stringify(responder(url)), { status: 200, headers: { "content-type": "application/json" } });
    }),
  );
  localStorage.clear();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("the Activity Log page", () => {
  it("shows nothing and loads nothing for non-admins", async () => {
    env.isAdmin = false;
    await render(createElement(ActivityLogInner));
    expect(byTestId("activity-table")).toBeNull();
    expect(calls).toEqual([]);
  });

  it("loads 50 a page, expands a row to its changes, pages and filters on the server", async () => {
    await render(createElement(ActivityLogInner));
    expect(document.querySelectorAll('[data-testid="activity-row"]')).toHaveLength(50);
    expect(byTestId("activity-footer")!.textContent).toMatch(/75 matching · 80 entries in all · oldest/);
    expect(byTestId("change-lines")).toBeNull();
    await click(document.querySelector('[data-testid="activity-row"]')!);
    expect(byTestId("change-lines")!.textContent).toBe("Total: 100 -> 250");
    await click(button("Next")!);
    expect(calls.at(-1)).toMatch(/page=2/);
    const area = document.querySelector('select[aria-label="Area"]') as HTMLSelectElement;
    await act(async () => {
      area.value = "Pricing";
      area.dispatchEvent(new Event("change", { bubbles: true }));
    });
    for (let i = 0; i < 4; i++) await flush();
    expect(calls.at(-1)).toMatch(/area=Pricing/);
    expect(calls.at(-1)).not.toMatch(/page=2/);
    await click(document.querySelector('input[aria-label="System"]')!);
    expect(calls.at(-1)).toMatch(/people=system/);
  });

  it("shows the empty state when nothing matches", async () => {
    responder = () => ({ rows: [], total: 0, page: 1, pageSize: 50, people: [], all_rows: 0, oldest: null });
    await render(createElement(ActivityLogInner));
    expect(byTestId("empty-state")).not.toBeNull();
  });
});

describe("History", () => {
  it("is hidden entirely for non-admins", async () => {
    env.isAdmin = false;
    await render(createElement("div", { "data-testid": "wrap" }, createElement(HistoryButton, { kind: "purchase_order", id: "po-1", wrapClassName: "mb-2" })));
    expect(byTestId("wrap")!.innerHTML).toBe("");
  });

  it("opens a drawer that loads lazily and expands an entry", async () => {
    await render(createElement(HistoryButton, { kind: "purchase_order", id: "po-1", title: "PO 1042" }));
    expect(calls).toEqual([]);
    await act(async () => byTestId("history-button")!.click());
    expect(byTestId("history-drawer")).not.toBeNull();
    for (let i = 0; i < 4; i++) await flush();
    expect(calls).toEqual(["/api/activity-log/history?kind=purchase_order&id=po-1"]);
    expect(byTestId("history-entries")!.textContent).toMatch(/Status open -> sent/);
    await click(byTestId("history-entries")!.querySelector("button")!);
    expect(byTestId("change-lines")!.textContent).toBe("Status: open -> sent");
    await click(document.querySelector('button[aria-label="Close"]')!);
    expect(byTestId("history-drawer")).toBeNull();
  });

  it("shows the empty state for a record with no entries", async () => {
    responder = () => ({ rows: [] });
    await render(createElement(HistoryButton, { kind: "invoice", id: "inv-1" }));
    await click(byTestId("history-button")!);
    expect(byTestId("empty-state")).not.toBeNull();
  });
});
