// Reorder alerts, computed on load: the /api/nav/badges "reorder" count
// (service role, tables) and the Alerts page Reorder section (the two read
// functions) give the same number for the same data, only Raw Materials or
// Procurement holders get it, nothing is written (no notifications rows),
// and the sidebar shows the Alerts pill only to them. Invented data only.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildSidebar, type AccessSummary } from "@/lib/access/catalog";
import { badgeAccessibleName } from "@/lib/navBadges";
import { buildReorder } from "@/components/alerts/ReorderSection";

// One data set, as tables (the route) and as the read functions' rows (the page).
const MATERIALS = [
  { id: "m1", name: "Ingredient A", unit: "g", quantity_on_hand: 100, par_level: 500 }, // 250 g on order → short 150: reorder
  { id: "m2", name: "Ingredient B", unit: "g", quantity_on_hand: 100, par_level: 300 }, // 1 kg on order → covered
  { id: "m3", name: "Ingredient C", unit: "pcs", quantity_on_hand: 0, par_level: 10 }, // nothing on order: reorder
  { id: "m4", name: "Ingredient D", unit: "g", quantity_on_hand: 900, par_level: 500 }, // above par
  { id: "m5", name: "Ingredient E", unit: "g", quantity_on_hand: 0, par_level: null }, // no par: ignored
];
const POS = [
  { id: "po1", po_number: "BQ-2026-001", vendor_name: "Vendor One", order_date: "2026-11-02", status: "partially_received", deleted_at: null },
  { id: "po2", po_number: "BQ-2026-002", vendor_name: "Vendor One", order_date: "2026-11-03", status: "open", deleted_at: null },
  { id: "po3", po_number: "BQ-2026-003", vendor_name: "Vendor Two", order_date: "2026-11-04", status: "cancelled", deleted_at: null },
];
const LINES = [
  { id: "l1", po_id: "po1", quantity: 0.5, unit: "kg", raw_material_id: "m1" },
  { id: "l2", po_id: "po2", quantity: 1, unit: "kg", raw_material_id: "m2" },
  { id: "l3", po_id: "po3", quantity: 100, unit: "pcs", raw_material_id: "m3" },
  { id: "l4", po_id: "po2", quantity: 3, unit: "box", raw_material_id: null },
];
const TOTALS = [{ po_line_id: "l1", quantity_received: 0.25 }];

const h = vi.hoisted(() => ({
  users: {} as Record<string, string>,
  accessRows: {} as Record<string, unknown>,
  tables: {} as Record<string, unknown[]>,
  calls: [] as string[],
}));
const db = vi.hoisted(() => ({
  auth: { getUser: async (token: string) => (h.users[token] ? { data: { user: { id: h.users[token] } }, error: null } : { data: { user: null }, error: { message: "bad token" } }) },
  rpc: async (fn: string, args: Record<string, unknown>) => {
    h.calls.push(`rpc:${fn}`);
    return { data: fn === "access_for_user" ? h.accessRows[String(args.p_user)] ?? null : null, error: null };
  },
  from: (table: string) => {
    const filters: Array<(r: Record<string, unknown>) => boolean> = [];
    const c: Record<string, unknown> = {};
    for (const m of ["select", "order", "limit", "insert", "update", "upsert", "delete"]) {
      c[m] = () => {
        h.calls.push(`${m}:${table}`);
        return c;
      };
    }
    c.in = (k: string, vals: unknown[]) => {
      filters.push((r) => vals.includes(r[k]));
      return c;
    };
    c.is = (k: string, v: unknown) => {
      filters.push((r) => r[k] === v);
      return c;
    };
    c.eq = (k: string, v: unknown) => {
      filters.push((r) => r[k] === v);
      return c;
    };
    c.not = (k: string) => {
      filters.push((r) => r[k] != null);
      return c;
    };
    c.lte = (k: string, v: string) => {
      filters.push((r) => String(r[k]) <= v);
      return c;
    };
    c.gt = (k: string, v: number) => {
      filters.push((r) => Number(r[k]) > v);
      return c;
    };
    c.then = (resolve: (v: unknown) => void) =>
      resolve({ data: ((h.tables[table] ?? []) as Record<string, unknown>[]).filter((r) => filters.every((f) => f(r))), error: null });
    return c;
  },
}));
vi.mock("@/lib/supabaseAdmin", () => ({ supabaseAdmin: db }));
vi.mock("@/lib/supabaseServer", () => ({ createServerSupabase: async () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }) }));

import { GET } from "@/app/api/nav/badges/route";

const row = (features: string[]) => ({ account_id: "acc", status: "active", first_name: "Test", last_name: "Person", email: "test.person@example.test", is_admin: false, roles: [], features });
const req = (token?: string) => new Request("http://localhost/api/nav/badges", { headers: token ? { Authorization: `Bearer ${token}` } : {} });

beforeEach(() => {
  h.users = { rm: "u-rm", po: "u-po", logs: "u-logs" };
  h.accessRows = { "u-rm": row(["inventory.raw_materials"]), "u-po": row(["inventory.purchase_orders"]), "u-logs": row(["compliance.logs"]) };
  h.tables = { inventory_items: MATERIALS, purchase_orders: POS, po_lines: LINES, po_line_receipt_totals: TOTALS, fulfillment_orders_cache: [], order_status: [] };
  h.calls = [];
});

// What po_lines_for_raw_materials returns for the same data (not cancelled, not legacy, linked lines only).
const rpcLines = LINES.filter((l) => l.raw_material_id && POS.find((p) => p.id === l.po_id)!.status !== "cancelled").map((l) => {
  const po = POS.find((p) => p.id === l.po_id)!;
  return {
    line_id: l.id,
    po_id: po.id,
    po_number: po.po_number,
    supplier_name: po.vendor_name,
    po_date: po.order_date,
    po_status: po.status,
    raw_material_id: l.raw_material_id,
    quantity_ordered: l.quantity,
    quantity_received: TOTALS.find((t) => t.po_line_id === l.id)?.quantity_received ?? 0,
    unit: l.unit,
  };
});
const rpcMaterials = MATERIALS.filter((m) => Number(m.par_level) > 0).map((m) => ({ ...m, preferred_supplier: null, lead_time_days: null }));

describe("reorder: one rule, computed on load", () => {
  it("the Alerts section and the badge give the same count for the same data", async () => {
    const section = buildReorder(rpcMaterials, rpcLines);
    expect(section.map((r) => [r.id, r.shortBy])).toEqual([
      ["m3", 10],
      ["m1", 150],
    ]);
    const res = await (await GET(req("rm"))).json();
    // Raw Materials holders also get the expiry count (none here).
    expect(res).toEqual({ ok: true, counts: { reorder: section.length, expiry: 0 } });
    expect((await (await GET(req("po"))).json()).counts.reorder).toBe(section.length);
  });

  it("writes nothing (no notifications rows) and never reads notifications", async () => {
    await GET(req("rm"));
    expect(h.calls.filter((c) => /^(insert|update|upsert|delete):/.test(c))).toEqual([]);
    expect(h.calls.some((c) => c.endsWith(":notifications"))).toBe(false);
    expect(h.calls.filter((c) => c.startsWith("select:")).sort()).toEqual([
      "select:ingredient_lot_current",
      "select:inventory_items",
      "select:po_line_receipt_totals",
      "select:po_lines",
      "select:purchase_orders",
    ]);
  });

  it("only Raw Materials or Procurement holders get the count", async () => {
    // A Logs-only user gets the expiry count but never the reorder count (no raw material or PO reads).
    expect(await (await GET(req("logs"))).json()).toEqual({ ok: true, counts: { expiry: 0 } });
    expect(h.calls.filter((c) => c.startsWith("select:"))).toEqual(["select:ingredient_lot_current"]);
  });

  it("the Alerts sidebar item carries the reorder badge only for them, with an accessible name", () => {
    const alerts = (features: string[]) =>
      buildSidebar({ active: true, isAdmin: false, features: new Set(features) } as AccessSummary).groups[0].items.find((i) => i.label === "Alerts")!;
    expect(alerts(["inventory.raw_materials"]).badges).toEqual(["reorder", "expiry"]);
    expect(alerts(["inventory.purchase_orders"]).badges).toEqual(["reorder"]);
    expect(alerts(["compliance.logs"]).badges).toEqual(["expiry"]);
    expect(alerts(["fulfillment.orders"]).badges).toBeUndefined();
    expect(badgeAccessibleName("Alerts", ["reorder"], { reorder: 4 })).toBe("Alerts, 4 to reorder");
  });
});
