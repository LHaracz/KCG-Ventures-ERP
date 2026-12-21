// business_profile_document_emails.sql against the real migrations in PGlite
// (invented data, example.test addresses): the three per-document emails and
// their format checks, history rows for them, the document function
// returning them, the purchase order email reaching the linked purchase
// order profile (general email when blank) and staying locked for Purchase
// Orders users, and nothing changing while they are blank.
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { addEmployee, applyPolicies, asOwner, asUser, createAccessDb, migration } from "./helpers/accessDb";

let pg: PGlite;
let admin: string;
let poUser: string;
let cp: string;
const q = async <T = Record<string, unknown>>(sql: string, p: unknown[] = []) => (await pg.query<T>(sql, p)).rows;
const errorOf = async (sql: string, p: unknown[] = []) => {
  try {
    await pg.query(sql, p);
  } catch (e) {
    const err = e as Error & { detail?: string };
    return `${err.message}${err.detail ? ` | ${err.detail}` : ""}`;
  }
  return "no error";
};
const values = (over: Record<string, string> = {}) => ({
  brand_name: "Brand A", legal_name: "Company A LLC", address_line1: "100 Example Street", city: "Testville", state: "DE", zip: "19700",
  phone: "(555) 010-0100", email: "hello@company-a.example.test", company_profile_id: cp, ...over,
});
const save = async (over: Record<string, string> = {}) => {
  await asUser(pg, admin);
  try {
    return await errorOf(`select save_business_profile('botaniqals', $1::jsonb)`, [JSON.stringify(values(over))]);
  } finally {
    await asOwner(pg);
  }
};
const cpEmail = async () => (await q<{ email: string }>(`select email from company_profiles where id = $1`, [cp]))[0].email;
const history = async () => (await q<{ field_name: string; old_value: string | null; new_value: string | null; changed_by: string }>(`select field_name, old_value, new_value, changed_by from business_profile_history order by changed_at, field_name`));

beforeAll(async () => {
  ({ pg } = await createAccessDb());
  admin = (await addEmployee(pg, { roles: ["Admin"] })).userId;
  await applyPolicies(pg);
  await asOwner(pg);
  await pg.exec(`
    alter table products add column if not exists unit text;
    alter table products add column if not exists sale_price_per_unit numeric;
    alter table products add column if not exists deleted_at timestamptz;
    alter table products add column if not exists is_microgreen boolean default false;
  `);
  for (const f of ["formulation.sql", "procurement_suppliers.sql", "retail_invoices.sql"]) await pg.exec(migration(f));
  await pg.exec(`grant select, insert, update, delete on all tables in schema public to authenticated;`);
  await pg.exec(migration("business_profiles.sql"));
  await pg.exec(migration("business_profile_document_emails.sql"));
  await pg.exec(migration("business_profile_document_emails.sql")); // safe to run again
  cp = (await q<{ id: string }>(`select id from company_profiles where display_name = 'BotanIQals'`))[0].id;
  const acc = await addEmployee(pg, { roles: [] });
  const role = (await q<{ id: string }>(`insert into roles (name) values ('PO only') returning id`))[0].id;
  await q(`insert into role_features (role_id, feature_key) values ($1, 'inventory.purchase_orders')`, [role]);
  await q(`insert into employee_roles (employee_id, role_id) values ($1, $2)`, [acc.accountId, role]);
  poUser = acc.userId;
}, 120_000);

describe("per-document emails", () => {
  it("start blank; a save with them blank prints the general email everywhere and copies it to the PO profile", async () => {
    expect((await q(`select invoice_email, purchase_order_email, line_sheet_email from business_profiles`)).every((r) => Object.values(r).every((v) => v === null))).toBe(true);
    expect(await save()).toBe("no error");
    expect(await cpEmail()).toBe("hello@company-a.example.test");
    expect((await history()).map((h) => h.field_name)).not.toEqual(expect.arrayContaining(["invoice_email", "purchase_order_email", "line_sheet_email"]));
  });

  it("validates their format and refuses bad values in the table too", async () => {
    const err = await save({ invoice_email: "nope", purchase_order_email: "a@b", line_sheet_email: "x@y.example.test" });
    expect(JSON.parse(err.split(" | ")[1])).toEqual({ invoice_email: "Enter a valid email address.", purchase_order_email: "Enter a valid email address." });
    expect(await errorOf(`update business_profiles set line_sheet_email = 'nope'`)).toMatch(/bp_document_emails_format/);
    expect(await errorOf(`update business_profiles set invoice_email = null, line_sheet_email = 'sheets@company-a.example.test' where business_key = 'minileaf'`)).toBe("no error");
  });

  it("records one history row per changed email, with the admin", async () => {
    const before = (await history()).length;
    expect(await save({ invoice_email: "billing@company-a.example.test", purchase_order_email: "purchasing@company-a.example.test" })).toBe("no error");
    const added = (await history()).slice(before);
    expect(added.map((h) => [h.field_name, h.old_value, h.new_value, h.changed_by])).toEqual([
      ["invoice_email", null, "billing@company-a.example.test", admin],
      ["purchase_order_email", null, "purchasing@company-a.example.test", admin],
    ]);
  });

  it("the PO email reaches the linked purchase order profile and stays locked for Purchase Orders users", async () => {
    expect(await cpEmail()).toBe("purchasing@company-a.example.test");
    await asUser(pg, poUser);
    expect(await errorOf(`update company_profiles set email = 'other@example.test' where id = $1`, [cp])).toMatch(/Managed in Business Profiles \(admins only\)/);
    expect(await errorOf(`update company_profiles set default_payment_terms = 'Net 15' where id = $1`, [cp])).toBe("no error");
    await asOwner(pg);
    // Cleared again: back to the general email.
    expect(await save({ invoice_email: "billing@company-a.example.test", purchase_order_email: "" })).toBe("no error");
    expect(await cpEmail()).toBe("hello@company-a.example.test");
  });

  it("the document function returns them", async () => {
    for (const u of [admin, poUser]) {
      await asUser(pg, u);
      const r = (await q(`select * from get_business_profile_for_documents('botaniqals')`))[0];
      expect(r).toMatchObject({ email: "hello@company-a.example.test", invoice_email: "billing@company-a.example.test", purchase_order_email: null, line_sheet_email: null, is_complete: true });
      expect(r).not.toHaveProperty("updated_by");
    }
    await asOwner(pg);
  });
});
