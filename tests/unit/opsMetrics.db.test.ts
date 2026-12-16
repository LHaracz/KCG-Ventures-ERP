// ops_metrics.sql against the real migrations in PGlite: ops_events is
// insert-only with allow-listed meta (no personal data), triggers record the
// browser's own writes with the signed-in employee and never block the
// original statement (even when the event insert fails), server-side writes
// are left to the routes, record_ops_event accepts only order_opened and
// de-duplicates it, the read functions are admin-only with a range cap, the
// backfill is idempotent, and ops_annotations is admin-only with a length
// limit. Invented data only.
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
const grants = `grant select, insert, update, delete on all tables in schema public to authenticated; grant all on all tables in schema public to service_role;`;
// The test-wide grants re-open these tables; the migration's own grants are put back.
const regrant = `
  revoke all on public.ops_events from authenticated, anon; grant select on public.ops_events to authenticated;
  revoke all on public.ops_annotations from authenticated, anon; grant select, insert, delete on public.ops_annotations to authenticated;`;

type Person = { userId: string; accountId: string };
let admin: Person;
let shipper: Person; // fulfillment.orders
let producer: Person; // no fulfillment feature
let receivingTypeId: string;
const events = (type: string, subject?: string) =>
  q<{ actor_id: string | null; meta: Record<string, unknown> | null; source: string; occurred_at: string }>(
    `select actor_id, meta, source, occurred_at from ops_events where event_type = $1 and ($2::text is null or subject_id = $2) order by recorded_at`,
    [type, subject ?? null],
  );
const person = async (features: string[], isAdmin = false): Promise<Person> => {
  await asOwner(pg);
  const acc = await addEmployee(pg, { roles: isAdmin ? ["Admin"] : [] });
  if (features.length) {
    const role = (await one<{ id: string }>(`insert into roles (name) values ($1) returning id`, [`Role ${Math.random().toString(36).slice(2, 8)}`])).id;
    for (const f of features) await q(`insert into role_features (role_id, feature_key) values ($1, $2)`, [role, f]);
    await q(`insert into employee_roles (employee_id, role_id) values ($1, $2)`, [acc.accountId, role]);
  }
  return { userId: acc.userId, accountId: acc.accountId };
};
const as = async <T>(p: Person | "anon" | "service", fn: () => Promise<T>) => {
  if (p === "anon") await asAnon(pg);
  else if (p === "service") await asService(pg);
  else await asUser(pg, p.userId);
  try {
    return await fn();
  } finally {
    await asOwner(pg);
  }
};
let entryNo = 100;
const receivingEntry = (createdBy: string | null) =>
  one<{ id: string }>(
    `insert into log_entries (log_type_id, entry_number, performed_by_name, created_by_account) values ($1, $2, 'Test Person', $3) returning id`,
    [receivingTypeId, ++entryNo, createdBy],
  );

beforeAll(async () => {
  ({ pg } = await createAccessDb());
  await pg.exec(migration("order_maps_address_check.sql"));
  await pg.exec(grants);
  admin = await person([], true);
  shipper = await person(["fulfillment.orders"]);
  producer = await person(["production.cycles"]);
  receivingTypeId = (await one<{ id: string }>(`select id from log_types where special_type = 'receiving'`)).id;
  // As in production: planned quantities are whole-number columns (their sum is bigint).
  await pg.exec(`create table if not exists production_targets (id uuid primary key default gen_random_uuid(), production_cycle uuid, product uuid, quantity_to_produce integer, target_units integer)`);
  // History that exists before the migration (backfill sources).
  await q(`insert into order_status (shopify_order_id, status, address_verified_at, address_verified_by) values ('TEST-HIST-1', 'picked', '2026-11-02T14:00:00Z', $1)`, [shipper.userId]);
  await q(`insert into order_status (shopify_order_id, status, is_flagged, flagged_reason, flagged_at, flagged_by, flagged_by_account_id) values ('TEST-HIST-2', 'preparing_shipment', true, 'Check stock', '2026-11-03T15:00:00Z', 'Test Person', $1)`, [shipper.accountId]);
  await q(`insert into order_status (shopify_order_id, status, address_verified_at) values ('TEST-HIST-3', 'picked', '2026-11-02T16:00:00Z')`); // no person: not backfilled
  await q(`insert into production_cycles (user_id, status, business_type, created_at) values ($1, 'planned', 'MiniLeaf', '2026-11-04T13:00:00Z')`, [producer.userId]);
  await q(`insert into inventory_adjustments (adjustment_type, quantity_delta, user_id, created_at) values ('cycle_count', 0, $1, '2026-11-05T13:00:00Z'), ('usage', -1, $1, '2026-11-05T13:05:00Z')`, [producer.userId]);
  await receivingEntry(producer.userId);
  await pg.exec(migration("ops_metrics.sql"));
  await pg.exec(grants);
  await pg.exec(regrant);
}, 90000);

describe("ops_events", () => {
  it("is insert-only: no update or delete for anyone; signed-in users cannot insert directly", async () => {
    const id = (await one<{ id: string }>(`select id from ops_events limit 1`)).id;
    expect(await errorOf(`update ops_events set subject_id = 'x' where id = $1`, [id])).toMatch(/append-only/);
    expect(await errorOf(`delete from ops_events where id = $1`, [id])).toMatch(/append-only/);
    expect(await as(admin, () => errorOf(`insert into ops_events (event_type, subject_type, subject_id, dedupe_key) values ('order_shipped', 'order', 'X', 'k1')`))).toMatch(/permission denied/);
    expect(await as("service", () => errorOf(`insert into ops_events (event_type, subject_type, subject_id, dedupe_key) values ('order_shipped', 'order', 'TEST-SVC', 'order_shipped:TEST-SVC')`))).toBe("no error");
    // A retried server write is a no-op.
    expect(await as("service", () => errorOf(`insert into ops_events (event_type, subject_type, subject_id, dedupe_key) values ('order_shipped', 'order', 'TEST-SVC', 'order_shipped:TEST-SVC') on conflict (dedupe_key) do nothing`))).toBe("no error");
    expect((await events("order_shipped", "TEST-SVC")).length).toBe(1);
  });

  it("meta holds only allow-listed, short, non-personal values", async () => {
    const ins = (meta: unknown) =>
      as("service", () => errorOf(`insert into ops_events (event_type, subject_type, subject_id, dedupe_key, meta) values ('label_generated', 'order', 'TEST-M', $1, $2::jsonb)`, [`k-${Math.random()}`, JSON.stringify(meta)]));
    expect(await ins({ carrier: "USPS", label_cost: 4.5, replacement: false })).toBe("no error");
    expect(await ins({ customer_name: "Pat Example" })).toMatch(/ops_events_meta_check/);
    expect(await ins({ carrier: "pat@example.test" })).toMatch(/ops_events_meta_check/);
    expect(await ins({ carrier: { nested: true } })).toMatch(/ops_events_meta_check/);
    expect(await ins({ carrier: "x".repeat(81) })).toMatch(/ops_events_meta_check/);
  });
});

describe("triggers", () => {
  it("manual flag, unflag and address verified from the browser are credited to the signed-in employee", async () => {
    await as(shipper, () => q(`insert into order_status (shopify_order_id, status) values ('TEST-T1', 'preparing_shipment')`));
    await as(shipper, () => q(`update order_status set is_flagged = true, flagged_reason = 'Customer called', flagged_at = '2026-12-01T15:00:00Z' where shopify_order_id = 'TEST-T1'`));
    const flagged = await events("order_flagged", "TEST-T1");
    expect(flagged).toHaveLength(1);
    expect(flagged[0]).toMatchObject({ actor_id: shipper.accountId, meta: { reason_code: "manual" }, source: "live" });
    expect(JSON.stringify(flagged[0].meta)).not.toContain("Customer called"); // free-text reasons are never copied
    await as(shipper, () => q(`update order_status set is_flagged = false, flagged_reason = null, flagged_at = null where shopify_order_id = 'TEST-T1'`));
    expect((await events("order_unflagged", "TEST-T1"))[0]).toMatchObject({ actor_id: shipper.accountId });
    await as(shipper, () => q(`update order_status set address_verified_at = '2026-12-01T15:05:00Z', address_verified_by = $1 where shopify_order_id = 'TEST-T1'`, [shipper.userId]));
    expect((await events("address_verified", "TEST-T1"))[0]).toMatchObject({ actor_id: shipper.accountId });
    // A status change alone records nothing.
    await as(shipper, () => q(`update order_status set status = 'picked' where shopify_order_id = 'TEST-T1'`));
    expect((await q(`select 1 from ops_events where subject_id = 'TEST-T1'`)).length).toBe(3);
  });

  it("server-side (service role) changes are left to the routes: no trigger event, no system duplicate", async () => {
    await as("service", () => q(`insert into order_status (shopify_order_id, status, is_flagged, flagged_reason, flagged_at, flag_source) values ('TEST-T2', 'preparing_shipment', true, 'Item(s) out of stock', now(), 'auto_out_of_stock')`));
    await as("service", () => q(`update production_cycles set status = 'completed' where business_type = 'MiniLeaf'`));
    expect(await events("order_flagged", "TEST-T2")).toHaveLength(0);
    expect(await events("production_produced")).toHaveLength(0);
  });

  it("productions: created, status changed and MiniLeaf completed by the signed-in employee", async () => {
    const id = (await as(producer, () => one<{ id: string }>(`insert into production_cycles (user_id, status, business_type, end_date) values ($1, 'draft', 'MiniLeaf', '2026-12-10') returning id`, [producer.userId]))).id;
    expect((await events("production_created", id))[0]).toMatchObject({ actor_id: producer.accountId, meta: { business: "MiniLeaf", planned_date: "2026-12-10" } });
    await as(producer, () => q(`update production_cycles set status = 'planned' where id = $1`, [id]));
    expect((await events("production_status_changed", id))[0].meta).toMatchObject({ from_status: "draft", to_status: "planned" });
    await as(producer, () => q(`update production_cycles set status = 'completed', completed_at = '2026-12-09T18:00:00Z' where id = $1`, [id]));
    const produced = await events("production_produced", id);
    expect(produced).toHaveLength(1);
    expect(produced[0].actor_id).toBe(producer.accountId);
    expect(new Date(produced[0].occurred_at).toISOString()).toBe("2026-12-09T18:00:00.000Z");
  });

  it("cycle counts and receiving entries carry the person who did them", async () => {
    const adj = (await as(producer, () => one<{ id: string }>(`insert into inventory_adjustments (adjustment_type, quantity_delta, user_id) values ('cycle_count', 0, $1) returning id`, [producer.userId]))).id;
    expect((await events("inventory_counted", adj))[0]).toMatchObject({ actor_id: producer.accountId });
    const usage = (await as(producer, () => one<{ id: string }>(`insert into inventory_adjustments (adjustment_type, quantity_delta, user_id) values ('usage', -2, $1) returning id`, [producer.userId]))).id;
    expect(await events("inventory_counted", usage)).toHaveLength(0);
    const entry = await as("service", () => receivingEntry(shipper.userId));
    expect((await events("receiving_logged", entry.id))[0]).toMatchObject({ actor_id: shipper.accountId });
  });

  it("never blocks the original statement, even when the event insert fails", async () => {
    await pg.exec(`alter table ops_events add constraint ops_test_block check (event_type = 'none') not valid`);
    try {
      expect(await as(shipper, () => errorOf(`insert into order_status (shopify_order_id, status, is_flagged, flagged_reason, flagged_at) values ('TEST-T3', 'preparing_shipment', true, 'Box damaged', now())`))).toBe("no error");
      expect((await one<{ f: boolean }>(`select is_flagged as f from order_status where shopify_order_id = 'TEST-T3'`)).f).toBe(true);
      expect(await as(producer, () => errorOf(`insert into inventory_adjustments (adjustment_type, quantity_delta, user_id) values ('cycle_count', 0, $1)`, [producer.userId]))).toBe("no error");
      expect(await as(producer, () => errorOf(`insert into production_cycles (user_id, status, business_type) values ($1, 'draft', 'MiniLeaf')`, [producer.userId]))).toBe("no error");
      expect(await events("order_flagged", "TEST-T3")).toHaveLength(0);
    } finally {
      await pg.exec(`alter table ops_events drop constraint ops_test_block`);
    }
  });
});

describe("record_ops_event", () => {
  const call = (type: string, subject = "TEST-O1", meta: unknown = null) =>
    errorOf(`select record_ops_event($1, 'order', $2, $3::jsonb)`, [type, subject, meta === null ? null : JSON.stringify(meta)]);

  it("records order_opened once per person and order within 30 minutes", async () => {
    expect(await as(shipper, () => call("order_opened"))).toBe("no error");
    expect(await as(shipper, () => call("order_opened"))).toBe("no error");
    expect(await events("order_opened", "TEST-O1")).toHaveLength(1);
    expect(await as(admin, () => call("order_opened"))).toBe("no error"); // another person
    expect(await events("order_opened", "TEST-O1")).toHaveLength(2);
    expect((await events("order_opened", "TEST-O1"))[0].actor_id).toBe(shipper.accountId);
  });

  it("accepts nothing else: other event types, details, bad ids, anonymous callers or people without the feature", async () => {
    expect(await as(shipper, () => call("label_printed"))).toMatch(/Only order_opened/);
    expect(await as(shipper, () => call("order_shipped"))).toMatch(/Only order_opened/);
    expect(await as(shipper, () => call("order_opened", "TEST-O2", { carrier: "USPS" }))).toMatch(/No details/);
    expect(await as(shipper, () => call("order_opened", "bad id; drop"))).toMatch(/Invalid order/);
    expect(await as(producer, () => call("order_opened", "TEST-O2"))).toMatch(/Not allowed/);
    expect(await as("anon", () => call("order_opened", "TEST-O2"))).toMatch(/permission denied|Not signed in/);
    expect(await events("order_opened", "TEST-O2")).toHaveLength(0);
  });
});

describe("read functions", () => {
  const reads = [
    `select * from ops_events_in_range(now() - interval '7 days', now(), null)`,
    `select * from ops_order_context(array['TEST-T1'])`,
    `select * from ops_open_orders()`,
    `select * from ops_people()`,
    `select * from ops_production_context(now() - interval '7 days', now())`,
  ];
  it("reject non-admins and anonymous callers", async () => {
    for (const sql of reads) {
      expect(await as(shipper, () => errorOf(sql))).toMatch(/Admins only/);
      expect(await as("anon", () => errorOf(sql))).toMatch(/permission denied|Admins only/);
    }
  });
  it("work for admins, filter by person and enforce the range cap", async () => {
    for (const sql of reads) expect(await as(admin, () => errorOf(sql))).toBe("no error");
    // Planned quantities summed from integer columns come back as numbers (no result-type mismatch).
    const cyc = await one<{ id: string }>(`insert into production_cycles (user_id, status, business_type, end_date) values ($1, 'planned', 'MiniLeaf', '2026-12-20') returning id`, [producer.userId]);
    await q(`insert into production_targets (production_cycle, quantity_to_produce) values ($1, 40), ($1, 2)`, [cyc.id]);
    const ctx = await as(admin, () => q<{ planned_qty: string; planned_date: string; status: string }>(`select planned_qty::text, planned_date::text, status from ops_production_context(now() - interval '7 days', now() + interval '1 day') where production_id = $1`, [cyc.id]));
    expect(ctx[0]).toEqual({ planned_qty: "42", planned_date: "2026-12-20", status: "planned" });
    const mine = await as(admin, () =>
      q<{ actor_id: string }>(`select actor_id from ops_events_in_range('2026-06-01', '2026-12-31', array[$1]::uuid[])`, [producer.accountId]),
    );
    expect(mine.length).toBeGreaterThan(0);
    expect(mine.every((r) => r.actor_id === producer.accountId)).toBe(true);
    expect(await as(admin, () => errorOf(`select * from ops_events_in_range('2026-01-01', '2026-12-31')`))).toMatch(/limited to 250 days/);
    expect(await as(admin, () => errorOf(`select * from ops_production_context('2025-01-01', '2026-12-31')`))).toMatch(/limited to 250 days/);
    // Order context: no customer fields at all.
    const cols = (await as(admin, () => q(`select * from ops_order_context(array['TEST-T1'])`)))[0];
    expect(Object.keys(cols).sort()).toEqual(["carrier", "line_count", "order_id", "order_name", "placed_at", "service", "shipping_charged", "unit_count"]);
    // Direct reads: admins only.
    expect((await as(shipper, () => q(`select 1 from ops_events`))).length).toBe(0);
    expect((await as(admin, () => q(`select 1 from ops_events`))).length).toBeGreaterThan(0);
  });
});

describe("backfill", () => {
  it("wrote events only for history with both a time and a person, and is idempotent", async () => {
    expect((await events("address_verified", "TEST-HIST-1"))[0]).toMatchObject({ actor_id: shipper.accountId, source: "backfill" });
    expect(new Date((await events("address_verified", "TEST-HIST-1"))[0].occurred_at).toISOString()).toBe("2026-11-02T14:00:00.000Z");
    expect((await events("order_flagged", "TEST-HIST-2"))[0]).toMatchObject({ actor_id: shipper.accountId, source: "backfill", meta: { reason_code: "manual" } });
    expect(await events("address_verified", "TEST-HIST-3")).toHaveLength(0);
    const backfilled = await q<{ event_type: string; n: number }>(`select event_type, count(*)::int as n from ops_events where source = 'backfill' group by 1 order by 1`);
    const types = backfilled.map((r) => r.event_type);
    expect(types).toEqual(expect.arrayContaining(["address_verified", "order_flagged", "production_created", "inventory_counted", "receiving_logged"]));
    // Running it again only adds history written since (rows whose live event failed earlier); a third run adds nothing.
    await pg.exec(migration("ops_metrics.sql"));
    await pg.exec(regrant);
    const before = await one<{ n: number }>(`select count(*)::int as n from ops_events`);
    await pg.exec(migration("ops_metrics.sql"));
    await pg.exec(regrant);
    expect((await one<{ n: number }>(`select count(*)::int as n from ops_events`)).n).toBe(before.n);
  });
  it("no backfilled or live event carries personal data", async () => {
    const all = await q<{ meta: unknown }>(`select meta from ops_events where meta is not null`);
    for (const r of all) expect(JSON.stringify(r.meta)).not.toMatch(/@|Test Person|Check stock|Customer called/);
  });
});

describe("ops_annotations", () => {
  it("admins add, read and remove notes up to 200 characters; nobody else can", async () => {
    const id = (await as(admin, () => one<{ id: string }>(`insert into ops_annotations (note_date, text) values ('2026-12-01', 'New packing table') returning id`))).id;
    expect((await as(admin, () => one<{ created_by: string }>(`select created_by from ops_annotations where id = $1`, [id]))).created_by).toBe(admin.accountId);
    expect(await as(admin, () => errorOf(`insert into ops_annotations (note_date, text) values ('2026-12-01', $1)`, ["x".repeat(201)]))).toMatch(/check constraint/);
    expect(await as(admin, () => errorOf(`insert into ops_annotations (note_date, text) values ('2026-12-01', '  ')`))).toMatch(/check constraint/);
    expect(await as(shipper, () => errorOf(`insert into ops_annotations (note_date, text) values ('2026-12-01', 'Hi')`))).toMatch(/row-level security/);
    expect((await as(shipper, () => q(`select 1 from ops_annotations`))).length).toBe(0);
    expect(await as("anon", () => errorOf(`select 1 from ops_annotations`))).toMatch(/permission denied/);
    await as(shipper, () => q(`delete from ops_annotations where id = $1`, [id]));
    expect((await q(`select 1 from ops_annotations where id = $1`, [id])).length).toBe(1);
    expect(await as(admin, () => errorOf(`update ops_annotations set text = 'x' where id = $1`, [id]))).toMatch(/permission denied/);
    await as(admin, () => q(`delete from ops_annotations where id = $1`, [id]));
    expect((await q(`select 1 from ops_annotations where id = $1`, [id])).length).toBe(0);
  });
});
