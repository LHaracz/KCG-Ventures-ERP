// @vitest-environment node
// Activity log routes against the real migration in PGlite (invented data):
// the page and History routes are admins only; filters (dates, people,
// area, action, record search, one linked entry) and pagination (50 a page)
// reach the database; History returns one record's entries newest first;
// a wired server write (service role) credits the signed-in admin through
// the per-request header, and the Activity Log page is registered as admin
// only in the catalog and the sidebar.
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";

const h = vi.hoisted(() => ({ db: null as unknown, tokens: new Map<string, string>() }));
vi.mock("@/lib/supabaseAdmin", () => ({
  get supabaseAdmin() {
    const db = h.db as Record<string, unknown>;
    return { ...db, from: (db as { from: (t: string) => unknown }).from, rpc: (db as { rpc: (...a: unknown[]) => unknown }).rpc, auth: { getUser: async (token: string) => ({ data: { user: h.tokens.has(token) ? { id: h.tokens.get(token) } : null }, error: h.tokens.has(token) ? null : { message: "bad token" } }) } };
  },
}));

import { GET as pageRoute } from "@/app/api/activity-log/route";
import { GET as historyRoute } from "@/app/api/activity-log/history/route";
import { ADMIN_GROUP_ITEMS, API_RULES, PAGE_RULES } from "@/lib/access/catalog";
import { addEmployee, applyPolicies, asOwner, createAccessDb, migration } from "./helpers/accessDb";
import { pgliteSupabase } from "./helpers/pgliteSupabase";

let pg: PGlite;
let admin: { userId: string; accountId: string };
const q = async <T = Record<string, unknown>>(sql: string, p: unknown[] = []) => (await pg.query<T>(sql, p)).rows;
const get = async (path: string, token = "t-admin") => {
  const r = path.startsWith("/api/activity-log/history") ? await historyRoute(new Request(`http://erp.example.test${path}`, { headers: { authorization: `Bearer ${token}` } })) : await pageRoute(new Request(`http://erp.example.test${path}`, { headers: { authorization: `Bearer ${token}` } }));
  return { status: r.status, body: await r.json() };
};
const entry = (area: string, action: string, table: string, id: string, label: string, at: string, actor: { id: string | null; name: string } = { id: null, name: "System" }, changes: unknown = null) =>
  q(`select log_activity($1, $2, $3, $4, $5, $6::jsonb, $7, $8, 'app', $9)`, [area, action, table, id, label, changes === null ? null : JSON.stringify(changes), actor.id, actor.name, at]);

beforeAll(async () => {
  ({ pg } = await createAccessDb());
  admin = await addEmployee(pg, { roles: ["Admin"], first: "Avery", last: "Admin" });
  const staff = await addEmployee(pg, { roles: [], first: "Sam", last: "Example" });
  await applyPolicies(pg);
  await asOwner(pg);
  await pg.exec(migration("activity_log.sql"));
  await pg.exec(`grant all on all tables in schema public to service_role;`);
  h.db = pgliteSupabase(pg);
  h.tokens.set("t-admin", admin.userId).set("t-staff", staff.userId);
  const now = Date.now();
  const iso = (daysAgo: number, minutes = 0) => new Date(now - daysAgo * 86400_000 - minutes * 60_000).toISOString();
  for (let i = 0; i < 60; i++) await entry("Pricing", "updated", "products", "p1", "Fresh Breath Spray", iso(1, i), { id: admin.accountId, name: "Avery Admin" }, { sale_price_per_unit: { old: 12, new: 12 + i } });
  await entry("Purchase orders", "deleted", "purchase_orders", "po-1", "PO 1042", iso(2));
  await entry("Purchase orders", "status_changed", "purchase_orders", "po-1", "PO 1042", iso(3), { id: null, name: "System" }, { status: { old: "open", new: "sent" } });
  await entry("Invoices", "created", "invoices", "inv-1", "Invoice INV-2027-0007", iso(45)); // older than 30 days
}, 120_000);

describe("access", () => {
  it("the page and History routes are admins only; the page is admin only in the catalog and last in the Admin group", async () => {
    expect((await get("/api/activity-log", "t-staff")).status).toBe(403);
    expect((await get("/api/activity-log/history?kind=purchase_order&id=po-1", "t-staff")).status).toBe(403);
    expect((await get("/api/activity-log", "t-nobody")).status).toBe(401);
    expect(PAGE_RULES["/activity-log"]).toEqual({ kind: "admin" });
    expect(API_RULES["/api/activity-log"]).toEqual({ kind: "admin" });
    expect(API_RULES["/api/activity-log/history"]).toEqual({ kind: "admin" });
    expect(ADMIN_GROUP_ITEMS.at(-1)).toMatchObject({ href: "/activity-log", label: "Activity Log", icon: "ScrollText", admin: true });
  });
});

describe("the page route", () => {
  it("last 30 days by default, 50 per page, newest first, with people and footer totals", async () => {
    const p1 = await get("/api/activity-log");
    expect(p1.status).toBe(200);
    expect(p1.body).toMatchObject({ total: 62, page: 1, pageSize: 50, all_rows: 63 });
    expect(p1.body.rows).toHaveLength(50);
    expect(p1.body.rows[0]).toMatchObject({ record_label: "Fresh Breath Spray", actor_name: "Avery Admin" });
    expect(p1.body.oldest).toBeTruthy();
    expect(p1.body.people.map((p: { name: string }) => p.name).sort()).toEqual(["Avery Admin", "System"]);
    const p2 = await get("/api/activity-log?page=2");
    expect(p2.body.rows).toHaveLength(12);
    expect(p2.body.rows.at(-1)).toMatchObject({ action: "status_changed", record_label: "PO 1042" });
  });

  it("filters by area, action, people, record search and dates; a linked entry shows alone", async () => {
    expect((await get("/api/activity-log?area=Purchase%20orders")).body.total).toBe(2);
    expect((await get("/api/activity-log?action=deleted")).body.rows.map((r: { record_label: string }) => r.record_label)).toEqual(["PO 1042"]);
    expect((await get("/api/activity-log?people=system")).body.total).toBe(2);
    expect((await get(`/api/activity-log?people=${admin.accountId}`)).body.total).toBe(60);
    expect((await get("/api/activity-log?q=1042")).body.total).toBe(2);
    expect((await get("/api/activity-log?q=%25")).body.total).toBe(0); // % is literal
    const from = new Date(Date.now() - 60 * 86400_000).toISOString().slice(0, 10);
    expect((await get(`/api/activity-log?from=${from}&area=Invoices`)).body.total).toBe(1);
    const one = (await get("/api/activity-log?area=Invoices&from=" + from)).body.rows[0];
    const linked = await get(`/api/activity-log?entry=${one.id}`);
    expect(linked.body.rows.map((r: { id: string }) => r.id)).toEqual([one.id]);
  });
});

describe("History", () => {
  it("one record's entries, newest first; unknown kinds rejected", async () => {
    const r = await get("/api/activity-log/history?kind=purchase_order&id=po-1");
    expect(r.body.rows.map((x: { action: string }) => x.action)).toEqual(["deleted", "status_changed"]);
    expect((await get("/api/activity-log/history?kind=products&id=p1")).status).toBe(400);
    expect((await get("/api/activity-log/history?kind=product&id=p1")).body.rows).toHaveLength(60);
  });
});
