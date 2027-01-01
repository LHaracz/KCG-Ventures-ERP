// Sidebar count badges: the order rules (the same functions the Pick List
// and Fulfillments pages list by), the 99+ cap and accessible names, the
// Dashboard "Welcome" name fallback, the sidebar visibility filter, and the
// /api/nav/badges route (401 for anonymous callers, only the counts for the
// caller's features, numbers only, no-store, read-only, fails soft).
// Invented data only.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { isFlaggedAwaitingPick, isOnPickList, isPastPickingNotFulfilled, isReadyToShip, queueCounts, type QueueOrder } from "@/lib/orderQueues";
import { badgeAccessibleName, badgeCountsFor, badgeText } from "@/lib/navBadges";
import { welcomeTitle } from "@/lib/welcomeTitle";
import { ALL_GROUPS, GROUP_ORDER, buildSidebar, type AccessSummary } from "@/lib/access/catalog";

const o = (status: string, isFlagged = false): QueueOrder & { id: string } => ({ id: `${status}-${isFlagged}-${Math.random()}`, status, isFlagged });

// One of everything: unpicked, picked (each post-pick status), fulfilled, each flagged and not.
const MIXED = [
  o("preparing_shipment"),
  o("preparing_shipment"),
  o("preparing_shipment", true),
  o("picked"),
  o("picked", true),
  o("label_generated"),
  o("label_printed"),
  o("label_printed", true),
  o("fulfilled"),
  o("fulfilled", true),
];

describe("badge rules match the pages", () => {
  it("Pick List: its list (flagged hidden) is exactly the badge count", () => {
    const pageList = MIXED.filter((x) => isOnPickList(x)); // the page's default view
    expect(queueCounts(MIXED).pickList).toBe(pageList.length);
    expect(pageList.map((x) => x.status)).toEqual(["preparing_shipment", "preparing_shipment"]);
    // With "include flagged" the page adds exactly the flagged-hidden ones.
    expect(MIXED.filter((x) => isOnPickList(x, { includeFlagged: true })).length).toBe(pageList.length + MIXED.filter(isFlaggedAwaitingPick).length);
  });

  it("Fulfillments: ready to ship is picked or labelled, not fulfilled, not flagged", () => {
    expect(queueCounts(MIXED).readyToShip).toBe(3);
    expect(MIXED.filter(isPastPickingNotFulfilled).length).toBe(5); // the page's "picked, not fulfilled" count
    expect(MIXED.filter(isReadyToShip).every((x) => !x.isFlagged && x.status !== "fulfilled")).toBe(true);
  });

  it("flagged counts flagged orders that are not fulfilled (unflagging resolves)", () => {
    expect(queueCounts(MIXED).flagged).toBe(3);
    expect(queueCounts([o("fulfilled", true)]).flagged).toBe(0);
    expect(queueCounts([])).toEqual({ pickList: 0, readyToShip: 0, flagged: 0 });
  });

  it("only the counts for features the caller holds", () => {
    expect(badgeCountsFor(MIXED, (f) => f === "fulfillment.pick_list")).toEqual({ pickList: 2 });
    expect(badgeCountsFor(MIXED, (f) => f === "fulfillment.orders")).toEqual({ readyToShip: 3, flagged: 3 });
    expect(badgeCountsFor(MIXED, () => false)).toEqual({});
  });
});

describe("badge text and names", () => {
  it("hidden at 0, 99+ above 99", () => {
    expect(badgeText(0)).toBeNull();
    expect(badgeText(undefined)).toBeNull();
    expect(badgeText(7)).toBe("7");
    expect(badgeText(99)).toBe("99");
    expect(badgeText(100)).toBe("99+");
  });
  it("the accessible name includes the counts above zero", () => {
    expect(badgeAccessibleName("Fulfillments", ["readyToShip", "flagged"], { readyToShip: 3, flagged: 2 })).toBe("Fulfillments, 3 ready to ship, 2 flagged");
    expect(badgeAccessibleName("Fulfillments", ["readyToShip", "flagged"], { readyToShip: 0, flagged: 2 })).toBe("Fulfillments, 2 flagged");
    expect(badgeAccessibleName("Pick List", ["pickList"], { pickList: 150 })).toBe("Pick List, 99+ waiting to be picked");
    expect(badgeAccessibleName("Pick List", ["pickList"], {})).toBe("Pick List");
  });
});

describe("welcome title", () => {
  it("first name, then display name, then Welcome back", () => {
    expect(welcomeTitle({ firstName: "Test", fullName: "Test Person" })).toBe("Welcome, Test");
    expect(welcomeTitle({ firstName: "  ", fullName: "Test Person" })).toBe("Welcome, Test Person");
    expect(welcomeTitle({ firstName: null, fullName: null })).toBe("Welcome back");
    expect(welcomeTitle(null)).toBe("Welcome back");
  });
});

describe("group order and sidebar visibility (shared by the sidebar and the Dashboard cards)", () => {
  const sb = (features: string[], isAdmin = false): ReturnType<typeof buildSidebar> =>
    buildSidebar({ active: true, isAdmin, features: new Set(features) } as AccessSummary);
  const shape = (s: ReturnType<typeof buildSidebar>) => s.groups.map((g) => [g.title, g.items.map((i) => i.label)]);

  it("one group order, Admin first; Admins see all seven groups and Dashboard alone on top", () => {
    expect(GROUP_ORDER).toEqual(["admin", "production", "inventory", "fulfillment", "compliance", "marketing_sales", "microgreens"]);
    const s = sb([], true);
    expect(s.top.map((i) => i.label)).toEqual(["Dashboard"]);
    expect(s.groups.map((g) => g.title)).toEqual(["Admin", "Production", "Inventory", "Fulfillment", "Compliance", "Marketing & Sales", "Microgreens"]);
    expect(s.groups[0].items.map((i) => i.label)).toEqual(["Schedule", "Alerts", "Notification Settings", "Employees", "Ops Metrics", "Business Profiles", "Google Workspace", "Activity Log"]);
    expect(s.groups).toEqual(ALL_GROUPS);
    expect(s.groups.some((g) => g.title === "BotanIQals" || g.title === "MiniLeaf")).toBe(false);
  });

  it("an employee with no features sees Dashboard and the Admin group with only Schedule and Alerts", () => {
    const s = sb([]);
    expect(s.top.map((i) => i.label)).toEqual(["Dashboard"]);
    expect(shape(s)).toEqual([["Admin", ["Schedule", "Alerts"]]]);
  });

  it("only the items a user's features allow; empty groups (Microgreens too) are hidden", () => {
    expect(shape(sb(["fulfillment.pick_list", "compliance.sops"]))).toEqual([
      ["Admin", ["Schedule", "Alerts"]],
      ["Fulfillment", ["Pick List"]],
      ["Compliance", ["SOPs"]],
    ]);
    expect(sb(["minileaf.yield_logging"]).groups.find((g) => g.key === "microgreens")).toMatchObject({ key: "microgreens", title: "Microgreens", items: [{ href: "/yield", label: "Yield Logging" }] });
    expect(sb(["compliance.sops"]).groups.some((g) => g.key === "microgreens")).toBe(false);
  });

  it("inactive or unknown people see nothing", () => {
    expect(buildSidebar({ active: false, isAdmin: true, features: new Set() })).toEqual({ top: [], groups: [] });
    expect(buildSidebar(null)).toEqual({ top: [], groups: [] });
  });

  it("every page has an icon and a one-line description", () => {
    for (const it of [...sb([], true).top, ...ALL_GROUPS.flatMap((g) => g.items)]) {
      expect(it.icon, it.href).toBeTruthy();
      expect(it.description.length, it.href).toBeGreaterThan(5);
    }
  });
});

// --- /api/nav/badges --------------------------------------------------------
const h = vi.hoisted(() => ({
  users: {} as Record<string, string>,
  accessRows: {} as Record<string, unknown>,
  cache: [] as Array<{ shopify_order_id: string; payload: Record<string, unknown>; source: string }>,
  statuses: [] as Array<{ shopify_order_id: string; status: string; is_flagged: boolean }>,
  calls: [] as string[],
  failCache: false,
}));
const db = vi.hoisted(() => ({
  auth: { getUser: async (token: string) => (h.users[token] ? { data: { user: { id: h.users[token] } }, error: null } : { data: { user: null }, error: { message: "bad token" } }) },
  rpc: async (fn: string, args: Record<string, unknown>) => {
    h.calls.push(`rpc:${fn}`);
    return { data: fn === "access_for_user" ? h.accessRows[String(args.p_user)] ?? null : null, error: null };
  },
  from: (table: string) => {
    const c: Record<string, unknown> = {};
    const record = (m: string) => (...args: unknown[]) => {
      h.calls.push(`${m}:${table}`);
      void args;
      return c;
    };
    for (const m of ["select", "eq", "in", "order", "is", "limit", "insert", "update", "upsert", "delete"]) c[m] = record(m);
    c.then = (resolve: (v: unknown) => void) => {
      if (table === "fulfillment_orders_cache") resolve(h.failCache ? { data: null, error: { message: "down" } } : { data: h.cache, error: null });
      else if (table === "order_status") resolve({ data: h.statuses, error: null });
      else resolve({ data: [], error: null });
    };
    return c;
  },
}));
vi.mock("@/lib/supabaseAdmin", () => ({ supabaseAdmin: db }));
vi.mock("@/lib/supabaseServer", () => ({ createServerSupabase: async () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }) }));
vi.mock("@/lib/shopifyAdmin", () => ({
  shopifyAdminGraphQL: async () => {
    h.calls.push("shopify");
    throw new Error("Shopify must not be called");
  },
}));

import { GET } from "@/app/api/nav/badges/route";

const row = (features: string[], isAdmin = false) => ({
  account_id: "acc",
  status: "active",
  first_name: "Test",
  last_name: "Person",
  email: "test.person@example.test",
  is_admin: isAdmin,
  roles: [],
  features,
});
const req = (token?: string) =>
  new Request("http://localhost/api/nav/badges", { headers: token ? { Authorization: `Bearer ${token}` } : {} });

describe("/api/nav/badges", () => {
  beforeEach(() => {
    h.users = { picker: "u-picker", shipper: "u-shipper", none: "u-none" };
    h.accessRows = {
      "u-picker": row(["fulfillment.pick_list"]),
      "u-shipper": row(["fulfillment.orders"]),
      "u-none": row(["compliance.sops"]),
    };
    // Five cached orders; TEST-9 has a status row but is gone from the cache (deleted or cancelled): never counted.
    h.cache = ["1", "2", "3", "4", "5"].map((n) => ({ shopify_order_id: `TEST-${n}`, payload: { name: `#T${n}` }, source: "live" }));
    h.statuses = [
      { shopify_order_id: "TEST-2", status: "preparing_shipment", is_flagged: true },
      { shopify_order_id: "TEST-3", status: "picked", is_flagged: false },
      { shopify_order_id: "TEST-4", status: "label_printed", is_flagged: true },
      { shopify_order_id: "TEST-5", status: "fulfilled", is_flagged: false },
      { shopify_order_id: "TEST-9", status: "picked", is_flagged: true },
    ];
    h.calls = [];
    h.failCache = false;
  });

  it("401 for anonymous callers", async () => {
    const res = await GET(req());
    expect(res.status).toBe(401);
  });

  it("only the counts for the caller's features, numbers only, no-store", async () => {
    const picker = await GET(req("picker"));
    expect(picker.headers.get("cache-control")).toContain("no-store");
    expect(await picker.json()).toEqual({ ok: true, counts: { pickList: 1 } }); // TEST-1 (no status row = preparing)
    const shipper = await (await GET(req("shipper"))).json();
    expect(shipper).toEqual({ ok: true, counts: { readyToShip: 1, flagged: 2 } });
    const none = await (await GET(req("none"))).json();
    expect(none).toEqual({ ok: true, counts: {} });
  });

  it("is read-only: no writes, no batch plan, no Shopify", async () => {
    await GET(req("shipper"));
    expect(h.calls.filter((c) => /^(insert|update|upsert|delete):/.test(c))).toEqual([]);
    expect(h.calls.filter((c) => c.startsWith("rpc:") && c !== "rpc:access_for_user")).toEqual([]);
    expect(h.calls).not.toContain("shopify");
    expect(h.calls.filter((c) => c.startsWith("select:")).sort()).toEqual(["select:fulfillment_orders_cache", "select:order_status"]);
  });

  it("fails soft: ok false and no counts, so the sidebar keeps its numbers", async () => {
    h.failCache = true;
    const res = await GET(req("picker"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: false, counts: {} });
  });
});
