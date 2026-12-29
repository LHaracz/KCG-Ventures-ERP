// product_description_500.sql against the real migrations in PGlite (invented
// data: "Product A"): the Marketing Hub short description accepts 500
// characters and refuses 501, in the database and through saveProfile; the
// other profile limits are unchanged; existing descriptions are untouched.
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { asOwner, createAccessDb, migration } from "./helpers/accessDb";
import { pgliteSupabase } from "./helpers/pgliteSupabase";
import { saveProfile } from "@/lib/growth/marketingService";
import type { Db } from "@/lib/growth/routeHelpers";

let pg: PGlite;
let fp: string;
const errorOf = async (sql: string, p: unknown[] = []) => {
  try {
    await pg.query(sql, p);
  } catch (e) {
    return (e as Error).message;
  }
  return "no error";
};

beforeAll(async () => {
  ({ pg } = await createAccessDb());
  await asOwner(pg);
  await pg.exec(`
    alter table products add column if not exists unit text;
    alter table products add column if not exists sale_price_per_unit numeric;
    alter table products add column if not exists deleted_at timestamptz;
    alter table products add column if not exists is_microgreen boolean default false;
  `);
  for (const f of ["formulation.sql", "procurement_suppliers.sql", "retail_invoices.sql", "marketing_sales.sql", "ad_library.sql", "marketing_assets_media.sql", "marketing_assets_mov.sql", "asset_categories.sql", "marketing_naming.sql"]) await pg.exec(migration(f));
  fp = (await pg.query<{ id: string }>(`insert into formulation_products (name) values ('Product A') returning id`)).rows[0].id;
  await pg.query(`insert into marketing_product_profiles (formulation_product_id, short_description) values ($1, 'Fresh mint, small batch.')`, [fp]);
  // Before the migration the limit is 300.
  expect(await errorOf(`update marketing_product_profiles set short_description = repeat('a', 301)`)).toMatch(/mpp_len/);
  await pg.exec(migration("product_description_500.sql"));
  await pg.exec(migration("product_description_500.sql")); // safe to run again
}, 120_000);

describe("short description up to 500", () => {
  it("existing descriptions are untouched", async () => {
    expect((await pg.query(`select short_description from marketing_product_profiles`)).rows).toEqual([{ short_description: "Fresh mint, small batch." }]);
  });
  it("the database accepts 500 characters and refuses 501", async () => {
    expect(await errorOf(`update marketing_product_profiles set short_description = repeat('a', 500)`)).toBe("no error");
    expect(await errorOf(`update marketing_product_profiles set short_description = repeat('a', 501)`)).toMatch(/mpp_len/);
  });
  it("the other limits are unchanged", async () => {
    expect(await errorOf(`update marketing_product_profiles set tagline = repeat('a', 151)`)).toMatch(/mpp_len/);
    expect(await errorOf(`update marketing_product_profiles set long_description = repeat('a', 2001)`)).toMatch(/mpp_len/);
    expect(await errorOf(`update marketing_product_profiles set hashtags = repeat('a', 2000)`)).toBe("no error");
    expect(await errorOf(`update marketing_product_profiles set hashtags = repeat('a', 2001)`)).toMatch(/mpp_len/);
  });
  it("saving from the Marketing Hub accepts 500 and refuses 501 with a message", async () => {
    const db = pgliteSupabase(pg) as unknown as Db;
    const ok = await saveProfile(db, fp, { short_description: ` ${"b".repeat(500)} ` }, "Test Person");
    expect((ok as { short_description: string }).short_description).toHaveLength(500);
    let err: (Error & { fields?: Record<string, string> }) | null = null;
    try {
      await saveProfile(db, fp, { short_description: "c".repeat(501) }, "Test Person");
    } catch (e) {
      err = e as Error & { fields?: Record<string, string> };
    }
    expect(err?.fields?.short_description).toBe("Short description: keep it under 500 characters.");
  });
});
