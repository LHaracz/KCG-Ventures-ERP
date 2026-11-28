// receiving_filtered_dropdowns.sql against the real migrations in PGlite:
// receiving_suppliers_for_material and receiving_materials_for_supplier
// return only their listed columns, ignore archived listings and archived
// suppliers, flag the preferred listing, and reject users without the
// features and anonymous callers. Invented data only.
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { addEmployee, asAnon, asOwner, asUser, createAccessDb, migration } from "./helpers/accessDb";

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
const withUser = async (features: string[]) => {
  const acc = await addEmployee(pg, { roles: [] });
  if (features.length) {
    const role = (await one<{ id: string }>(`insert into roles (name) values ($1) returning id`, [`Role ${Math.random().toString(36).slice(2, 8)}`])).id;
    for (const f of features) await q(`insert into role_features (role_id, feature_key) values ($1, $2)`, [role, f]);
    await q(`insert into employee_roles (employee_id, role_id) values ($1, $2)`, [acc.accountId, role]);
  }
  return acc.userId;
};

let matA: string;
let matB: string;
let supA: string;
let supB: string;
let supOld: string;
beforeAll(async () => {
  ({ pg } = await createAccessDb());
  for (const f of ["formulation.sql", "procurement_suppliers.sql", "receiving_coa_modes.sql", "receiving_filtered_dropdowns.sql"]) await pg.exec(migration(f));
  matA = (await one<{ id: string }>(`insert into inventory_items (name, unit) values ('Ingredient A', 'g') returning id`)).id;
  matB = (await one<{ id: string }>(`insert into inventory_items (name, unit) values ('Jar A', 'pcs') returning id`)).id;
  supA = (await one<{ id: string }>(`insert into suppliers (name, contact_email, payment_notes) values ('Supplier A', 'a@example.test', 'Card') returning id`)).id;
  supB = (await one<{ id: string }>(`insert into suppliers (name) values ('Supplier B') returning id`)).id;
  supOld = (await one<{ id: string }>(`insert into suppliers (name) values ('Supplier Old') returning id`)).id;
  const amazon = (await one<{ id: string }>(`select id from suppliers where name = 'Amazon'`)).id;
  // Ingredient A: Supplier A (first, so preferred), Supplier B, Amazon (pinned); Supplier Old's listing is archived.
  await q(`insert into raw_material_suppliers (raw_material_id, supplier_id, coa_policy) values ($1, $2, 'included')`, [matA, supA]);
  await q(`insert into raw_material_suppliers (raw_material_id, supplier_id) values ($1, $2)`, [matA, supB]);
  await q(`insert into raw_material_suppliers (raw_material_id, supplier_id) values ($1, $2)`, [matA, amazon]);
  await q(`insert into raw_material_suppliers (raw_material_id, supplier_id, archived_at) values ($1, $2, now())`, [matA, supOld]);
  // Jar A: Supplier B (preferred); Supplier A's listing is archived.
  await q(`insert into raw_material_suppliers (raw_material_id, supplier_id) values ($1, $2)`, [matB, supB]);
  await q(`insert into raw_material_suppliers (raw_material_id, supplier_id, archived_at) values ($1, $2, now())`, [matB, supA]);
});

describe("receiving_suppliers_for_material", () => {
  it("only id, name, is_pinned and is_preferred; pinned, preferred, alphabetical; archived listings and suppliers ignored", async () => {
    const logsUser = await withUser(["compliance.logs"]);
    await asUser(pg, logsUser);
    const rows = await q(`select * from receiving_suppliers_for_material($1)`, [matA]);
    expect(Object.keys(rows[0]).sort()).toEqual(["id", "is_pinned", "is_preferred", "name"]);
    expect(rows.map((r) => [r.name, r.is_pinned, r.is_preferred])).toEqual([
      ["Amazon", true, false],
      ["Supplier A", false, true],
      ["Supplier B", false, false],
    ]);
    expect((await q(`select name from receiving_suppliers_for_material($1)`, [matB])).map((r) => r.name)).toEqual(["Supplier B"]);
    await asOwner(pg);
    await q(`update suppliers set archived_at = now() where id = $1`, [supB]);
    await asUser(pg, logsUser);
    expect((await q(`select name from receiving_suppliers_for_material($1)`, [matA])).map((r) => r.name)).toEqual(["Amazon", "Supplier A"]);
    await asOwner(pg);
    await q(`update suppliers set archived_at = null where id = $1`, [supB]);
  });
});

describe("receiving_materials_for_supplier", () => {
  it("only id, name, unit and is_preferred, alphabetical; archived listings and archived suppliers ignored", async () => {
    const rawUser = await withUser(["inventory.raw_materials"]);
    await asUser(pg, rawUser);
    const rows = await q(`select * from receiving_materials_for_supplier($1)`, [supB]);
    expect(Object.keys(rows[0]).sort()).toEqual(["id", "is_preferred", "name", "unit"]);
    expect(rows.map((r) => [r.name, r.unit, r.is_preferred])).toEqual([
      ["Ingredient A", "g", false],
      ["Jar A", "pcs", true],
    ]);
    expect((await q(`select name from receiving_materials_for_supplier($1)`, [supA])).map((r) => r.name)).toEqual(["Ingredient A"]);
    expect(await q(`select name from receiving_materials_for_supplier($1)`, [supOld])).toEqual([]);
    await asOwner(pg);
    await q(`update suppliers set archived_at = now() where id = $1`, [supA]);
    await asUser(pg, rawUser);
    expect(await q(`select name from receiving_materials_for_supplier($1)`, [supA])).toEqual([]);
    await asOwner(pg);
    await q(`update suppliers set archived_at = null where id = $1`, [supA]);
  });
});

describe("access", () => {
  it("rejects users without the features and anonymous callers", async () => {
    const outsider = await withUser(["production.planner"]);
    await asUser(pg, outsider);
    await rejects(`select * from receiving_suppliers_for_material($1)`, [matA], /do not have access/);
    await rejects(`select * from receiving_materials_for_supplier($1)`, [supA], /do not have access/);
    await asAnon(pg);
    await rejects(`select * from receiving_suppliers_for_material($1)`, [matA], /permission denied|do not have access/);
    await rejects(`select * from receiving_materials_for_supplier($1)`, [supA], /permission denied|do not have access/);
    await asOwner(pg);
  });
});
