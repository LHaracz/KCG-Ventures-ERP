// lot_expiry_traceability.sql against the real migrations in PGlite:
// lot events (insert-only, latest wins, default active, notes, access),
// ingredient_lot_current used everywhere, retest_date at receiving, shelf
// life and the batch expiry default trigger (New York date, month ends,
// provided values kept, no recompute), set_batch_expiry, batch_ingredient_lots
// (insert-only) and complete_botaniqals_production_with_lots (unchanged
// without lots, validation, rollback), and the trace functions (fields,
// access, retail matching). Invented data only.
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { addEmployee, asAnon, asOwner, asService, asUser, createAccessDb, migration } from "./helpers/accessDb";
import { BFIX, trackProducts } from "./helpers/batchDb";
import { FIX } from "./helpers/fulfillmentDb";

let pg: PGlite;
const q = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await pg.query<T>(sql, params)).rows;
const one = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await q<T>(sql, params))[0];
const errorOf = async (sql: string, params: unknown[] = []) => {
  try {
    await pg.query(sql, params);
  } catch (e) {
    return String((e as Error).message);
  }
  return "no error";
};
const grants = `grant select, insert, update, delete on all tables in schema public to authenticated; grant all on all tables in schema public to service_role;`;
// The test-wide grants re-open these tables; the migration's revokes are put back.
const revokes = `revoke insert, update, delete on ingredient_lot_events, batch_ingredient_lots, batch_expiry_events from authenticated;`;

let logTypeId: string;
let supplierId: string;
let matA: string; // in the Rinse's BOM
let matB: string; // not in any BOM
let logsUser: string;
let fpUser: string; // Finished Products only
let noFeatureUser: string;
let adminUser: string;

const withUser = async (features: string[], admin = false) => {
  await asOwner(pg);
  const acc = await addEmployee(pg, { roles: admin ? ["Admin"] : [] });
  if (features.length) {
    const role = (await one<{ id: string }>(`insert into roles (name) values ($1) returning id`, [`Role ${Math.random().toString(36).slice(2, 8)}`])).id;
    for (const f of features) await q(`insert into role_features (role_id, feature_key) values ($1, $2)`, [role, f]);
    await q(`insert into employee_roles (employee_id, role_id) values ($1, $2)`, [acc.accountId, role]);
  }
  return acc.userId;
};
const receive = async (extra: Record<string, unknown>) => {
  await asService(pg);
  const r = await one<{ r: { entryId: string; internalLotId: string } }>(`select submit_receiving_entry($1::jsonb) as r`, [
    JSON.stringify({
      log_type_id: logTypeId,
      performed_at: "2026-11-10T15:00:00Z",
      performed_by_name: "Test Person",
      values: {},
      template_snapshot: {},
      supplier_id: supplierId,
      entry_mode: "simple",
      files: [],
      raw_material_id: matA,
      quantity_added: 500,
      material_unit_at_receipt: "g",
      ...extra,
    }),
  ]);
  await asOwner(pg);
  return r.r;
};
const lotNow = (id: string) => one<Record<string, unknown>>(`select * from ingredient_lot_current where lot_id = $1`, [id]);
const event = async (userId: string, lot: string, type: string, value: string, note: string | null = null) => {
  await asUser(pg, userId);
  try {
    return await errorOf(`select record_lot_event($1, $2, $3, $4)`, [lot, type, value, note]);
  } finally {
    await asOwner(pg);
  }
};

beforeAll(async () => {
  ({ pg } = await createAccessDb());
  for (const f of ["formulation.sql", "procurement_suppliers.sql", "receiving_coa_modes.sql"]) await pg.exec(migration(f));
  // shelf_life_days exists on products in production (outside the repo's migrations).
  await pg.exec(`alter table products add column if not exists shelf_life_days integer;`);
  await pg.exec(`create table if not exists bom_lines (id uuid primary key default gen_random_uuid(), product uuid, inventory_item uuid, qty_per_unit numeric, unit_label text);`);
  await pg.exec(grants);
  await pg.exec(migration("po_receiving_link.sql"));
  await pg.exec(migration("retail_invoices.sql"));
  await pg.exec(grants);
  logTypeId = (await one<{ id: string }>(`select id from log_types where special_type = 'receiving'`)).id;
  matA = (await one<{ id: string }>(`insert into inventory_items (name, unit, quantity_on_hand) values ('Ingredient A', 'g', 0) returning id`)).id;
  matB = (await one<{ id: string }>(`insert into inventory_items (name, unit, quantity_on_hand) values ('Ingredient B', 'g', 0) returning id`)).id;
  supplierId = (await one<{ id: string }>(`insert into suppliers (name) values ('Supplier One') returning id`)).id;
  await q(`insert into bom_lines (product, inventory_item, qty_per_unit, unit_label) values ($1, $2, 2, 'g')`, [BFIX.rinse, matA]);
  // A receipt that exists before the migration.
  await receive({ expiration_date: "2027-01-31" });
  await pg.exec(migration("lot_expiry_traceability.sql"));
  await pg.exec(grants);
  await pg.exec(revokes);
  logsUser = await withUser(["compliance.logs"]);
  fpUser = await withUser(["inventory.finished_products"]);
  noFeatureUser = await withUser([]);
  adminUser = await withUser([], true);
}, 90000);

describe("ingredient lot events", () => {
  it("retest date is stored at receiving; the current view starts from the receiving row with status active", async () => {
    const r = await receive({ expiration_date: "2027-03-01", retest_date: "2026-12-15" });
    expect(await lotNow(r.entryId)).toMatchObject({ internal_lot_id: r.internalLotId, status: "active", supplier_lot_number: null, event_count: 0 });
    const cur = await one<{ e: string; t: string }>(`select expiration_date::text as e, retest_date::text as t from ingredient_lot_current where lot_id = $1`, [r.entryId]);
    expect(cur).toEqual({ e: "2027-03-01", t: "2026-12-15" });
  });

  it("latest event per type wins; replacing a value or changing status needs a note; events are insert-only; receiving rows untouched", async () => {
    const r = await receive({});
    const before = await one(`select * from receiving_details where log_entry_id = $1`, [r.entryId]);
    expect(await event(logsUser, r.entryId, "expiry_set", "2027-05-01")).toBe("no error"); // Add expiry: no note needed
    expect(await event(logsUser, r.entryId, "expiry_set", "2027-06-01")).toMatch(/Add a note/);
    expect(await event(logsUser, r.entryId, "expiry_set", "2027-06-01", "Supplier corrected the label")).toBe("no error");
    expect(await event(logsUser, r.entryId, "status_changed", "used_up")).toMatch(/Add a note/);
    expect(await event(logsUser, r.entryId, "status_changed", "used_up", "Last bag used")).toBe("no error");
    expect(await event(logsUser, r.entryId, "status_changed", "used_up", "Again")).toMatch(/already used up/);
    expect(await event(logsUser, r.entryId, "status_changed", "active", "Found another bag")).toBe("no error");
    expect(await lotNow(r.entryId)).toMatchObject({ status: "active", status_note: "Found another bag", event_count: 4 });
    expect((await one<{ e: string }>(`select expiration_date::text as e from ingredient_lot_current where lot_id = $1`, [r.entryId])).e).toBe("2027-06-01");
    const ev = (await one<{ id: string }>(`select id from ingredient_lot_events where receiving_log_id = $1 limit 1`, [r.entryId])).id;
    expect(await errorOf(`update ingredient_lot_events set note = 'x' where id = $1`, [ev])).toMatch(/append-only/);
    expect(await errorOf(`delete from ingredient_lot_events where id = $1`, [ev])).toMatch(/append-only/);
    expect(await one(`select * from receiving_details where log_entry_id = $1`, [r.entryId])).toEqual(before);
  });

  it("a correction stays the same lot, and the view gives the same answer to every reader", async () => {
    const r = await receive({ expiration_date: "2027-02-01" });
    await receive({ corrects_entry_id: r.entryId, correction_reason: "Typo", quantity_added: 450, original_quantity_added: 500, expiration_date: "2027-02-15" });
    const asOwnerRow = await lotNow(r.entryId);
    expect(Number(asOwnerRow.quantity_received)).toBe(450);
    expect((await q(`select 1 from ingredient_lot_current where internal_lot_id = $1`, [r.internalLotId])).length).toBe(1);
    await asUser(pg, logsUser);
    const asUserRow = await lotNow(r.entryId);
    await asService(pg);
    const asServiceRow = await lotNow(r.entryId);
    await asOwner(pg);
    expect(asUserRow).toEqual(asOwnerRow);
    expect(asServiceRow).toEqual(asOwnerRow);
  });

  it("only Logs or Raw Materials holders may add events; anon is rejected; direct inserts are refused", async () => {
    const r = await receive({});
    expect(await event(noFeatureUser, r.entryId, "expiry_set", "2027-01-01")).toMatch(/do not have access/);
    expect(await event(fpUser, r.entryId, "expiry_set", "2027-01-01")).toMatch(/do not have access/);
    await asAnon(pg);
    expect(await errorOf(`select record_lot_event($1, 'expiry_set', '2027-01-01', null)`, [r.entryId])).toMatch(/permission denied/);
    await asUser(pg, logsUser);
    expect(await errorOf(`insert into ingredient_lot_events (receiving_log_id, event_type, expiration_date) values ($1, 'expiry_set', '2027-01-01')`, [r.entryId])).toMatch(
      /permission denied/,
    );
    await asOwner(pg);
  });
});

describe("shelf life and batch expiry", () => {
  const insertBatch = async (code: string, submittedAt: string, exp: string | null = null) =>
    (
      await one<{ id: string; e: string | null }>(
        `insert into finished_goods_batches (batch_code, product_id, submitted_at, initial_qty, remaining_qty, source, expiration_date)
         values ($1, $2, $3, 10, 10, 'opening_seed', $4) returning id, expiration_date::text as e`,
        [code, BFIX.cup, submittedAt, exp],
      )
    );

  it("defaults from the New York production date plus shelf_life_days; keeps a provided value; none without a shelf life; never recomputed", async () => {
    expect((await insertBatch("T00001", "2026-01-15T15:00:00Z")).e).toBeNull();
    await q(`update products set shelf_life_days = 0 where id = $1`, [BFIX.cup]);
    expect((await insertBatch("T00007", "2026-01-15T15:00:00Z")).e).toBeNull();
    await q(`update products set shelf_life_days = 30 where id = $1`, [BFIX.cup]);
    expect((await insertBatch("T00002", "2026-01-31T17:00:00Z")).e).toBe("2026-03-02");
    // 11:30 pm in New York on Mar 31 is already Apr 1 in UTC: the New York date is used.
    expect((await insertBatch("T00003", "2026-04-01T03:30:00Z")).e).toBe("2026-04-30");
    expect((await insertBatch("T00004", "2026-01-31T17:00:00Z", "2030-01-01")).e).toBe("2030-01-01");
    const b = await insertBatch("T00005", "2026-06-10T15:00:00Z");
    await q(`update products set shelf_life_days = 730 where id = $1`, [BFIX.cup]);
    expect((await one<{ e: string }>(`select expiration_date::text as e from finished_goods_batches where id = $1`, [b.id])).e).toBe("2026-07-10");
    await q(`update products set shelf_life_days = null where id = $1`, [BFIX.cup]);
  });

  it("set_batch_expiry: Finished Products only, a note to replace, history kept", async () => {
    const b = await insertBatch("T00006", "2026-06-10T15:00:00Z");
    await asUser(pg, logsUser);
    expect(await errorOf(`select set_batch_expiry($1, '2027-06-10', null)`, [b.id])).toMatch(/do not have access/);
    await asUser(pg, fpUser);
    expect(await errorOf(`select set_batch_expiry($1, '2027-06-10', null)`, [b.id])).toBe("no error");
    expect(await errorOf(`select set_batch_expiry($1, '2027-07-10', null)`, [b.id])).toMatch(/Add a note/);
    expect(await errorOf(`select set_batch_expiry($1, '2027-07-10', 'Stability data')`, [b.id])).toBe("no error");
    await asOwner(pg);
    expect(await q(`select old_expiration_date::text as o, new_expiration_date::text as n, note from batch_expiry_events where batch_id = $1 order by created_at, new_expiration_date`, [b.id])).toEqual([
      { o: null, n: "2027-06-10", note: null },
      { o: "2027-06-10", n: "2027-07-10", note: "Stability data" },
    ]);
  });
});

describe("production completion with lots", () => {
  const snapshot = { lines: [], total_cost: 0 };
  let cycle2: string;
  let cycle3: string;
  let lotA: string;
  let lotB: string;
  let lotUsed: string;
  beforeAll(async () => {
    await trackProducts(pg, [BFIX.rinse, FIX.gum]);
    lotA = (await receive({ raw_material_id: matA })).entryId;
    lotB = (await receive({ raw_material_id: matB })).entryId;
    lotUsed = (await receive({ raw_material_id: matA })).entryId;
    await event(logsUser, lotUsed, "status_changed", "used_up", "Empty");
    const mk = async () =>
      (await one<{ id: string }>(`insert into production_cycles (user_id, status, start_date, end_date, business_type) values ($1, 'planned', '2026-11-01', '2026-11-02', 'BotanIQals') returning id`, [FIX.user])).id;
    cycle2 = await mk();
    cycle3 = await mk();
  });
  const completeWith = async (cycle: string, lots: unknown) => {
    await asService(pg);
    try {
      return (await one<{ r: Record<string, unknown> }>(`select complete_botaniqals_production_with_lots($1, $2::jsonb, $3::jsonb, '2026-11-03T15:00:00Z', $4::jsonb) as r`, [
        cycle,
        JSON.stringify({ [BFIX.rinse]: 5 }),
        JSON.stringify(snapshot),
        lots == null ? null : JSON.stringify(lots),
      ])).r;
    } finally {
      await asOwner(pg);
    }
  };
  const batchCount = async (cycle: string) => (await one<{ n: number }>(`select count(*)::int as n from finished_goods_batches where production_cycle_id = $1`, [cycle])).n;

  it("without lots it behaves exactly like the existing function", async () => {
    const before = await one<{ n: number }>(`select count(*)::int as n from batch_ingredient_lots`);
    const r = await completeWith(BFIX.cycle1, null);
    expect(Object.keys(r).sort()).toEqual(["already_completed", "batches"]);
    expect(r.already_completed).toBe(false);
    expect(await one<{ n: number }>(`select count(*)::int as n from batch_ingredient_lots`)).toEqual(before);
    expect(await batchCount(BFIX.cycle1)).toBe(1);
  });

  it("rejects a lot of another ingredient, an ingredient not in the BOM, and an inactive lot, rolling back the batches", async () => {
    const rows = (lot: string | null, material = matA) => ({ recorded_by: logsUser, rows: [{ product_id: BFIX.rinse, raw_material_id: material, lot_id: lot }] });
    await expect(completeWith(cycle2, rows(lotB))).rejects.toThrow(/not a lot of Ingredient A/);
    await expect(completeWith(cycle2, rows(lotB, matB))).rejects.toThrow(/Ingredient B is not an ingredient of Test Rinse/);
    await expect(completeWith(cycle2, rows(lotUsed))).rejects.toThrow(/marked used up/);
    expect(await batchCount(cycle2)).toBe(0);
    expect((await one<{ s: string }>(`select status as s from production_cycles where id = $1`, [cycle2])).s).toBe("planned");
  });

  it("records the lots (a blank row = lot not recorded) in the same transaction; rows are insert-only", async () => {
    const r = await completeWith(cycle3, {
      recorded_by: logsUser,
      rows: [
        { product_id: BFIX.rinse, raw_material_id: matA, lot_id: lotA, quantity_used: 10 },
        { product_id: BFIX.rinse, raw_material_id: matA, lot_id: null },
      ],
    });
    const batchId = (r.batches as Array<{ batch_id: string }>)[0].batch_id;
    const rows = await q<{ id: string; ingredient_lot_id: string | null; quantity_used: string | null; recorded_by: string }>(
      `select id, ingredient_lot_id, quantity_used, recorded_by from batch_ingredient_lots where batch_id = $1 order by ingredient_lot_id nulls last`,
      [batchId],
    );
    expect(rows.map((x) => [x.ingredient_lot_id, x.quantity_used == null ? null : Number(x.quantity_used), x.recorded_by])).toEqual([
      [lotA, 10, logsUser],
      [null, null, logsUser],
    ]);
    expect(await errorOf(`update batch_ingredient_lots set quantity_used = 1 where id = $1`, [rows[0].id])).toMatch(/append-only/);
    expect(await errorOf(`delete from batch_ingredient_lots where id = $1`, [rows[0].id])).toMatch(/append-only/);
    await asUser(pg, logsUser);
    expect(await errorOf(`insert into batch_ingredient_lots (batch_id, raw_material_id) values ($1, $2)`, [batchId, matA])).toMatch(/permission denied/);
    await asOwner(pg);
  });

  it("is not callable by signed-in users or anon", async () => {
    await asUser(pg, adminUser);
    expect(await errorOf(`select complete_botaniqals_production_with_lots($1, '{}'::jsonb, '{}'::jsonb)`, [cycle2])).toMatch(/permission denied/);
    await asAnon(pg);
    expect(await errorOf(`select complete_botaniqals_production_with_lots($1, '{}'::jsonb, '{}'::jsonb)`, [cycle2])).toMatch(/permission denied/);
    await asOwner(pg);
  });
});

describe("trace functions", () => {
  let lot: string;
  let batchId: string;
  let oldBatch: string;
  beforeAll(async () => {
    await trackProducts(pg, [BFIX.rinse, FIX.gum]);
    const r = await receive({ raw_material_id: matA, expiration_date: "2027-04-01" });
    lot = r.entryId;
    const cycle = (await one<{ id: string }>(`insert into production_cycles (user_id, status, start_date, end_date, business_type) values ($1, 'planned', '2026-11-05', '2026-11-06', 'BotanIQals') returning id`, [FIX.user])).id;
    await asService(pg);
    const res = (await one<{ r: { batches: Array<{ batch_id: string }> } }>(`select complete_botaniqals_production_with_lots($1, $2::jsonb, '{"lines":[],"total_cost":0}'::jsonb, '2026-11-06T15:00:00Z', $3::jsonb) as r`, [
      cycle,
      JSON.stringify({ [BFIX.rinse]: 20 }),
      JSON.stringify({ recorded_by: logsUser, rows: [{ product_id: BFIX.rinse, raw_material_id: matA, lot_id: lot, quantity_used: 40 }] }),
    ])).r;
    await asOwner(pg);
    batchId = res.batches[0].batch_id;
    oldBatch = (await one<{ id: string }>(`insert into finished_goods_batches (batch_code, product_id, submitted_at, initial_qty, remaining_qty, source) values ('T09999', $1, '2026-08-01T15:00:00Z', 5, 5, 'opening_seed') returning id`, [FIX.gum])).id;
    await q(`insert into order_batch_picks (order_id, order_name, product_id, batch_id, qty) values ('9001', '#1001', $1, $2, 3), ('9002', '#1002', $1, $2, 2), ('9003', '#1003', $1, $2, 1)`, [BFIX.rinse, batchId]);
    await q(`insert into order_batch_picks (order_id, order_name, product_id, batch_id, qty, reversed_at, reversed_reason) values ('9004', '#1004', $1, $2, 4, now(), 'Returned to picking')`, [BFIX.rinse, batchId]);
    await q(`insert into order_status (shopify_order_id, status) values ('9001', 'fulfilled'), ('9002', 'label_printed') on conflict (shopify_order_id) do update set status = excluded.status`);
    await q(`insert into fulfillment_log (shopify_order_id, tracking_number, fulfilled_at) values ('9001', 'TRACK-OLD', '2026-11-08T15:00:00Z')`);
    await q(`update fulfillment_log set voided_at = now() where tracking_number = 'TRACK-OLD'`);
    await q(`insert into fulfillment_log (shopify_order_id, tracking_number, fulfilled_at) values ('9001', 'TRACK-1', '2026-11-09T15:00:00Z')`);
    const cp = (await one<{ id: string }>(`select id from company_profiles limit 1`)).id;
    const retailer = (await one<{ id: string }>(`insert into retailers (name) values ('Store One') returning id`)).id;
    const inv = (n: string, order: string) =>
      q(
        `insert into invoices (invoice_number, prefix, year, sequence, order_number, company_profile_id, retailer_id, invoice_date, delivery_date, terms_type, net_days, due_date)
         values ($1, 'INV', 2026, $2, $3, $4, $5, '2026-11-10', '2026-11-12', 'net', 30, '2026-12-10')`,
        [n, Number(n.slice(-3)), order, cp, retailer],
      );
    await inv("INV-2026-001", " #1001 "); // exact after trimming and "#"
    await inv("INV-2026-002", "1002"); // ambiguous: two invoices for #1002
    await inv("INV-2026-003", "#1002");
    await inv("INV-2026-004", "100"); // partial: never matches #1003
  });

  const asTracer = async <T>(userId: string, sql: string, params: unknown[]) => {
    await asUser(pg, userId);
    try {
      return (await one<{ r: T }>(sql, params)).r;
    } finally {
      await asOwner(pg);
    }
  };
  type Trace = {
    kind: string;
    lot?: Record<string, unknown>;
    batch?: Record<string, unknown>;
    batches: Array<Record<string, unknown>>;
    lots: Array<Record<string, unknown>>;
    orders: Array<Record<string, unknown>>;
    retail: { rows: Array<Record<string, unknown>>; matched_count: number; ambiguous_count: number; visible: boolean };
  };

  it("forward: lot → batches → orders, reversed picks excluded, current label's tracking, only the allowed fields", async () => {
    const t = await asTracer<Trace>(logsUser, `select trace_forward($1) as r`, [lot]);
    expect(Object.keys(t).sort()).toEqual(["batches", "kind", "lot", "lots", "orders", "retail"]);
    expect(Object.keys(t.lot!).sort()).toEqual(
      ["coa_files", "coa_received", "expiration_date", "internal_lot_id", "lot_id", "material_name", "material_unit", "quantity_received", "raw_material_id", "received_at", "retest_date", "status", "supplier_lot_number", "supplier_name", "unit_at_receipt"].sort(),
    );
    expect(t.batches.map((b) => [b.batch_id, b.lot_usage_recorded, Number(b.quantity_used)])).toEqual([[batchId, true, 40]]);
    expect(t.orders.map((o) => [o.order_name, o.units, o.status, o.tracking_number, o.ship_date])).toEqual([
      ["#1001", 3, "fulfilled", "TRACK-1", "2026-11-09"],
      ["#1002", 2, "label_printed", null, null],
      ["#1003", 1, null, null, null],
    ]);
    expect(Object.keys(t.orders[0]).sort()).toEqual(["batches", "order_id", "order_name", "ship_date", "status", "tracking_number", "tracking_url", "units"]);
    const flat = JSON.stringify(t);
    expect(flat).not.toMatch(/email|customer|city|province/i);
  });

  it("retail: exact match only; ambiguous shows none; rows only for admins", async () => {
    const t = await asTracer<Trace>(logsUser, `select trace_forward($1) as r`, [lot]);
    expect(t.retail).toEqual({ rows: [], matched_count: 1, ambiguous_count: 1, visible: false });
    const a = await asTracer<Trace>(adminUser, `select trace_forward($1) as r`, [lot]);
    expect(a.retail.visible).toBe(true);
    expect(a.retail.rows).toEqual([{ order_name: "#1001", invoice_number: "INV-2026-001", invoice_date: "2026-11-10", retailer: "Store One" }]);
  });

  it("backward: batch → lots used and orders; an old batch says lot usage not recorded", async () => {
    const t = await asTracer<Trace>(logsUser, `select trace_backward($1) as r`, [batchId]);
    expect(t.batch).toMatchObject({ batch_id: batchId, product_name: "Test Rinse", production_date: "2026-11-06", lot_usage_recorded: true });
    expect(t.lots.map((l) => [l.lot_id, l.recorded, l.supplier_lot_number])).toEqual([[lot, true, null]]);
    expect(t.orders).toHaveLength(3);
    const old = await asTracer<Trace>(logsUser, `select trace_backward($1) as r`, [oldBatch]);
    expect(old.batch).toMatchObject({ lot_usage_recorded: false });
    expect(old.lots).toEqual([]);
    expect(old.orders).toEqual([]);
  });

  it("search finds lot numbers and batch codes; Logs feature only; anon rejected", async () => {
    const internal = (await one<{ i: string }>(`select internal_lot_id as i from ingredient_lot_current where lot_id = $1`, [lot])).i;
    await asUser(pg, logsUser);
    const hits = await q<{ kind: string; id: string; detail: string }>(`select * from trace_search($1)`, [internal]);
    expect(hits).toEqual([expect.objectContaining({ kind: "lot", id: lot, detail: expect.stringContaining("No lot number") })]);
    expect((await q<{ kind: string }>(`select * from trace_search('T099')`)).map((h) => h.kind)).toEqual(["batch"]);
    for (const user of [noFeatureUser, fpUser]) {
      await asUser(pg, user);
      expect(await errorOf(`select trace_forward($1)`, [lot])).toMatch(/do not have access to Lot Traceability/);
      expect(await errorOf(`select trace_backward($1)`, [batchId])).toMatch(/do not have access to Lot Traceability/);
      expect(await errorOf(`select * from trace_search('RM')`)).toMatch(/do not have access to Lot Traceability/);
    }
    await asAnon(pg);
    expect(await errorOf(`select trace_forward($1)`, [lot])).toMatch(/permission denied/);
    expect(await errorOf(`select * from trace_search('RM')`)).toMatch(/permission denied/);
    await asUser(pg, logsUser);
    expect(await errorOf(`select _trace_orders(array[$1::uuid])`, [batchId])).toMatch(/permission denied/);
    await asOwner(pg);
  });
});

describe("migration", () => {
  it("is safe to run twice and keeps events and lot links", async () => {
    const before = await one(`select (select count(*)::int from ingredient_lot_events) as e, (select count(*)::int from batch_ingredient_lots) as b`);
    await pg.exec(migration("lot_expiry_traceability.sql"));
    await pg.exec(grants);
    await pg.exec(revokes);
    expect(await one(`select (select count(*)::int from ingredient_lot_events) as e, (select count(*)::int from batch_ingredient_lots) as b`)).toEqual(before);
  });
});
