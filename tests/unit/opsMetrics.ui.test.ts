// @vitest-environment jsdom
// Ops Metrics page (invented data, no customer data): admin-only visibility
// (sidebar, dashboard Admin card, search, direct URL), the filter bar
// (presets, custom range limit, employee multi-select with search, Select
// all, Clear, inactive labels, chips, keyboard), tabs, KPI cards with n and
// change, low sample badge, step tooltips, bottleneck highlight, employee
// table sorting and drill-down, View orders panel, annotations add and
// remove, "Tracking began" and "No data yet", and text tables for charts.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

const env = vi.hoisted(() => ({
  params: new URLSearchParams(),
  listeners: new Set<() => void>(),
  isAdmin: true,
  events: [] as Array<Record<string, unknown>>,
  notes: [] as Array<{ id: string; note_date: string; text: string }>,
  rpcCalls: [] as string[],
  failProduction: false,
}));

vi.mock("next/navigation", async () => {
  const { useSyncExternalStore } = await import("react");
  const subscribe = (l: () => void) => {
    env.listeners.add(l);
    return () => env.listeners.delete(l);
  };
  return {
    usePathname: () => "/ops-metrics",
    useSearchParams: () => useSyncExternalStore(subscribe, () => env.params, () => env.params),
    useRouter: () => ({
      replace: (href: string) => {
        env.params = new URLSearchParams(href.split("?")[1] ?? "");
        env.listeners.forEach((l) => l());
      },
      push: vi.fn(),
    }),
  };
});
vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => createElement("a", { href, ...rest }, children) }));
vi.mock("react-chartjs-2", () => ({ Bar: () => createElement("div", { "data-testid": "chart" }) }));
vi.mock("@/lib/nyTime", async (orig) => ({ ...(await orig<typeof import("@/lib/nyTime")>()), nyToday: () => "2026-12-09" }));
vi.mock("@/components/AuthGuard", () => ({ AuthGuard: ({ children }: { children: ReactNode }) => children }));
vi.mock("@/components/navBadgesClient", async (orig) => ({ ...(await orig<typeof import("@/components/navBadgesClient")>()), useNavBadgeCounts: () => ({}) }));
vi.mock("@/components/access/AccessProvider", () => ({
  useAccess: () => ({ me: { active: true, isAdmin: env.isAdmin }, has: () => env.isAdmin, hasAny: () => env.isAdmin, loading: false }),
}));

const A = "a0000000-0000-4000-8000-00000000000a";
const B = "a0000000-0000-4000-8000-00000000000b";
const OLD = "a0000000-0000-4000-8000-0000000000dd";
const PEOPLE = [
  { account_id: A, name: "Avery Test", status: "active", is_admin: true },
  { account_id: B, name: "Blake Test", status: "active", is_admin: false },
  { account_id: OLD, name: "Casey Former", status: "deactivated", is_admin: false },
];

function query(table: string) {
  const q = {
    select: () => q,
    order: async () => ({ data: table === "ops_annotations" ? env.notes : [], error: null }),
    in: async () => ({ data: [], error: null }),
    insert: (row: { note_date: string; text: string }) => ({
      select: () => ({
        single: async () => {
          const r = { id: `n${env.notes.length + 1}`, ...row };
          env.notes.push(r);
          return { data: r, error: null };
        },
      }),
    }),
    delete: () => ({
      eq: async (_k: string, id: string) => {
        env.notes = env.notes.filter((n) => n.id !== id);
        return { error: null };
      },
    }),
  };
  return q;
}
const supabase = {
  rpc: async (name: string, args: Record<string, unknown>) => {
    env.rpcCalls.push(name);
    if (name === "ops_events_in_range") return { data: env.events, error: null };
    if (name === "ops_people") return { data: PEOPLE, error: null };
    if (name === "ops_open_orders") return { data: [{ order_id: "9", order_name: "#1009", status: "picked", is_flagged: false, placed_at: "2026-12-05T15:00:00Z" }], error: null };
    if (name === "ops_production_context") return env.failProduction ? { data: null, error: { message: "structure of query does not match function result type" } } : { data: [], error: null };
    if (name === "ops_order_context")
      return {
        data: (args.p_order_ids as string[]).map((id) => ({ order_id: id, order_name: `#100${id}`, placed_at: "2026-12-04T13:00:00Z", line_count: 1, unit_count: 2, carrier: "USPS", service: "GroundAdvantage", shipping_charged: null })),
        error: null,
      };
    return { data: null, error: { message: "unknown" } };
  },
  from: (t: string) => query(t),
};
vi.mock("@/components/InstantProvider", () => ({ useSupabase: () => ({ user: { id: "u-admin" }, supabase, isLoading: false }) }));

import OpsMetricsPage from "@/app/ops-metrics/client-page";
import { Toaster, toast } from "@/components/ui/Toast";
import { allows, buildSidebar, FEATURE_KEYS, pageRule } from "@/lib/access/catalog";
import { pageEntries } from "@/lib/globalSearch";
import { CategoryCards } from "@/components/dashboard/CategoryCards";
import { presetDays } from "@/lib/opsMetricsView";

let n = 0;
const ev = (type: string, subject: string, iso: string, actor: string | null, meta: Record<string, unknown> | null = null) => ({
  id: `e${++n}`, event_type: type, subject_type: "order", subject_id: subject, actor_id: actor, occurred_at: iso, source: "live", meta,
});
/** Three shipped orders (two by Avery, one by Blake) on Dec 4 and Dec 7. */
function fixtureEvents() {
  const out: Array<Record<string, unknown>> = [];
  const chain = (id: string, day: string, who: string, base: number) => {
    const t = (m: number) => new Date(Date.parse(`${day}T15:00:00Z`) + (base + m) * 60_000).toISOString();
    out.push(
      ev("order_picked", id, t(-120), who, { lines: 1, units: 2 }),
      ev("order_opened", id, t(0), who),
      ev("address_verified", id, t(1), who),
      ev("label_generated", id, t(3), who, { carrier: "USPS", service: "GroundAdvantage", label_cost: 5, cheapest_rate: 4, suggested_package: "Mailer", chosen_package: "Small Box" }),
      ev("label_printed", id, t(4), who),
      ev("order_shipped", id, t(10), who),
    );
  };
  chain("1", "2026-12-04", A, 0);
  chain("2", "2026-12-04", A, 30);
  chain("3", "2026-12-07", B, 0);
  return out;
}

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  env.params = new URLSearchParams();
  env.isAdmin = true;
  env.events = fixtureEvents();
  env.notes = [{ id: "n0", note_date: "2026-12-05", text: "New packing table" }];
  env.rpcCalls = [];
  env.failProduction = false;
  localStorage.clear();
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  toast.clear();
});
const flush = async () => {
  for (let i = 0; i < 5; i++) await act(async () => new Promise((r) => setTimeout(r, 0)));
};
const renderPage = async () => {
  await act(async () => root.render(createElement("div", null, createElement(OpsMetricsPage), createElement(Toaster))));
  await flush();
};
const byText = (sel: string, text: string) => [...host.querySelectorAll<HTMLElement>(sel)].find((el) => el.textContent?.trim() === text)!;
const click = async (el: Element) => {
  await act(async () => (el as HTMLElement).click());
  await flush();
};
const type = async (el: HTMLInputElement, value: string) => {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    set.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await flush();
};
const key = async (el: Element, k: string) => {
  await act(async () => el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true })));
  await flush();
};

describe("admin-only visibility", () => {
  const staff = { active: true, isAdmin: false, features: new Set(FEATURE_KEYS) };
  const admin = { active: true, isAdmin: true, features: new Set<string>() };
  it("sidebar, search pages and direct URL: admins only (an employee with every feature still can't)", () => {
    const has = (sb: ReturnType<typeof buildSidebar>) => sb.groups.some((g) => g.items.some((i) => i.href === "/ops-metrics"));
    expect(has(buildSidebar(admin))).toBe(true);
    expect(has(buildSidebar(staff))).toBe(false);
    const adminGroup = buildSidebar(admin).groups.find((g) => g.key === "admin")!;
    expect(adminGroup.items.at(-4)).toMatchObject({ href: "/ops-metrics", label: "Ops Metrics", icon: "BarChart3" }); // then Business Profiles, Google Workspace and Activity Log
    expect(pageEntries(admin).some((p) => p.href === "/ops-metrics")).toBe(true);
    expect(pageEntries(staff).some((p) => p.href === "/ops-metrics")).toBe(false);
    expect(allows(pageRule("/ops-metrics"), admin, true)).toBe(true);
    expect(allows(pageRule("/ops-metrics"), staff, true)).toBe(false);
  });
  it("the dashboard Admin card lists Ops Metrics only for admins", async () => {
    await act(async () => root.render(createElement(CategoryCards, { groups: buildSidebar(admin).groups })));
    await click(host.querySelector("#dash-card-admin")!);
    expect(host.querySelector('a[href="/ops-metrics"]')?.textContent).toContain("Ops Metrics");
    await act(async () => root.render(createElement(CategoryCards, { groups: buildSidebar(staff).groups })));
    expect(host.querySelector('a[href="/ops-metrics"]')).toBeNull();
  });
});

describe("filter bar", () => {
  it("presets: Last 7 days by default with exact dates and the previous period; presets are in the address", async () => {
    await renderPage();
    expect(byText("button", "Last 7 days").getAttribute("aria-pressed")).toBe("true");
    expect(host.querySelector('[data-testid="range-text"]')!.textContent).toContain("Dec 3, 2026 – Dec 9, 2026 · vs previous period Nov 26, 2026 – Dec 2, 2026");
    await click(byText("button", "Last 30 days"));
    expect(env.params.get("range")).toBe("30d");
    expect(byText("button", "Last 30 days").getAttribute("aria-pressed")).toBe("true");
  });
  it("custom range is limited to 120 days", async () => {
    expect(presetDays("custom", "2026-12-09", { from: "2026-08-01", to: "2026-12-09" })).toEqual({ error: "Choose 120 days or fewer." });
    expect(presetDays("custom", "2026-12-09", { from: "2026-08-12", to: "2026-12-09" })).toMatchObject({ days: 120 });
    env.params = new URLSearchParams("range=custom&from=2026-01-01&to=2026-12-09");
    await renderPage();
    expect(host.querySelector('[data-testid="range-text"]')!.textContent).toContain("Choose 120 days or fewer.");
    expect(host.querySelector('input[type="date"]')!.getAttribute("aria-invalid")).toBe("true");
  });
  it("employee multi-select: search, inactive label, Select all, Clear, chips and keyboard", async () => {
    await renderPage();
    const input = host.querySelector<HTMLInputElement>('[role="combobox"]')!;
    await act(async () => input.focus());
    await flush();
    const options = () => [...host.querySelectorAll('[role="option"]')].map((o) => o.textContent);
    expect(options()).toEqual(["Avery Test", "Blake Test"]); // the former employee has no activity in range
    await type(input, "bla");
    expect(options()).toEqual(["Blake Test"]);
    await type(input, "");
    await click(byText("button", "Select all"));
    expect(env.params.get("people")!.split(",").sort()).toEqual([A, B].sort());
    expect([...host.querySelectorAll('[data-testid="employee-chip"]')].map((c) => c.textContent)).toEqual(["Avery Test", "Blake Test"]);
    await click(host.querySelector('[aria-label="Remove Blake Test"]')!);
    expect(env.params.get("people")).toBe(A);
    await click(byText("button", "Clear"));
    expect(env.params.get("people")).toBeNull();
    await key(input, "ArrowDown");
    await key(input, "Enter");
    expect(env.params.get("people")).toBe(B);
    expect(host.querySelector('[role="listbox"]')!.getAttribute("aria-multiselectable")).toBe("true");
    await key(input, "Escape");
    expect(host.querySelector('[role="listbox"]')).toBeNull();
  });
  it("lists every active account even when another part fails to load, and says which part failed", async () => {
    env.failProduction = true;
    await renderPage();
    expect(host.querySelector('[data-testid="empty-state"]')!.textContent).toContain("Couldn't load Ops Metrics: production: structure of query");
    await act(async () => host.querySelector<HTMLInputElement>('[role="combobox"]')!.focus());
    await flush();
    expect([...host.querySelectorAll('[role="option"]')].map((o) => o.textContent)).toEqual(["Avery Test", "Blake Test"]);
  });
  it("deactivated people with events in the range are listed as (inactive)", async () => {
    env.events = [...fixtureEvents(), ev("order_opened", "3", "2026-12-08T15:00:00Z", OLD)];
    await renderPage();
    await act(async () => host.querySelector<HTMLInputElement>('[role="combobox"]')!.focus());
    await flush();
    expect([...host.querySelectorAll('[role="option"]')].map((o) => o.textContent)).toContain("Casey Former (inactive)");
  });
});

describe("tabs and overview", () => {
  it("tabs are in the address; KPI cards show value, n, change and Low sample", async () => {
    await renderPage();
    expect(byText('[role="tab"]', "Overview").getAttribute("aria-selected")).toBe("true");
    const shipped = [...host.querySelectorAll('[data-testid="kpi-card"]')].find((c) => c.textContent!.startsWith("Orders shipped"))!;
    expect(shipped.querySelector('[data-testid="kpi-value"]')!.textContent).toBe("3");
    expect(shipped.querySelector('[data-testid="kpi-n"]')!.textContent).toBe("n = 3");
    expect(shipped.querySelector('[data-testid="low-sample"]')!.textContent).toBe("Low sample");
    expect(shipped.querySelector('[data-testid="change"]')!.textContent).toBe("No change to compare");
    await click(byText('[role="tab"]', "Fulfillment"));
    expect(env.params.get("tab")).toBe("fulfillment");
    expect(host.querySelector('[data-testid="tab-fulfillment"]')).not.toBeNull();
  });
  it("View orders lists order numbers with copy buttons and no customer data", async () => {
    await renderPage();
    const shipped = [...host.querySelectorAll('[data-testid="kpi-card"]')].find((c) => c.textContent!.startsWith("Orders shipped"))!;
    await click(byText("button", "View orders") && [...shipped.querySelectorAll("button")].find((b) => b.textContent === "View orders")!);
    const panel = host.querySelector('[data-testid="view-orders"]')!;
    expect([...panel.querySelectorAll("tbody tr")].map((r) => r.querySelector("td")!.textContent)).toEqual(["#1001", "#1002", "#1003"]);
    expect(panel.querySelectorAll('[data-testid="copy-button"]')).toHaveLength(3);
    expect(panel.textContent).not.toMatch(/@|Customer/);
  });
  it("annotations: add and remove; shown in the chart tables; tracking began note; text tables for charts", async () => {
    await renderPage();
    expect(host.querySelector('[data-testid="annotations"]')!.textContent).toContain("New packing table");
    expect(host.querySelector('[data-testid="tracking-began"]')!.textContent).toBe("Tracking began on Dec 4, 2026");
    const table = host.querySelector('[data-testid="shipped-table"]')!;
    expect([...table.querySelectorAll("tbody tr")].find((r) => r.textContent!.startsWith("2026-12-05"))!.textContent).toContain("New packing table");
    expect(host.querySelector('[data-testid="backlog-table"]')).not.toBeNull();
    const dateInput = host.querySelector<HTMLInputElement>('[data-testid="annotations"] ~ div input[type="date"]')!;
    const textInput = host.querySelector<HTMLInputElement>('input[maxlength="200"]')!;
    await type(dateInput, "2026-12-08");
    await type(textInput, "Holiday rush");
    await click(byText("button", "Add note"));
    expect(host.querySelector('[data-testid="annotations"]')!.textContent).toContain("Holiday rush");
    await click(host.querySelector('[aria-label="Remove note: New packing table"]')!);
    expect(host.querySelector('[data-testid="annotations"]')!.textContent).not.toContain("New packing table");
  });
  it("No data yet when nothing has been recorded", async () => {
    env.events = [];
    await renderPage();
    expect(host.querySelector('[data-testid="empty-state"]')!.textContent).toContain("No data yet");
  });
});

describe("fulfillment and employees", () => {
  it("every step has a definition tooltip; the bottleneck is marked by text and icon", async () => {
    env.params = new URLSearchParams("tab=fulfillment");
    await renderPage();
    const row = host.querySelector('[data-testid="step-printed_to_shipped"]')!;
    const tip = row.querySelector('[role="tooltip"]')!;
    expect(tip.textContent).toBe("Printed to Shipped includes packing the box.");
    expect(row.querySelector("button")!.getAttribute("aria-describedby")).toBe(tip.id);
    for (const k of ["opened_to_verified", "verified_to_generated", "generated_to_printed", "generated_to_shipped", "opened_to_shipped"])
      expect(host.querySelector(`[data-testid="step-${k}"] [role="tooltip"]`)!.textContent!.length).toBeGreaterThan(10);
    const bn = host.querySelector('[data-testid="bottleneck"]')!;
    expect(bn.textContent).toBe("Bottleneck");
    expect(bn.querySelector("svg")).not.toBeNull();
    expect(bn.closest("tr")!.getAttribute("data-testid")).toBe("step-picked_to_opened"); // 2 hours from pick to open is the longest median wait
    expect(host.textContent).toContain("Company-wide, not filtered by employee");
  });
  it("employee table: alphabetical, sortable, no ranking; a name opens the drill-down with team medians", async () => {
    env.params = new URLSearchParams("tab=employees");
    await renderPage();
    const names = () => [...host.querySelectorAll('[data-testid="employee-row"]')].map((r) => r.querySelector("td")!.textContent);
    expect(names()).toEqual(["Avery Test", "Blake Test"]);
    expect(host.querySelector('[data-testid="employees-note"]')!.textContent).toBe("Times include interruptions and differ by order size. Judge trends and medians, not single numbers.");
    await click(byText("th button", "Orders shipped"));
    expect(names()).toEqual(["Blake Test", "Avery Test"]); // 1 then 2
    await click(byText("th button", "Orders shipped"));
    expect(names()).toEqual(["Avery Test", "Blake Test"]);
    expect(host.querySelector('th[aria-sort="descending"]')).not.toBeNull();
    expect(host.textContent).not.toMatch(/#1 |Rank|Top performer|🥇/);
    await click(byText("td button", "Blake Test"));
    const drill = host.querySelector('[data-testid="employee-drill"]')!;
    expect(drill.textContent).toContain("Daily activity");
    expect(drill.querySelector('[data-testid="drill-steps"]')!.textContent).toContain("Team median (all employees)");
    expect(drill.querySelector('[data-testid="low-sample"]')).not.toBeNull();
  });
});
