// activity_log.sql against the real migrations in PGlite (invented data):
// append-only (update, delete and truncate rejected), admins read it,
// nobody inserts directly, a covered update logs only changed allowed
// columns, a non-allowed change logs nothing, deletes always log with the
// label, readable permission entries, who made the change (browser user,
// service role with a verified header, a forged header ignored, 'System'),
// formula ingredient saves (one entry per save: changed amount, added line,
// no change, cleared), and a failing logger never fails the write.
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { addEmployee, applyPolicies, asOwner, asService, asUser, createAccessDb, migration } from "./helpers/accessDb";

let pg: PGlite;
let admin: { userId: string; accountId: string };
let staff: { userId: string; accountId: string };
let cp: string;
let fpId: string;
let formId: string;
let salt: string;
let water: string;
const q = async <T = Record<string, unknown>>(sql: string, p: unknown[] = []) => (await pg.query<T>(sql, p)).rows;
const errorOf = async (sql: string, p: unknown[] = []) => {
  try {
    await pg.query(sql, p);
  } catch (e) {
    return (e as Error).message;
  }
  return "no error";
};
type Row = { actor_id: string | null; actor_name: string; area: string; action: string; table_name: string; record_id: string | null; record_label: string | null; changes: Record<string, { old?: unknown; new?: unknown; changed?: boolean }> | null; source: string };
const log = () => q<Row>(`select * from activity_log order by occurred_at, id`);
async function as<T>(userId: string, fn: () => Promise<T>): Promise<T> {
  await asUser(pg, userId);
  try {
    return await fn();
  } finally {
    await asOwner(pg);
  }
}
async function asServer<T>(headers: Record<string, string> | null, fn: () => Promise<T>): Promise<T> {
  await asService(pg);
  await pg.query(`select set_config('request.headers', $1, false)`, [headers ? JSON.stringify(headers) : ""]);
  try {
    return await fn();
  } finally {
    await pg.query(`select set_config('request.headers', '', false)`);
    await asOwner(pg);
  }
}
const newPo = async (n: string) =>
  (
    await q<{ id: string }>(
      `insert into purchase_orders (po_number, prefix, year, sequence, company_profile_id, company_snapshot, order_date, needed_by_date, vendor_name, vendor_address_line1, vendor_city, vendor_state, vendor_zip, vendor_country,
        ship_to, payment_terms, shipping_method, freight_terms, prepared_by_name, authorized_by_name, authorized_by_title, buyer_phone, buyer_email, subtotal, tax_amount, total, terms_text)
       values ($1, 'EG', 2027, 1, $2, '{}', '2027-01-05', '2027-01-19', 'Sample Supply Co.', '1 Example Way', 'Testville', 'DE', '19700', 'US', '{}', 'Net 30', 'Ground', 'Prepaid', 'Sam Example', 'Sam Example', 'Buyer', '(555) 010-0142', 'orders@example.test', 100, 0, 100, 'Terms') returning id`,
      [n, cp],
    )
  )[0].id;

beforeAll(async () => {
  ({ pg } = await createAccessDb());
  admin = await addEmployee(pg, { roles: ["Admin"], first: "Avery", last: "Admin" });
  staff = await addEmployee(pg, { roles: [], first: "Sam", last: "Example" });
  await applyPolicies(pg);
  await asOwner(pg);
  await pg.exec(`
    alter table products add column if not exists unit text;
    alter table products add column if not exists sale_price_per_unit numeric;
    alter table products add column if not exists deleted_at timestamptz;
    alter table products add column if not exists is_microgreen boolean default false;
    alter table products add column if not exists notes text;
  `);
  await pg.exec(migration("formulation.sql"));
  await pg.exec(`grant select, insert, update, delete on all tables in schema public to authenticated; grant all on all tables in schema public to service_role;`);
  await pg.exec(migration("activity_log.sql"));
  await pg.exec(migration("activity_log.sql")); // safe to run again
  cp = (await q<{ id: string }>(`insert into company_profiles (display_name, legal_name, po_prefix) values ('Example Goods', 'Example Goods LLC', 'EG') returning id`))[0].id;
  salt = (await q<{ id: string }>(`insert into inventory_items (name, unit, cost_per_unit) values ('Sea Salt', 'g', 0.02) returning id`))[0].id;
  water = (await q<{ id: string }>(`insert into inventory_items (name, unit, cost_per_unit) values ('Purified Water', 'ml', 0.001) returning id`))[0].id;
  fpId = (await q<{ id: string }>(`insert into formulation_products (name, status) values ('Fresh Breath Spray', 'in_development') returning id`))[0].id;
  formId = (await q<{ id: string }>(`insert into formulations (formulation_product_id, version_number, status, source) values ($1, 3, 'draft', 'new') returning id`, [fpId]))[0].id;
}, 120_000);
beforeEach(async () => {
  await pg.exec(`alter table activity_log disable trigger activity_log_no_change; alter table activity_log disable trigger activity_log_no_truncate; delete from activity_log; delete from activity_line_parks;
    alter table activity_log enable trigger activity_log_no_change; alter table activity_log enable trigger activity_log_no_truncate;`);
});

describe("the log table", () => {
  it("is append-only: update, delete and truncate are rejected", async () => {
    await newPo("1042");
    expect((await log()).length).toBe(1);
    expect(await errorOf(`update activity_log set actor_name = 'Someone'`)).toMatch(/append-only/);
    expect(await errorOf(`delete from activity_log`)).toMatch(/append-only/);
    expect(await errorOf(`truncate activity_log`)).toMatch(/append-only/);
  });

  it("admins read it; others see nothing and nobody inserts directly", async () => {
    await newPo("1043");
    expect(await as(admin.userId, async () => (await q(`select * from activity_log`)).length)).toBe(1);
    expect(await as(staff.userId, async () => (await q(`select * from activity_log`)).length)).toBe(0);
    const ins = `insert into activity_log (area, action, table_name) values ('Pricing', 'updated', 'products')`;
    expect(await as(admin.userId, () => errorOf(ins))).toMatch(/permission denied|row-level/);
    expect(await as(staff.userId, () => errorOf(ins))).toMatch(/permission denied|row-level/);
    expect(await asServer(null, () => errorOf(ins))).toMatch(/permission denied/);
    expect(await as(staff.userId, () => errorOf(`select log_activity('Pricing', 'updated', 'products', 'x', 'x', '{}')`))).toMatch(/permission denied/);
  });
});

describe("what is logged", () => {
  it("an update logs only the changed allowed columns; a non-allowed change logs nothing", async () => {
    const po = await newPo("1044");
    await q(`update purchase_orders set total = 250, notes_to_vendor = 'leave at the dock', updated_at = now() + interval '1 minute' where id = $1`, [po]);
    await q(`update purchase_orders set notes_to_vendor = 'changed again', internal_notes = 'x' where id = $1`, [po]);
    await q(`update purchase_orders set total = 250.00 where id = $1`, [po]); // same number
    const rows = (await log()).filter((r) => r.action !== "created");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ area: "Purchase orders", action: "updated", table_name: "purchase_orders", record_id: po, record_label: "PO 1044" });
    expect(rows[0].changes).toEqual({ total: { old: 100, new: 250 } });
  });

  it("status changes, soft deletes and hard deletes are logged with the label", async () => {
    const po = await newPo("1045");
    await q(`update purchase_orders set deleted_at = now() where id = $1`, [po]);
    const item = (await q<{ id: string }>(`insert into inventory_items (name, unit, cost_per_unit) values ('Peppermint Oil', 'ml', 0.5) returning id`))[0].id;
    await q(`update inventory_items set quantity_on_hand = 40 where id = $1`, [item]); // not an allowed column
    await q(`delete from inventory_items where id = $1`, [item]);
    const rows = await log();
    expect(rows.map((r) => [r.table_name, r.action, r.record_label])).toEqual([
      ["purchase_orders", "created", "PO 1045"],
      ["purchase_orders", "deleted", "PO 1045"],
      ["inventory_items", "created", "Peppermint Oil"],
      ["inventory_items", "deleted", "Peppermint Oil"],
    ]);
  });

  it("production usage adjustments are not logged; manual ones are", async () => {
    await q(`insert into inventory_adjustments (inventory_item, adjustment_type, quantity_delta) values ($1, 'usage', -5), ($1, 'cycle_count', 3)`, [salt]);
    expect((await log()).map((r) => [r.record_label, r.changes])).toEqual([["Adjustment: Sea Salt", { adjustment_type: { old: null, new: "cycle_count" }, quantity_delta: { old: null, new: 3 } }]]);
  });

  it("role_features changes are readable permission entries", async () => {
    const role = (await q<{ id: string }>(`insert into roles (name) values ('Manager') returning id`))[0].id;
    await q(`insert into role_features (role_id, feature_key) values ($1, 'documents.send_emails')`, [role]);
    await q(`delete from role_features where role_id = $1`, [role]);
    await q(`insert into employee_roles (employee_id, role_id) values ($1, $2)`, [staff.accountId, role]);
    const rows = (await log()).filter((r) => r.action === "permission_changed");
    expect(rows.map((r) => [r.table_name, r.record_label, r.changes])).toEqual([
      ["role_features", "Manager", { feature_key: { old: null, new: "documents.send_emails" } }],
      ["role_features", "Manager", { feature_key: { old: "documents.send_emails", new: null } }],
      ["employee_roles", "Sam Example", { role: { old: null, new: "Manager" } }],
    ]);
  });
});

describe("who made the change", () => {
  it("a browser user is credited by auth.uid(), and a forged header is ignored", async () => {
    // A signed-in session's claims (authenticated role) with a header naming someone else.
    await pg.query(`select set_config('request.jwt.claim.sub', $1, false), set_config('request.jwt.claim.role', 'authenticated', false), set_config('request.headers', $2, false)`, [
      staff.userId,
      JSON.stringify({ "x-erp-actor": admin.accountId }),
    ]);
    try {
      await pg.query(`update inventory_items set cost_per_unit = 0.03 where id = $1`, [salt]);
    } finally {
      await pg.query(`select set_config('request.headers', '', false)`);
      await asOwner(pg);
    }
    const [row] = await log();
    expect(row).toMatchObject({ actor_id: staff.accountId, actor_name: "Sam Example", source: "app", record_label: "Sea Salt" });
    expect(row.changes).toEqual({ cost_per_unit: { old: 0.02, new: 0.03 } });
  });

  it("a service-role write with the header records that employee; without it (or with an unknown id) it's System", async () => {
    await asServer({ "x-erp-actor": admin.accountId }, () => newPo("1046"));
    await asServer(null, () => newPo("1047"));
    await asServer({ "x-erp-actor": "00000000-0000-4000-8000-000000000000" }, () => newPo("1048"));
    await asServer({ "x-erp-actor": "not-an-id" }, () => newPo("1049"));
    expect((await log()).map((r) => [r.record_label, r.actor_id, r.actor_name, r.source])).toEqual([
      ["PO 1046", admin.accountId, "Avery Admin", "server"],
      ["PO 1047", null, "System", "server"],
      ["PO 1048", null, "System", "server"],
      ["PO 1049", null, "System", "server"],
    ]);
  });
});

describe("formula ingredient saves", () => {
  const saveBatch = async (lines: Array<[string, number]>) => {
    await q(`delete from formulation_lines where formulation_id = $1`, [formId]);
    if (!lines.length) return;
    const values = lines.map((_, i) => `($1, 'inventory_item', $${i * 2 + 2}, $${i * 2 + 3}, ${i})`).join(", ");
    await q(`insert into formulation_lines (formulation_id, line_type, raw_material_id, qty_per_unit, sort_order) values ${values}`, [formId, ...lines.flat()]);
  };
  const entries = async () => (await log()).filter((r) => r.table_name === "formulation_lines");

  it("one entry per save with only the differences", async () => {
    await saveBatch([[salt, 2], [water, 90]]); // first save: both added
    expect(await entries()).toHaveLength(1);
    await saveBatch([[salt, 3], [water, 90]]); // one amount changed
    await saveBatch([[salt, 3], [water, 90]]); // no change: nothing
    const rows = await entries();
    expect(rows).toHaveLength(2);
    expect(rows[1]).toMatchObject({ area: "Formulas", action: "updated", record_id: fpId, record_label: "Fresh Breath Spray v3" });
    expect(rows[1].changes).toEqual({ "Sea Salt": { old: "2 g", new: "3 g" } });
  });

  it("a save that adds a line", async () => {
    await saveBatch([[salt, 3]]);
    await saveBatch([[salt, 3], [water, 80]]);
    expect((await entries())[1].changes).toEqual({ "Purified Water": { old: null, new: "80 ml" } });
  });

  it("a save that clears all lines is logged as cleared (after the grace period, without a job)", async () => {
    await saveBatch([[salt, 4], [water, 70]]);
    await saveBatch([]);
    expect(await entries()).toHaveLength(1);
    await q(`update activity_line_parks set parked_at = now() - interval '5 minutes'`);
    await asServer(null, () => q(`select settle_activity_parks()`)); // what the log page does before reading
    const rows = await entries();
    expect(rows).toHaveLength(2);
    const cleared = rows.find((r) => r.action === "deleted")!; // dated when the lines were deleted
    expect(cleared).toMatchObject({ record_id: fpId, record_label: "Fresh Breath Spray v3" });
    expect(cleared.changes).toEqual({ "Sea Salt": { old: "4 g", new: null }, "Purified Water": { old: "70 ml", new: null } });
  });
});

describe("never blocks a save", () => {
  it("a failing logger does not fail the underlying write", async () => {
    await pg.exec(`alter table activity_log add constraint activity_log_test_break check (false) not valid`);
    try {
      const po = await newPo("1050");
      expect(await errorOf(`update purchase_orders set total = 999 where id = $1`, [po])).toBe("no error");
      expect(Number((await q<{ total: string }>(`select total from purchase_orders where id = $1`, [po]))[0].total)).toBe(999);
      expect(await log()).toEqual([]);
    } finally {
      await pg.exec(`alter table activity_log drop constraint activity_log_test_break`);
    }
  });
});
