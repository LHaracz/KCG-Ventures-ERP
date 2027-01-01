// Activity log (pure and the actor header), invented data: the changed-
// column diff (allowed columns only, updated_at ignored, nulls and numbers),
// labels, the summary per action, the filters to the page query (New York
// days, 50 per page), no customer-data column logged with its value in the
// migration's allowed lists, and the per-request actor header (only on that
// request's queries; the shared client never changes).
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabaseAdmin", () => ({ supabaseAdmin: null }));
vi.mock("@/lib/access/api", () => ({
  callerOf: (r: Request) => {
    const who = r.headers.get("x-test-caller");
    if (!who) throw new Error("no caller");
    return JSON.parse(who);
  },
}));

import { CUSTOMER_DATA_COLUMNS, HISTORY_TABLES, buildPageQuery, changeLines, diffAllowed, effectiveRange, recordLabel, summaryFor, type ActivityRow } from "@/lib/activity/pure";
import { ACTOR_HEADER, actorIdFor, withActor } from "@/lib/activity/actorDb";

describe("diff", () => {
  it("only allowed columns, never updated_at; nulls and numbers compare by value; masked columns hide values", () => {
    const old = { total: 100, status: "open", notes: "a", updated_at: "2027-01-01", vendor_name: null, recipient_email: "x@example.test" };
    const next = { total: "100.00", status: "sent", notes: "b", updated_at: "2027-01-02", vendor_name: undefined, recipient_email: "y@example.test" };
    expect(diffAllowed(old, next, ["total", "status", "vendor_name", "updated_at", "recipient_email"], ["recipient_email"])).toEqual({ status: { old: "open", new: "sent" }, recipient_email: { changed: true } });
    expect(diffAllowed(old, { ...old, notes: "changed" }, ["total", "status"])).toEqual({});
    expect(diffAllowed(null, { total: 5, status: null }, ["total", "status"])).toEqual({ total: { old: null, new: 5 } });
    expect(diffAllowed({ qty: 2 }, { qty: 2.5 }, ["qty"])).toEqual({ qty: { old: 2, new: 2.5 } });
    expect(diffAllowed({ qty: 0 }, { qty: null }, ["qty"])).toEqual({ qty: { old: 0, new: null } });
  });

  it("labels", () => {
    expect(recordLabel("PO", 1042)).toBe("PO 1042");
    expect(recordLabel(null, "Fresh Breath Spray")).toBe("Fresh Breath Spray");
    expect(recordLabel("Batch", "B-0007", "Fresh Breath Spray")).toBe("Batch B-0007 (Fresh Breath Spray)");
    expect(recordLabel("PO", null)).toBe("PO");
    expect(recordLabel(null, "")).toBe("Record");
    expect(recordLabel(null, "x".repeat(300))).toHaveLength(200);
  });
});

describe("summaries and change lines", () => {
  const row = (over: Partial<ActivityRow>): ActivityRow => ({ id: "1", occurred_at: "2027-01-05T15:00:00Z", actor_id: null, actor_name: "System", area: "Pricing", action: "updated", table_name: "products", record_id: "p1", record_label: "Fresh Breath Spray", changes: null, source: "app", ...over });
  it("one line per action", () => {
    expect(summaryFor(row({ action: "created", record_label: "PO 1042" }))).toBe("Created PO 1042");
    expect(summaryFor(row({ action: "deleted", record_label: "PO 1042" }))).toBe("Deleted PO 1042");
    expect(summaryFor(row({ changes: { sale_price_per_unit: { old: 12, new: 14 } } }))).toBe("Changed sale price per unit");
    expect(summaryFor(row({ action: "status_changed", changes: { status: { old: "open", new: "sent" } } }))).toBe("Status open -> sent");
    expect(summaryFor(row({ action: "permission_changed", table_name: "role_features", record_label: "Manager", changes: { feature_key: { old: null, new: "documents.send_emails" } } }))).toBe("Granted documents.send_emails to Manager");
    expect(summaryFor(row({ action: "permission_changed", table_name: "role_features", record_label: "Manager", changes: { feature_key: { old: "documents.send_emails", new: null } } }))).toBe("Removed documents.send_emails from Manager");
    expect(summaryFor(row({ action: "permission_changed", table_name: "employee_roles", record_label: "Sam Example", changes: { role: { old: null, new: "Manager" } } }))).toBe("Gave the Manager role to Sam Example");
    expect(summaryFor(row({ action: "connected", record_label: "Google Workspace" }))).toBe("Connected Google Workspace");
    expect(summaryFor(row({ action: "disconnected", record_label: "Google Workspace" }))).toBe("Disconnected Google Workspace");
    expect(summaryFor(row({ table_name: "formulation_lines", action: "updated" }))).toBe("Ingredients edited");
    expect(summaryFor(row({ table_name: "formulation_lines", action: "deleted" }))).toBe("Ingredients cleared");
  });

  it("Field: old -> new lines, with masked fields not shown", () => {
    expect(changeLines({ total: { old: 100, new: 250 }, due_date: { old: null, new: "2027-01-19" }, recipient_emails: { changed: true }, is_active: { old: true, new: false } })).toEqual([
      "Total: 100 -> 250",
      "Due date: (blank) -> 2027-01-19",
      "Recipients: changed (not shown)",
      "Active: Yes -> No",
    ]);
    expect(changeLines(null)).toEqual([]);
  });
});

describe("filters to the query", () => {
  const now = new Date("2027-01-05T15:00:00Z");
  it("defaults to the last 30 New York days, 50 per page", () => {
    expect(effectiveRange({ from: "", to: "" }, now)).toEqual({ from: "2026-12-07", to: "2027-01-05" });
    const q = buildPageQuery({ from: "", to: "", people: "", area: "", action: "", q: "", page: 1 }, now);
    expect(q).toEqual({ p_from: "2026-12-07T05:00:00.000Z", p_to: "2027-01-06T05:00:00.000Z", p_actors: null, p_area: null, p_action: null, p_q: null, p_limit: 50, p_offset: 0, p_entry: null });
  });
  it("passes valid filters only; the end date is included; summer dates use daylight time", () => {
    const q = buildPageQuery({ from: "2027-06-01", to: "2027-06-30", people: "00000000-0000-4000-8000-000000000001,system,bogus", area: "Pricing", action: "deleted", q: "  PO 1042 ", page: 3 }, now);
    expect(q).toMatchObject({ p_from: "2027-06-01T04:00:00.000Z", p_to: "2027-07-01T04:00:00.000Z", p_actors: ["00000000-0000-4000-8000-000000000001", "system"], p_area: "Pricing", p_action: "deleted", p_q: "PO 1042", p_offset: 100 });
    expect(buildPageQuery({ from: "", to: "", people: "", area: "Shopify", action: "hacked", q: "", page: -2 }, now)).toMatchObject({ p_area: null, p_action: null, p_offset: 0 });
    expect(buildPageQuery({ from: "2027-02-10", to: "2027-02-01", people: "", area: "", action: "", q: "", page: 1 }, now).p_from).toBe("2027-02-01T05:00:00.000Z");
    expect(buildPageQuery({ from: "", to: "", people: "", area: "", action: "", q: "", page: 1, entry: "00000000-0000-4000-8000-0000000000aa" }, now)).toMatchObject({ p_entry: "00000000-0000-4000-8000-0000000000aa", p_from: "2000-01-01T00:00:00Z" });
  });
  it("History kinds cover the five screens", () => {
    expect(Object.keys(HISTORY_TABLES)).toEqual(["product", "formulation", "purchase_order", "invoice", "fg_batch", "production_batch"]);
  });
});

describe("the migration's allowed columns", () => {
  const sql = readFileSync(path.resolve(__dirname, "../../supabase-migrations/activity_log.sql"), "utf8");
  // ('table', 'Area', 'col,col', $q$label$q$, '{"masked":"…"}')
  const entries = [...sql.matchAll(/\('([a-z_]+)',\s*'([A-Za-z ]+)',\s*'([a-z0-9_,]*)',\s*\$q\$[\s\S]*?\$q\$,\s*'(\{[^']*(?:''[^']*)*\})'\)/g)].map((m) => ({
    table: m[1],
    allowed: m[3].split(",").filter(Boolean),
    masked: (JSON.parse(m[4].replace(/''/g, "'")).masked ?? "").split(",").filter(Boolean) as string[],
  }));
  it("finds every covered table", () => {
    expect(entries.map((e) => e.table)).toEqual([
      "products", "product_variants", "inventory_items", "raw_material_suppliers", "retailer_prices", "formulation_products", "formulations", "bom_lines",
      "purchase_orders", "invoices", "finished_goods_batches", "botaniqals_production_batches", "inventory_adjustments", "receiving_details", "log_entries",
      "roles", "employee_accounts", "business_profiles", "document_email_templates", "notification_config", "team_alert_settings",
    ]);
  });
  it("no customer-personal-data column is logged with its value", () => {
    for (const e of entries) {
      const shown = e.allowed.filter((c) => !e.masked.includes(c));
      for (const c of shown) expect(CUSTOMER_DATA_COLUMNS as readonly string[], `${e.table}.${c}`).not.toContain(c);
    }
    expect(sql).not.toMatch(/'(customer_name|customer_email|shipping_address|encrypted_refresh_token|granted_scopes)'/);
  });
});

describe("the actor header", () => {
  const caller = (access: Record<string, unknown> | null) => new Request("http://erp.example.test/x", { headers: access ? { "x-test-caller": JSON.stringify({ access }) } : {} });
  const ID = "00000000-0000-4000-8000-000000000123";
  it("is the verified active employee's account id, else nothing", () => {
    expect(actorIdFor(caller({ active: true, accountId: ID }))).toBe(ID);
    expect(actorIdFor(caller({ active: false, accountId: ID }))).toBeNull();
    expect(actorIdFor(caller({ active: true, accountId: "not-an-id" }))).toBeNull();
    expect(actorIdFor(caller(null))).toBeNull();
    expect(actorIdFor(null)).toBeNull();
  });
  it("goes on that request's query and rpc builders only; the shared client is untouched", () => {
    const made: Array<{ headers: Record<string, string> }> = [];
    const builder = () => {
      const b = { headers: {} as Record<string, string>, setHeader(n: string, v: string) { b.headers = { ...b.headers, [n]: v }; return b; }, eq() { return b; } };
      made.push(b);
      return b;
    };
    const shared = { from: (t?: string) => (void t, { select: builder, insert: builder, update: builder, upsert: builder, delete: builder }), rpc: builder, auth: { marker: 1 } };
    const a = withActor(shared, ID);
    a.from("purchase_orders").update().eq();
    a.rpc();
    shared.from().insert(); // the shared client, directly
    expect(made.map((b) => b.headers[ACTOR_HEADER] ?? null)).toEqual([ID, ID, null]);
    expect(a.auth).toBe(shared.auth);
    expect(withActor(shared, null)).toBe(shared);
  });
});
