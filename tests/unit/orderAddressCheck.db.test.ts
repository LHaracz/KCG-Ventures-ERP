// order_maps_address_check.sql against the real migrations in PGlite:
// mark_order_address_verified records who checked which address and when,
// for users with the Fulfillments feature (or Admin), and rejects everyone
// else, anonymous callers, and malformed fingerprints. Invented data only.
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { addEmployee, asAnon, asOwner, asUser, createAccessDb, migration } from "./helpers/accessDb";
import { addressHash } from "@/lib/addressCheck";

let pg: PGlite;
const q = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await pg.query<T>(sql, params)).rows;
const one = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await q<T>(sql, params))[0];
const rejects = async (sql: string, params: unknown[], re: RegExp) => {
  let err: unknown = null;
  try {
    await pg.query(sql, params);
  } catch (e) {
    err = e;
  }
  expect(String((err as Error | null)?.message ?? "no error")).toMatch(re);
};
const withUser = async (features: string[], firstName = "Tester") => {
  await asOwner(pg);
  const acc = await addEmployee(pg, { roles: [] });
  await q(`update employee_accounts set first_name = $1 where id = $2`, [firstName, acc.accountId]);
  if (features.length) {
    const role = (await one<{ id: string }>(`insert into roles (name) values ($1) returning id`, [`Role ${Math.random().toString(36).slice(2, 8)}`])).id;
    for (const f of features) await q(`insert into role_features (role_id, feature_key) values ($1, $2)`, [role, f]);
    await q(`insert into employee_roles (employee_id, role_id) values ($1, $2)`, [acc.accountId, role]);
  }
  return acc.userId;
};
const HASH = addressHash({ address1: "100 Example Street", city: "Testville", province: "DE", zip: "19700", country: "US" });
const call = (orderId: string, hash: string) =>
  one<{ r: { verified_at: string; verified_by_first_name: string | null; hash: string } }>(
    `select mark_order_address_verified($1, $2) as r`,
    [orderId, hash],
  );
const row = async (orderId: string) => {
  await asOwner(pg);
  return one<{ status: string; address_verified_at: string | null; address_verified_by: string | null; address_verified_hash: string | null }>(
    `select status, address_verified_at, address_verified_by, address_verified_hash from order_status where shopify_order_id = $1`,
    [orderId],
  );
};

beforeAll(async () => {
  ({ pg } = await createAccessDb());
  await pg.exec(migration("fulfillments_status_pipeline.sql"));
  await pg.exec(migration("order_maps_address_check.sql"));
  await pg.exec(migration("order_maps_address_check.sql")); // safe to run twice
  await q(`insert into order_status (shopify_order_id, status) values ('TEST-200', 'label_printed')`);
});

describe("mark_order_address_verified", () => {
  it("records the check (time, user, fingerprint) for a Fulfillments user and returns the first name", async () => {
    const user = await withUser(["fulfillment.orders"], "Packer");
    await asUser(pg, user);
    const { r } = await call("TEST-100", HASH);
    expect(r.verified_by_first_name).toBe("Packer");
    expect(r.hash).toBe(HASH);
    const saved = await row("TEST-100");
    expect(saved).toMatchObject({ status: "preparing_shipment", address_verified_by: user, address_verified_hash: HASH });
    expect(saved.address_verified_at).not.toBeNull();
  });

  it("only updates the check on an existing order, leaving its status alone", async () => {
    const user = await withUser(["fulfillment.orders"]);
    await asUser(pg, user);
    await call("TEST-200", HASH);
    expect(await row("TEST-200")).toMatchObject({ status: "label_printed", address_verified_hash: HASH });
  });

  it("rejects users without the Fulfillments feature, anonymous callers and bad input", async () => {
    const other = await withUser(["compliance.logs"]);
    await asUser(pg, other);
    await rejects(`select mark_order_address_verified('TEST-300', $1)`, [HASH], /do not have access to Fulfillments/);
    const fulfil = await withUser(["fulfillment.orders"]);
    await asUser(pg, fulfil);
    await rejects(`select mark_order_address_verified('TEST-300', 'not-a-hash')`, [], /Invalid address fingerprint/);
    await rejects(`select mark_order_address_verified('  ', $1)`, [HASH], /Missing order id/);
    await asAnon(pg);
    await rejects(`select mark_order_address_verified('TEST-300', $1)`, [HASH], /permission denied/);
    expect(await row("TEST-300")).toBeUndefined();
  });
});
