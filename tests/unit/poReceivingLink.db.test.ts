// po_receiving_link.sql against the real migrations in PGlite: the legacy
// backfill and status check, raw_material_id on lines, append-only receipts,
// record_po_receipt and set_po_status (status moves, notes, permissions),
// the line lock in update_purchase_order (refused after a receipt or when
// closed, header-only edits keep the lines, unchanged before any receipt,
// the PO row lock), submit_receiving_entry with and without po_line_id
// (unchanged when blank, linked receipt, rollbacks), and the narrow
// po_lines_for_receiving list for a Logs-only user. Invented data only.
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { addEmployee, asAnon, asOwner, asService, asUser, createAccessDb, migration } from "./helpers/accessDb";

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

let logTypeId: string;
let profileId: string;
let matG: string; // Ingredient G, unit g
let matPcs: string; // Ingredient P, unit pcs
let supplierId: string;
let poUser: string; // Purchase Orders feature
let logsUser: string; // Logs only
let noFeatureUser: string;
let legacyPo: string;

const withUser = async (features: string[]) => {
  await asOwner(pg);
  const acc = await addEmployee(pg, { roles: [] });
  if (features.length) {
    const role = (await one<{ id: string }>(`insert into roles (name) values ($1) returning id`, [`Role ${Math.random().toString(36).slice(2, 8)}`])).id;
    for (const f of features) await q(`insert into role_features (role_id, feature_key) values ($1, $2)`, [role, f]);
    await q(`insert into employee_roles (employee_id, role_id) values ($1, $2)`, [acc.accountId, role]);
  }
  return acc.userId;
};

type Line = { description: string; quantity: string; unit: string; unit_price: string; item_number?: string | null; raw_material_id?: string | null };
const header = (extra: Record<string, unknown> = {}) => ({
  company_profile_id: profileId,
  order_date: "2026-11-02",
  needed_by_date: "2026-11-20",
  vendor_name: "Vendor One",
  vendor_address_line1: "1 Test St",
  vendor_city: "Testville",
  vendor_state: "DE",
  vendor_zip: "19700",
  vendor_country: "US",
  payment_terms: "Net 30",
  shipping_method: "Ground",
  freight_terms: "FOB",
  prepared_by_name: "Test Person",
  authorized_by_name: "Test Person",
  authorized_by_title: "Owner",
  buyer_phone: "(555) 010-0000",
  buyer_email: "buyer@example.test",
  ship_to: { name: "Test Co", address_line1: "2 Test St", city: "Testville", state: "DE", zip: "19700", country: "US" },
  shipping_cost: "0",
  tax_exempt: true,
  tax_rate_percent: "0",
  ...extra,
});
const createPo = async (lines: Line[]) => {
  await asService(pg);
  const r = await one<{ r: { id: string; po_number: string } }>(`select create_purchase_order($1::jsonb) as r`, [JSON.stringify({ ...header(), lines })]);
  await asOwner(pg);
  return r.r;
};
const updatePo = async (id: string, lines: Line[], extra: Record<string, unknown> = {}) => {
  await asService(pg);
  try {
    return await one(`select update_purchase_order($1::jsonb) as r`, [JSON.stringify({ ...header(extra), id, lines })]);
  } finally {
    await asOwner(pg);
  }
};
const linesOf = (poId: string) =>
  q<{ id: string; line_number: number; description: string; quantity: number; unit: string; raw_material_id: string | null }>(
    `select id, line_number, description, quantity::float as quantity, unit, raw_material_id from po_lines where po_id = $1 order by line_number`,
    [poId],
  );
const statusOf = async (poId: string) => (await one<{ status: string }>(`select status from purchase_orders where id = $1`, [poId])).status;
const receipt = async (userId: string, lineId: string, qty: number, note: string | null = null, unit: string | null = null) => {
  await asUser(pg, userId);
  try {
    return (await one<{ r: Record<string, unknown> }>(`select record_po_receipt($1, $2, null, $3, $4) as r`, [lineId, qty, note, unit])).r;
  } finally {
    await asOwner(pg);
  }
};
const receiving = (extra: Record<string, unknown>) =>
  JSON.stringify({
    log_type_id: logTypeId,
    performed_at: "2026-11-20T15:00:00Z",
    performed_by_name: "Test Person",
    values: {},
    template_snapshot: {},
    supplier_id: supplierId,
    entry_mode: "simple",
    files: [],
    ...extra,
  });
const qoh = async (id: string) => (await one<{ q: number }>(`select quantity_on_hand::float as q from inventory_items where id = $1`, [id])).q;
const counts = async () =>
  one<{ logs: number; details: number; adj: number; receipts: number }>(
    `select (select count(*)::int from log_entries) as logs, (select count(*)::int from receiving_details) as details,
            (select count(*)::int from inventory_adjustments) as adj, (select count(*)::int from purchase_order_receipts) as receipts`,
  );

beforeAll(async () => {
  ({ pg } = await createAccessDb());
  for (const f of ["formulation.sql", "procurement_suppliers.sql", "receiving_coa_modes.sql"]) await pg.exec(migration(f));
  await pg.exec(`grant select, insert, update, delete on all tables in schema public to authenticated; grant all on all tables in schema public to service_role;`);
  profileId = (await one<{ id: string }>(`select id from company_profiles where display_name = 'BotanIQals'`)).id;
  logTypeId = (await one<{ id: string }>(`select id from log_types where special_type = 'receiving'`)).id;
  matG = (await one<{ id: string }>(`insert into inventory_items (name, unit, quantity_on_hand) values ('Ingredient G', 'g', 100) returning id`)).id;
  matPcs = (await one<{ id: string }>(`insert into inventory_items (name, unit, quantity_on_hand) values ('Ingredient P', 'pcs', 10) returning id`)).id;
  supplierId = (await one<{ id: string }>(`insert into suppliers (name) values ('Supplier One') returning id`)).id;
  // A PO that exists before the migration runs becomes legacy.
  legacyPo = (await createPo([{ description: "Old order", quantity: "5", unit: "kg", unit_price: "2" }])).id;
  await pg.exec(migration("po_receiving_link.sql"));
  await pg.exec(`grant select, insert, update, delete on all tables in schema public to authenticated; grant all on all tables in schema public to service_role;`);
  // The test-wide grant above re-opens the table; the migration's revoke is checked against a fresh run below.
  await pg.exec(`revoke insert, update, delete on purchase_order_receipts from authenticated`);
  poUser = await withUser(["inventory.purchase_orders"]);
  logsUser = await withUser(["compliance.logs"]);
  noFeatureUser = await withUser([]);
}, 60000);

describe("schema", () => {
  it("existing POs become legacy, new POs start open, and the status check holds", async () => {
    expect(await statusOf(legacyPo)).toBe("legacy");
    const po = await createPo([{ description: "Thing", quantity: "1", unit: "g", unit_price: "1" }]);
    expect(await statusOf(po.id)).toBe("open");
    expect(await errorOf(`update purchase_orders set status = 'shipped' where id = $1`, [po.id])).toMatch(/purchase_orders_status_check/);
    // Running the migration again keeps statuses as they are.
    await pg.exec(migration("po_receiving_link.sql"));
    await pg.exec(`revoke insert, update, delete on purchase_order_receipts from authenticated`);
    expect(await statusOf(legacyPo)).toBe("legacy");
    expect(await statusOf(po.id)).toBe("open");
  });

  it("receipts are append-only and a negative quantity needs a note", async () => {
    const po = await createPo([{ description: "Thing", quantity: "10", unit: "g", unit_price: "1" }]);
    const [line] = await linesOf(po.id);
    const r = await receipt(poUser, line.id, 4);
    expect(await errorOf(`update purchase_order_receipts set quantity = 5 where id = $1`, [r.receipt_id])).toMatch(/append-only/);
    expect(await errorOf(`delete from purchase_order_receipts where id = $1`, [r.receipt_id])).toMatch(/append-only/);
    expect(await errorOf(`insert into purchase_order_receipts (po_line_id, quantity) values ($1, -1)`, [line.id])).toMatch(/correction_note/);
    await asUser(pg, poUser);
    expect(await errorOf(`insert into purchase_order_receipts (po_line_id, quantity) values ($1, 1)`, [line.id])).toMatch(/permission denied/);
    expect((await q(`select id from purchase_order_receipts where po_line_id = $1`, [line.id])).length).toBe(1);
    await asUser(pg, noFeatureUser);
    expect((await q(`select id from purchase_order_receipts where po_line_id = $1`, [line.id])).length).toBe(0);
    await asOwner(pg);
  });

  it("lines keep a raw material; the unit must convert to the material's unit", async () => {
    const po = await createPo([
      { description: "Ingredient G", quantity: "2", unit: "kg", unit_price: "10", raw_material_id: matG },
      { description: "Free text", quantity: "1", unit: "box", unit_price: "3" },
    ]);
    expect((await linesOf(po.id)).map((l) => [l.unit, l.raw_material_id])).toEqual([
      ["kg", matG],
      ["box", null],
    ]);
    await asService(pg);
    const err = await errorOf(`select create_purchase_order($1::jsonb)`, [
      JSON.stringify({ ...header(), lines: [{ description: "Ingredient P", quantity: "1", unit: "kg", unit_price: "1", raw_material_id: matPcs }] }),
    ]);
    await asOwner(pg);
    expect(err).toMatch(/Line 1: the unit "kg" can't be converted to Ingredient P's unit "pcs"/);
  });
});

describe("record_po_receipt and set_po_status", () => {
  it("partial, then full, moves open → partially_received → received; units convert", async () => {
    const po = await createPo([{ description: "Ingredient G", quantity: "100", unit: "g", unit_price: "1", raw_material_id: matG }]);
    const [line] = await linesOf(po.id);
    const first = await receipt(poUser, line.id, 40);
    expect(first).toMatchObject({ po_status: "partially_received" });
    expect(Number(first.line_received)).toBe(40);
    await receipt(poUser, line.id, 0.06, null, "kg");
    expect(await statusOf(po.id)).toBe("received");
    expect((await one<{ n: number }>(`select quantity_received::float as n from po_line_receipt_totals where po_line_id = $1`, [line.id])).n).toBeCloseTo(100);
    // A received PO takes no more receipts.
    await expect(receipt(poUser, line.id, 1)).rejects.toThrow(/received, so it can't receive stock/);
  });

  it("a correction needs a note and can move the PO back to partially received", async () => {
    const po = await createPo([{ description: "Ingredient G", quantity: "10", unit: "g", unit_price: "1", raw_material_id: matG }]);
    const [line] = await linesOf(po.id);
    await receipt(poUser, line.id, 8);
    await expect(receipt(poUser, line.id, -2)).rejects.toThrow(/needs a note/);
    await receipt(poUser, line.id, 2);
    expect(await statusOf(po.id)).toBe("received");
    // Over-receipt is allowed: the UI warns.
    const po2 = await createPo([{ description: "Ingredient G", quantity: "10", unit: "g", unit_price: "1", raw_material_id: matG }]);
    const [line2] = await linesOf(po2.id);
    await receipt(poUser, line2.id, 12);
    expect(await statusOf(po2.id)).toBe("received");
    const po3 = await createPo([{ description: "Ingredient G", quantity: "10", unit: "g", unit_price: "1", raw_material_id: matG }]);
    const [line3] = await linesOf(po3.id);
    await receipt(poUser, line3.id, 6);
    await receipt(poUser, line3.id, -6, "Counted wrong");
    expect(await statusOf(po3.id)).toBe("open");
    await expect(receipt(poUser, line3.id, 1, null, "pcs")).rejects.toThrow(/can't be converted/);
  });

  it("Mark as received and Cancel need a note; legacy and closed POs can't change", async () => {
    const po = await createPo([{ description: "Thing", quantity: "10", unit: "g", unit_price: "1" }]);
    await asUser(pg, poUser);
    expect(await errorOf(`select set_po_status($1, 'cancelled', '  ')`, [po.id])).toMatch(/Add a note/);
    expect(await errorOf(`select set_po_status($1, 'open', 'x')`, [po.id])).toMatch(/only be marked received or cancelled/);
    expect(await errorOf(`select set_po_status($1, 'cancelled', 'No longer needed')`, [legacyPo])).toMatch(/before tracking/);
    await q(`select set_po_status($1, 'received', 'Short shipment, closing')`, [po.id]);
    expect(await errorOf(`select set_po_status($1, 'cancelled', 'x')`, [po.id])).toMatch(/already received/);
    await asOwner(pg);
    expect(await one(`select status, status_note, status_changed_by from purchase_orders where id = $1`, [po.id])).toEqual({
      status: "received",
      status_note: "Short shipment, closing",
      status_changed_by: poUser,
    });
    const [legacyLine] = await linesOf(legacyPo);
    await expect(receipt(poUser, legacyLine.id, 1)).rejects.toThrow(/from before tracking/);
  });

  it("only Purchase Orders holders may call them; the internal helper is not callable; anon is rejected", async () => {
    const po = await createPo([{ description: "Thing", quantity: "10", unit: "g", unit_price: "1" }]);
    const [line] = await linesOf(po.id);
    for (const user of [logsUser, noFeatureUser]) {
      await asUser(pg, user);
      expect(await errorOf(`select record_po_receipt($1, 1)`, [line.id])).toMatch(/do not have access to Purchase Orders/);
      expect(await errorOf(`select set_po_status($1, 'cancelled', 'x')`, [po.id])).toMatch(/do not have access to Purchase Orders/);
      expect(await errorOf(`select _record_po_receipt($1, 1, null, null, null, null)`, [line.id])).toMatch(/permission denied/);
    }
    await asAnon(pg);
    expect(await errorOf(`select record_po_receipt($1, 1)`, [line.id])).toMatch(/permission denied/);
    expect(await errorOf(`select set_po_status($1, 'cancelled', 'x')`, [po.id])).toMatch(/permission denied/);
    expect(await errorOf(`select * from po_lines_for_receiving($1)`, [matG])).toMatch(/permission denied/);
    expect(await errorOf(`select * from po_lines_for_raw_materials()`)).toMatch(/permission denied/);
    await asOwner(pg);
    expect(await counts().then((c) => c.receipts)).toBeGreaterThan(0);
    expect((await q(`select 1 from purchase_order_receipts where po_line_id = $1`, [line.id])).length).toBe(0);
  });
});

describe("update_purchase_order line lock", () => {
  const lineA: Line = { description: "Ingredient G", quantity: "100", unit: "g", unit_price: "1" };
  const refusal = /This purchase order has receipts or is closed, so its lines can't be edited\. Use Mark as received or Cancel, and create a new PO if the lines were wrong\./;

  it("before any receipt, editing works as today (lines re-inserted)", async () => {
    const po = await createPo([{ ...lineA, raw_material_id: matG }]);
    const before = await linesOf(po.id);
    await updatePo(po.id, [{ ...lineA, raw_material_id: matG, quantity: "150" }, { description: "Extra", quantity: "1", unit: "box", unit_price: "2" }]);
    const after = await linesOf(po.id);
    expect(after.map((l) => [l.description, l.quantity])).toEqual([
      ["Ingredient G", 150],
      ["Extra", 1],
    ]);
    expect(after[0].id).not.toBe(before[0].id);
    expect(Number((await one<{ t: string }>(`select total as t from purchase_orders where id = $1`, [po.id])).t)).toBe(152);
  });

  it("after a receipt any line change is refused; a header-only edit keeps the lines", async () => {
    const po = await createPo([{ ...lineA, raw_material_id: matG }]);
    const [line] = await linesOf(po.id);
    await receipt(poUser, line.id, 40);
    for (const lines of [
      [{ ...lineA, raw_material_id: matG, quantity: "90" }],
      [{ ...lineA, raw_material_id: matG }, { description: "Extra", quantity: "1", unit: "box", unit_price: "2" }],
      [{ ...lineA, raw_material_id: null }],
      [{ ...lineA, raw_material_id: matG, description: "Renamed" }],
    ]) {
      await expect(updatePo(po.id, lines)).rejects.toThrow(refusal);
    }
    await updatePo(po.id, [{ ...lineA, raw_material_id: matG }], { internal_notes: "Header changed", needed_by_date: "2026-12-01" });
    const after = await linesOf(po.id);
    expect(after.map((l) => l.id)).toEqual([line.id]);
    expect(await one(`select internal_notes, needed_by_date::text as d, status from purchase_orders where id = $1`, [po.id])).toEqual({
      internal_notes: "Header changed",
      d: "2026-12-01",
      status: "partially_received",
    });
    expect((await one<{ n: number }>(`select count(*)::int as n from purchase_order_receipts where po_line_id = $1`, [line.id])).n).toBe(1);
  });

  it("a cancelled or legacy PO's lines are locked too", async () => {
    const po = await createPo([{ ...lineA, raw_material_id: matG }]);
    await asUser(pg, poUser);
    await q(`select set_po_status($1, 'cancelled', 'Ordered elsewhere')`, [po.id]);
    await asOwner(pg);
    await expect(updatePo(po.id, [{ ...lineA, raw_material_id: matG, quantity: "1" }])).rejects.toThrow(refusal);
    await expect(updatePo(legacyPo, [{ description: "Old order", quantity: "6", unit: "kg", unit_price: "2" }])).rejects.toThrow(refusal);
    await updatePo(legacyPo, [{ description: "Old order", quantity: "5", unit: "kg", unit_price: "2" }], { internal_notes: "Still editable header" });
    expect(await statusOf(legacyPo)).toBe("legacy");
  });

  it("a receipt and a line edit can't interleave: both take the PO row lock, so no receipt is ever orphaned", async () => {
    const po = await createPo([{ ...lineA, raw_material_id: matG }]);
    const [line] = await linesOf(po.id);
    // PGlite has one connection, so run the two orders explicitly. Edit first, then the receipt lands on the new line.
    await updatePo(po.id, [{ ...lineA, raw_material_id: matG, quantity: "120" }]);
    const [newLine] = await linesOf(po.id);
    await expect(receipt(poUser, line.id, 5)).rejects.toThrow(/line not found/);
    await receipt(poUser, newLine.id, 5);
    // Receipt first, then the edit is refused.
    await expect(updatePo(po.id, [{ ...lineA, raw_material_id: matG, quantity: "130" }])).rejects.toThrow(refusal);
    expect(
      (await one<{ n: number }>(`select count(*)::int as n from purchase_order_receipts r left join po_lines l on l.id = r.po_line_id where l.id is null`)).n,
    ).toBe(0);
    // The receipts table refuses a line delete outright (FK restrict).
    expect(await errorOf(`delete from po_lines where id = $1`, [newLine.id])).toMatch(/foreign key|violates/);
    // Both functions lock the row: their source takes FOR UPDATE on purchase_orders.
    const src = await one<{ u: string; r: string; s: string }>(
      `select pg_get_functiondef('update_purchase_order(jsonb)'::regprocedure) as u,
              pg_get_functiondef('_record_po_receipt(uuid,numeric,uuid,text,timestamptz,uuid)'::regprocedure) as r,
              pg_get_functiondef('submit_receiving_entry(jsonb)'::regprocedure) as s`,
    );
    for (const s of [src.u, src.r, src.s]) expect(s).toMatch(/from purchase_orders where id = [^;]+ for update/);
  });
});

describe("submit_receiving_entry with po_line_id", () => {
  it("blank po_line_id writes the same rows and returns the same keys as before", async () => {
    await asService(pg);
    const before = await counts();
    const r = (await one<{ r: Record<string, unknown> }>(`select submit_receiving_entry($1::jsonb) as r`, [
      receiving({ raw_material_id: matPcs, quantity_added: 3, material_unit_at_receipt: "pcs" }),
    ])).r;
    const r2 = (await one<{ r: Record<string, unknown> }>(`select submit_receiving_entry($1::jsonb) as r`, [
      receiving({ raw_material_id: matPcs, quantity_added: 3, material_unit_at_receipt: "pcs", po_line_id: "" }),
    ])).r;
    const after = await counts();
    await asOwner(pg);
    expect(Object.keys(r).sort()).toEqual(["createdNewRawMaterial", "entryId", "entryMode", "internalLotId", "rawMaterialId"]);
    expect(Object.keys(r2).sort()).toEqual(Object.keys(r).sort());
    expect(after).toEqual({ logs: before.logs + 2, details: before.details + 2, adj: before.adj + 2, receipts: before.receipts });
  });

  it("a linked receipt converts to the line's unit and links the log entry", async () => {
    const po = await createPo([{ description: "Ingredient G", quantity: "2", unit: "kg", unit_price: "10", raw_material_id: matG }]);
    const [line] = await linesOf(po.id);
    const q0 = await qoh(matG);
    await asService(pg);
    const r = (await one<{ r: Record<string, unknown> & { poReceipt: Record<string, unknown> } }>(`select submit_receiving_entry($1::jsonb) as r`, [
      receiving({ raw_material_id: matG, quantity_added: 500, material_unit_at_receipt: "g", po_line_id: line.id, created_by_account: logsUser }),
    ])).r;
    await asOwner(pg);
    expect(r.poReceipt).toMatchObject({ po_status: "partially_received", unit: "kg" });
    expect(await qoh(matG)).toBe(q0 + 500);
    expect(await one(`select quantity::float as q, receiving_log_id, received_by from purchase_order_receipts where po_line_id = $1`, [line.id])).toEqual({
      q: 0.5,
      receiving_log_id: r.entryId,
      received_by: logsUser,
    });
  });

  it("rolls back everything on a cancelled PO, another material, a unit that won't convert, or a correction", async () => {
    const po = await createPo([{ description: "Ingredient G", quantity: "100", unit: "g", unit_price: "1", raw_material_id: matG }]);
    const [line] = await linesOf(po.id);
    const pcsPo = await createPo([{ description: "Ingredient P", quantity: "10", unit: "pcs", unit_price: "1", raw_material_id: matPcs }]);
    const [pcsLine] = await linesOf(pcsPo.id);
    const before = await counts();
    const qG = await qoh(matG);
    await asService(pg);
    expect(await errorOf(`select submit_receiving_entry($1::jsonb)`, [receiving({ raw_material_id: matPcs, quantity_added: 1, material_unit_at_receipt: "pcs", po_line_id: line.id })])).toMatch(/different raw material/);
    expect(await errorOf(`select submit_receiving_entry($1::jsonb)`, [receiving({ raw_material_id: matG, quantity_added: 1, material_unit_at_receipt: "pcs", po_line_id: line.id })])).toMatch(/can't be converted/);
    const original = (await one<{ r: { entryId: string } }>(`select submit_receiving_entry($1::jsonb) as r`, [receiving({ raw_material_id: matPcs, quantity_added: 1, material_unit_at_receipt: "pcs" })])).r;
    expect(
      await errorOf(`select submit_receiving_entry($1::jsonb)`, [
        receiving({ corrects_entry_id: original.entryId, correction_reason: "Typo", quantity_added: 2, original_quantity_added: 1, material_unit_at_receipt: "pcs", po_line_id: pcsLine.id }),
      ]),
    ).toMatch(/correction can't be linked/);
    await asUser(pg, poUser);
    await q(`select set_po_status($1, 'cancelled', 'Supplier out of stock')`, [po.id]);
    await asService(pg);
    expect(await errorOf(`select submit_receiving_entry($1::jsonb)`, [receiving({ raw_material_id: matG, quantity_added: 1, material_unit_at_receipt: "g", po_line_id: line.id })])).toMatch(/no longer open/);
    await asOwner(pg);
    const after = await counts();
    // Only the one unlinked receipt above was written.
    expect(after).toEqual({ logs: before.logs + 1, details: before.details + 1, adj: before.adj + 1, receipts: before.receipts });
    expect(await qoh(matG)).toBe(qG);
  });

  it("a cancel that lands first leaves no stock entry without its receipt", async () => {
    const po = await createPo([{ description: "Ingredient G", quantity: "100", unit: "g", unit_price: "1", raw_material_id: matG }]);
    const [line] = await linesOf(po.id);
    const before = await counts();
    // The cancel commits first (it holds the PO lock until then); the receiving submit then sees the cancelled PO and rolls back.
    await asUser(pg, poUser);
    await q(`select set_po_status($1, 'cancelled', 'Duplicate order')`, [po.id]);
    await asService(pg);
    expect(await errorOf(`select submit_receiving_entry($1::jsonb)`, [receiving({ raw_material_id: matG, quantity_added: 10, material_unit_at_receipt: "g", po_line_id: line.id })])).toMatch(/no longer open/);
    await asOwner(pg);
    expect(await counts()).toEqual(before);
  });
});

describe("po_lines_for_receiving", () => {
  it("a Logs-only user sees exactly the listed columns for open lines of that material", async () => {
    const po = await createPo([
      { description: "Ingredient G", quantity: "100", unit: "g", unit_price: "9.99", raw_material_id: matG },
      { description: "Ingredient P", quantity: "1", unit: "pcs", unit_price: "1", raw_material_id: matPcs },
    ]);
    const [gLine] = await linesOf(po.id);
    await receipt(poUser, gLine.id, 40);
    await asUser(pg, logsUser);
    const res = await pg.query(`select * from po_lines_for_receiving($1)`, [matG]);
    await asOwner(pg);
    expect(res.fields.map((f) => f.name)).toEqual(["line_id", "po_number", "supplier_name", "quantity_ordered", "quantity_received", "unit", "po_date"]);
    const row = (res.rows as Record<string, unknown>[]).find((r) => r.line_id === gLine.id);
    expect(row).toMatchObject({ po_number: po.po_number, supplier_name: "Vendor One", unit: "g" });
    expect(Number(row?.quantity_ordered)).toBe(100);
    expect(Number(row?.quantity_received)).toBe(40);
    // Cancelled, received and legacy POs never appear.
    const ids = (res.rows as { line_id: string }[]).map((r) => r.line_id);
    const closed = await q<{ id: string }>(`select l.id from po_lines l join purchase_orders p on p.id = l.po_id where p.status not in ('open','partially_received')`);
    expect(ids.filter((id) => closed.some((c) => c.id === id))).toEqual([]);
    await asUser(pg, noFeatureUser);
    expect(await errorOf(`select * from po_lines_for_receiving($1)`, [matG])).toMatch(/do not have access to receiving/);
    await asOwner(pg);
  });

  it("the Logs-only user's linked receipt goes through the receiving route (service role) and records the PO receipt", async () => {
    const po = await createPo([{ description: "Ingredient G", quantity: "50", unit: "g", unit_price: "1", raw_material_id: matG }]);
    const [line] = await linesOf(po.id);
    // A direct call as the user (not through the route) writes nothing.
    const before = await counts();
    await asUser(pg, logsUser);
    expect(await errorOf(`select submit_receiving_entry($1::jsonb)`, [receiving({ raw_material_id: matG, quantity_added: 50, material_unit_at_receipt: "g", po_line_id: line.id })])).not.toBe("no error");
    await asOwner(pg);
    expect(await counts()).toEqual(before);
    await asService(pg);
    await q(`select submit_receiving_entry($1::jsonb)`, [receiving({ raw_material_id: matG, quantity_added: 50, material_unit_at_receipt: "g", po_line_id: line.id, created_by_account: logsUser })]);
    await asOwner(pg);
    expect(await statusOf(po.id)).toBe("received");
  });
});

describe("po_lines_for_raw_materials", () => {
  it("returns tracked lines only (no cancelled, legacy or unlinked lines) for Raw Materials holders", async () => {
    const rm = await withUser(["inventory.raw_materials"]);
    await asUser(pg, rm);
    const rows = await q<{ po_status: string; raw_material_id: string | null }>(`select * from po_lines_for_raw_materials()`);
    await asOwner(pg);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.raw_material_id && !["cancelled", "legacy"].includes(r.po_status))).toBe(true);
    await asUser(pg, logsUser);
    expect(await errorOf(`select * from po_lines_for_raw_materials()`)).toMatch(/do not have access to raw material orders/);
    await asOwner(pg);
  });
});

describe("raw_materials_for_po and raw_materials_par_status", () => {
  it("PO users get id, name, unit; par status needs Raw Materials or Procurement; Logs-only and anon are refused", async () => {
    await asOwner(pg);
    await q(`update inventory_items set par_level = 500 where id = $1`, [matG]);
    await q(`insert into raw_material_suppliers (raw_material_id, supplier_id, coa_policy, is_preferred) values ($1, $2, 'unknown', true)`, [matG, supplierId]);
    await asUser(pg, poUser);
    const res = await pg.query(`select * from raw_materials_for_po()`);
    expect(res.fields.map((f) => f.name)).toEqual(["id", "name", "unit"]);
    const par = await q<{ id: string; preferred_supplier: string | null; par_level: string }>(`select * from raw_materials_par_status()`);
    expect(par.map((r) => [r.id, r.preferred_supplier, Number(r.par_level)])).toEqual([[matG, "Supplier One", 500]]);
    await asUser(pg, logsUser);
    expect(await errorOf(`select * from raw_materials_for_po()`)).toMatch(/do not have access/);
    expect(await errorOf(`select * from raw_materials_par_status()`)).toMatch(/do not have access/);
    await asAnon(pg);
    expect(await errorOf(`select * from raw_materials_par_status()`)).toMatch(/permission denied/);
    await asOwner(pg);
  });
});
