// Global search, pure parts and the /api/search route (Supabase mocked):
// grouping and limits, order numbers with or without "#", matcher edge
// cases, per-feature filtering (no customer or supplier data a limited user
// can't open), 401 anonymous, minimum length, no writes, no-store, only the
// four result fields. Invented data only.
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  PER_GROUP,
  TOTAL_LIMIT,
  firstNameLastInitial,
  groupAndLimit,
  highlightParts,
  matches,
  normalizeOrderNumber,
  pageResults,
  searchableGroups,
  type SearchResult,
} from "@/lib/globalSearch";
import type { AccessSummary } from "@/lib/access/catalog";

const who = (features: string[], isAdmin = false): AccessSummary => ({ active: true, isAdmin, features: new Set(features) });

describe("matching", () => {
  it("every word in any order, case- and accent-insensitive; '#' optional for order numbers", () => {
    expect(matches("Peppermint Oil Organic", "oil pepper")).toBe(true);
    expect(matches("Crème de Menthe", "creme")).toBe(true);
    expect(matches("Peppermint Oil", "oil mint spearmint")).toBe(false);
    expect(matches("#2663 Test Buyer", "2663")).toBe(true);
    expect(matches("#2663 Test Buyer", "#2663")).toBe(true);
    expect(matches("2663", "#2663 buyer")).toBe(false);
    expect(matches("anything", "   ")).toBe(false);
    expect(matches("anything", "#")).toBe(false);
    expect(normalizeOrderNumber(" ##2663 ")).toBe("2663");
    expect(firstNameLastInitial("Test Person Buyer")).toBe("Test B.");
    expect(firstNameLastInitial("Cher")).toBe("Cher");
    expect(firstNameLastInitial("  ")).toBeNull();
  });
  it("highlight marks every matching word", () => {
    expect(highlightParts("Peppermint Oil", "oil pep")).toEqual([
      { text: "Pep", hit: true },
      { text: "permint ", hit: false },
      { text: "Oil", hit: true },
    ]);
    expect(highlightParts("#2663", "#2663")).toEqual([
      { text: "#", hit: false },
      { text: "2663", hit: true },
    ]);
  });
});

describe("grouping and limits", () => {
  const r = (type: SearchResult["type"], n: number): SearchResult[] => Array.from({ length: n }, (_, i) => ({ type, label: `${type} ${i}`, secondary: "", href: `/${type}/${i}` }));
  it("fixed group order, 6 per group, 40 in total, only the four fields", () => {
    const out = groupAndLimit([...r("sops", 10), ...r("orders", 10), ...r("pages", 3), ...r("products", 8), ...r("ingredients", 9), ...r("suppliers", 9), ...r("purchase_orders", 9), ...r("lots_batches", 9), ...r("retailers", 9)].map((x) => ({ ...x, extra: "secret" }) as SearchResult));
    expect(out.length).toBe(TOTAL_LIMIT);
    expect(out[0].type).toBe("pages");
    expect(out.filter((x) => x.type === "orders")).toHaveLength(PER_GROUP);
    expect([...new Set(out.map((x) => x.type))]).toEqual(["pages", "orders", "products", "ingredients", "suppliers", "purchase_orders", "lots_batches", "sops"]);
    expect(out.filter((x) => x.type === "sops")).toHaveLength(1); // 3 pages + 6 x 6 = 39, then the 40th
    expect(Object.keys(out[0]).sort()).toEqual(["href", "label", "secondary", "type"]);
  });
});

describe("per-feature filtering", () => {
  it("each group needs the feature of the page it opens", () => {
    expect([...searchableGroups(who([]))]).toEqual(["pages"]);
    expect([...searchableGroups(who(["fulfillment.pick_list"]))]).toEqual(["pages"]);
    expect([...searchableGroups(who(["inventory.raw_materials"]))]).toEqual(["pages", "ingredients"]);
    expect([...searchableGroups(who(["inventory.purchase_orders"]))]).toEqual(["pages", "ingredients", "suppliers", "purchase_orders"]);
    expect([...searchableGroups(who(["inventory.finished_products"]))]).toEqual(["pages", "lots_batches"]);
    expect([...searchableGroups(who([], true))]).toEqual(["pages", "orders", "products", "ingredients", "suppliers", "purchase_orders", "lots_batches", "sops", "retailers"]);
    expect(searchableGroups({ active: false, isAdmin: true, features: new Set() }).has("retailers")).toBe(false);
  });
  it("pages come from the person's own sidebar", () => {
    expect(pageResults(who(["compliance.logs"]), "trace").map((p) => p.href)).toEqual(["/compliance/lot-traceability"]);
    expect(pageResults(who([]), "trace")).toEqual([]);
    expect(pageResults(who([]), "alerts").map((p) => p.href)).toEqual(["/notifications"]);
  });
});

// ---- Route -------------------------------------------------------------------
const h = vi.hoisted(() => ({
  users: {} as Record<string, string>,
  accessRows: {} as Record<string, unknown>,
  tables: {} as Record<string, Array<Record<string, unknown>>>,
  calls: [] as string[],
}));
vi.mock("@/lib/supabaseAdmin", () => ({
  supabaseAdmin: {
    auth: { getUser: async (t: string) => (h.users[t] ? { data: { user: { id: h.users[t] } }, error: null } : { data: { user: null }, error: { message: "bad" } }) },
    rpc: async (fn: string, args: Record<string, unknown>) => ({ data: fn === "access_for_user" ? h.accessRows[String(args.p_user)] ?? null : null, error: null }),
    from: (table: string) => {
      const filters: Array<(r: Record<string, unknown>) => boolean> = [];
      const c: Record<string, unknown> = {};
      for (const m of ["insert", "update", "upsert", "delete"]) c[m] = () => (h.calls.push(`${m}:${table}`), c);
      c.select = () => (h.calls.push(`select:${table}`), c);
      c.is = (k: string, v: unknown) => (filters.push((r) => (r[k] ?? null) === v), c);
      c.eq = (k: string, v: unknown) => (filters.push((r) => r[k] === v), c);
      c.neq = (k: string, v: unknown) => (filters.push((r) => r[k] !== v), c);
      c.in = (k: string, v: unknown[]) => (filters.push((r) => v.includes(r[k])), c);
      c.then = (res: (v: unknown) => void) => res({ data: (h.tables[table] ?? []).filter((r) => filters.every((f) => f(r))), error: null });
      return c;
    },
  },
}));
vi.mock("@/lib/supabaseServer", () => ({ createServerSupabase: async () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }) }));
import { GET } from "@/app/api/search/route";

const row = (features: string[], admin = false) => ({ account_id: "acc", status: "active", first_name: "Test", last_name: "Person", email: "test.person@example.test", is_admin: admin, roles: [], features });
const req = (token: string | null, q: string) => new Request(`http://localhost/api/search?q=${encodeURIComponent(q)}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });

beforeEach(() => {
  h.users = { full: "u1", rm: "u2", none: "u3", admin: "u4" };
  h.accessRows = {
    u1: row(["fulfillment.orders", "inventory.purchase_orders", "inventory.raw_materials", "production.products_bom", "compliance.logs", "compliance.sops"]),
    u2: row(["inventory.raw_materials"]),
    u3: row([]),
    u4: row([], true),
  };
  h.calls = [];
  h.tables = {
    fulfillment_orders_cache: [
      { shopify_order_id: "9001", source: "live", payload: { orderId: "9001", name: "#2663", customerName: "Test Buyer" } },
      { shopify_order_id: "9002", source: "live", payload: { orderId: "9002", name: "#2700", customerName: "Pepper Person" } },
      { shopify_order_id: "TEST-1", source: "test", payload: { name: "#2663", customerName: "Test Only" } },
    ],
    order_status: [{ shopify_order_id: "9001", status: "fulfilled" }],
    products: [{ id: "p1", name: "Peppermint Paste", is_microgreen: false, deleted_at: null }],
    inventory_items: [{ id: "m1", name: "Peppermint Oil", unit: "g", quantity_on_hand: 5 }],
    raw_material_suppliers: [{ raw_material_id: "m1", is_preferred: true, archived_at: null, suppliers: { name: "Supplier One" } }],
    suppliers: [{ id: "s1", name: "Peppermint Farms", archived_at: null }],
    purchase_orders: [{ id: "po1", po_number: "BQ-2026-001", vendor_name: "Peppermint Farms", status: "open", deleted_at: null, total: 999 }],
    ingredient_lot_current: [{ lot_id: "l1", internal_lot_id: "RM-20261110-001", supplier_lot_number: null, material_name: "Peppermint Oil" }],
    finished_goods_batches: [{ id: "b1", batch_code: "000041", products: { name: "Peppermint Paste" } }],
    sops: [{ id: "sop1", title: "Peppermint handling", sop_number: "SOP-7", archived_at: null }],
    retailers: [{ id: "r1", name: "Peppermint Market", shipping_city: "Testville", shipping_state: "DE", archived_at: null, contact_email: "store@example.test" }],
  };
});

describe("GET /api/search", () => {
  it("401 anonymous; short queries return nothing and read nothing; no-store", async () => {
    expect((await GET(req(null, "pepper"))).status).toBe(401);
    const r = await GET(req("full", "p"));
    expect(await r.json()).toEqual({ ok: true, results: [] });
    expect(r.headers.get("cache-control")).toContain("no-store");
    expect(h.calls).toEqual([]);
  });

  it("finds every allowed group, in order, with only the four fields; orders by number with or without #", async () => {
    const r = await GET(req("full", "pepper"));
    expect(r.headers.get("cache-control")).toContain("no-store");
    const { results } = (await r.json()) as { results: Array<Record<string, string>> };
    expect([...new Set(results.map((x) => x.type))]).toEqual(["orders", "products", "ingredients", "suppliers", "purchase_orders", "lots_batches", "sops"]);
    for (const x of results) expect(Object.keys(x).sort()).toEqual(["href", "label", "secondary", "type"]);
    expect(results.find((x) => x.type === "orders")).toEqual({ type: "orders", label: "#2700", secondary: "Preparing Shipment · Pepper P.", href: "/fulfillments/9002" });
    expect(results.find((x) => x.type === "ingredients")).toEqual({ type: "ingredients", label: "Peppermint Oil", secondary: "Supplier One", href: "/inventory?q=Peppermint%20Oil" });
    expect(JSON.stringify(results)).not.toMatch(/999|store@example|Test Only/);
    for (const q of ["2663", "#2663"]) {
      const { results: o } = (await (await GET(req("full", q))).json()) as { results: Array<Record<string, string>> };
      expect(o.filter((x) => x.type === "orders")).toEqual([{ type: "orders", label: "#2663", secondary: "Fulfilled · Test B.", href: "/fulfillments/9001" }]);
    }
    expect(h.calls.filter((c) => !c.startsWith("select:"))).toEqual([]);
  });

  it("a Raw Materials user gets ingredients without supplier names, and no orders, suppliers or customer data", async () => {
    const { results } = (await (await GET(req("rm", "pepper"))).json()) as { results: Array<Record<string, string>> };
    expect(results).toEqual([{ type: "ingredients", label: "Peppermint Oil", secondary: "Raw material (g)", href: "/inventory?q=Peppermint%20Oil" }]);
    expect(h.calls.filter((c) => c.startsWith("select:")).sort()).toEqual(["select:inventory_items"]);
  });

  it("no features: pages only, no table reads; admins also get retailers", async () => {
    const none = (await (await GET(req("none", "alerts"))).json()) as { results: Array<Record<string, string>> };
    expect(none.results).toEqual([{ type: "pages", label: "Alerts", secondary: "Admin", href: "/notifications" }]);
    expect(h.calls).toEqual([]);
    const admin = (await (await GET(req("admin", "pepper market"))).json()) as { results: Array<Record<string, string>> };
    expect(admin.results).toEqual([{ type: "retailers", label: "Peppermint Market", secondary: "Testville, DE", href: "/fulfillment/retail/retailers/r1" }]);
  });
});
