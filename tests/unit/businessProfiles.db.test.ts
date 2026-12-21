// business_profiles.sql against the real migrations in PGlite (invented data,
// example.test addresses): seeding from company_profiles and Invoice
// settings (unambiguous matches only, invalid values left empty, no
// history), admin-only read and write, save_business_profile (validation,
// history with the actor, atomic, the letterhead copy that never touches PO
// defaults), the letterhead lock on linked company profiles, the document
// function (document fields only; Purchase Orders, Marketing and Admin
// callers), format checks, append-only history, and existing PO foreign keys.
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { addEmployee, applyPolicies, asAnon, asOwner, asService, asUser, createAccessDb, migration } from "./helpers/accessDb";

let pg: PGlite;
const q = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await pg.query<T>(sql, params)).rows;
const one = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await q<T>(sql, params))[0];
const errorOf = async (sql: string, params: unknown[] = []) => {
  try {
    await pg.query(sql, params);
  } catch (e) {
    const err = e as Error & { detail?: string };
    return `${err.message}${err.detail ? ` | ${err.detail}` : ""}`;
  }
  return "no error";
};

let admin: string;
let adminAccount: string;
let poUser: string;
let mktUser: string;
let plainUser: string;
let botaniqalsCp: string;
let minileafCp: string;
let minileafDupe: string;
let otherCp: string;
let legacyPo: string;

const withFeatures = async (features: string[]) => {
  await asOwner(pg);
  const acc = await addEmployee(pg, { roles: [] });
  const role = (await one<{ id: string }>(`insert into roles (name) values ($1) returning id`, [`Role ${Math.random().toString(36).slice(2, 8)}`])).id;
  for (const f of features) await q(`insert into role_features (role_id, feature_key) values ($1, $2)`, [role, f]);
  await q(`insert into employee_roles (employee_id, role_id) values ($1, $2)`, [acc.accountId, role]);
  return acc.userId;
};

/** A complete, valid set of values (invented). */
const full = (over: Record<string, string> = {}) => ({
  brand_name: "Brand A",
  legal_name: "Company A LLC",
  website: "https://company-a.example.test",
  address_line1: "100 Example Street",
  address_line2: "",
  city: "Testville",
  state: "DE",
  zip: "19700",
  country: "United States",
  phone: "(555) 010-0100",
  email: "hello@company-a.example.test",
  contact_name: "Contact A",
  contact_email: "contact@company-a.example.test",
  contact_phone: "(555) 010-0101",
  payable_to: "Company A LLC",
  remit_to: "PO Box 1\nTestville, DE 19700",
  payment_instructions: "Pay by ACH to the account on file.",
  invoice_footer: "Thank you for your business.",
  po_footer: "Questions: purchasing@company-a.example.test",
  company_profile_id: "",
  ...over,
});
const save = async (userId: string, business: string, values: Record<string, string>) => {
  await asUser(pg, userId);
  try {
    return await one<{ r: Record<string, unknown> }>(`select to_jsonb(save_business_profile($1, $2::jsonb)) as r`, [business, JSON.stringify(values)]);
  } finally {
    await asOwner(pg);
  }
};
const saveError = async (userId: string, business: string, values: Record<string, string>) => {
  await asUser(pg, userId);
  try {
    return await errorOf(`select save_business_profile($1, $2::jsonb)`, [business, JSON.stringify(values)]);
  } finally {
    await asOwner(pg);
  }
};
const poPayload = (date: string) =>
  JSON.stringify({
    company_profile_id: botaniqalsCp, order_date: date, needed_by_date: "2026-12-31", vendor_name: "Vendor One", vendor_address_line1: "1 Test St",
    vendor_city: "Testville", vendor_state: "DE", vendor_zip: "19700", vendor_country: "US", payment_terms: "Net 30", shipping_method: "Ground",
    freight_terms: "FOB", prepared_by_name: "Test Person", authorized_by_name: "Test Person", authorized_by_title: "Owner",
    buyer_phone: "(555) 010-0000", buyer_email: "buyer@example.test",
    ship_to: { name: "Test Co", address_line1: "2 Test St", city: "Testville", state: "DE", zip: "19700", country: "US" },
    shipping_cost: "0", tax_exempt: true, tax_rate_percent: "0",
    lines: [{ description: "Ingredient G", quantity: "1", unit: "kg", unit_price: "2" }],
  });
const profile = (key: string) => one<Record<string, unknown>>(`select * from business_profiles where business_key = $1`, [key]);
const cp = (id: string) => one<Record<string, unknown>>(`select * from company_profiles where id = $1`, [id]);
const historyCount = async () => (await one<{ n: number }>(`select count(*)::int as n from business_profile_history`)).n;

beforeAll(async () => {
  ({ pg } = await createAccessDb());
  const a = await addEmployee(pg, { roles: ["Admin"], first: "Avery", last: "Admin" });
  admin = a.userId;
  adminAccount = a.accountId;
  await applyPolicies(pg);
  await asOwner(pg);
  await pg.exec(`
    alter table products add column if not exists unit text;
    alter table products add column if not exists sale_price_per_unit numeric;
    alter table products add column if not exists deleted_at timestamptz;
    alter table products add column if not exists is_microgreen boolean default false;
  `);
  for (const f of ["formulation.sql", "procurement_suppliers.sql", "retail_invoices.sql"]) await pg.exec(migration(f));
  await pg.exec(`grant select, insert, update, delete on all tables in schema public to authenticated; grant all on all tables in schema public to service_role;`);
  botaniqalsCp = (await one<{ id: string }>(`select id from company_profiles where display_name = 'BotanIQals'`)).id;
  minileafCp = (await one<{ id: string }>(`select id from company_profiles where display_name = 'MiniLeaf'`)).id;
  // Existing letterhead and payment details (invented). The website has no scheme, so it isn't copied.
  await q(
    `update company_profiles set address_line1 = '1 Old Road', city = 'Oldtown', state = 'DE', zip = '19701', phone = '(555) 010-0001',
       email = 'old@company-a.example.test', website = 'company-a.example.test', footer_note = 'Old PO footer',
       default_buyer_name = 'Buyer A', default_buyer_email = 'buyer@company-a.example.test', default_buyer_phone = '(555) 010-0002',
       default_payment_terms = 'Net 30'
     where id = $1`,
    [botaniqalsCp],
  );
  await q(
    `update invoice_settings set payable_to = 'Company A LLC', remit_line1 = '1 Remit Way', remit_city = 'Payville', remit_state = 'DE', remit_zip = '19702',
       payment_instructions = 'Old instructions', footer_note = 'Old invoice footer' where company_profile_id = $1`,
    [botaniqalsCp],
  );
  // A second active "MiniLeaf" makes that business ambiguous: it is not linked at seeding.
  minileafDupe = (await one<{ id: string }>(`insert into company_profiles (display_name, legal_name, po_prefix) values (' minileaf ', 'Company B LLC', 'MLB-PO') returning id`)).id;
  otherCp = (await one<{ id: string }>(`insert into company_profiles (display_name, legal_name, po_prefix, email) values ('Other Co', 'Other Co LLC', 'OTH-PO', 'other@example.test') returning id`)).id;
  // A PO from before the migration.
  await asService(pg);
  legacyPo = (
    await one<{ r: { id: string } }>(`select create_purchase_order($1::jsonb) as r`, [
      poPayload("2026-12-01"),
    ])
  ).r.id;
  await asOwner(pg);

  await pg.exec(migration("business_profiles.sql"));
  // Running it again changes nothing.
  await pg.exec(migration("business_profiles.sql"));

  poUser = await withFeatures(["inventory.purchase_orders"]);
  mktUser = await withFeatures(["growth.marketing"]);
  plainUser = await withFeatures(["compliance.logs"]);
}, 120_000);

describe("seeding", () => {
  it("links a business only when one active company profile matches, copies valid values and writes no history", async () => {
    const b = await profile("botaniqals");
    expect(b).toMatchObject({
      company_profile_id: botaniqalsCp,
      brand_name: "BotanIQals",
      legal_name: "KCG Ventures LLC",
      address_line1: "1 Old Road",
      city: "Oldtown",
      zip: "19701",
      email: "old@company-a.example.test",
      website: null, // failed the http(s) check
      contact_name: "Buyer A",
      contact_email: "buyer@company-a.example.test",
      payable_to: "Company A LLC",
      remit_to: "1 Remit Way\nPayville, DE 19702",
      payment_instructions: "Old instructions",
      invoice_footer: "Old invoice footer",
      po_footer: "Old PO footer",
      completed_at: null,
    });
    const m = await profile("minileaf");
    expect(m).toMatchObject({ company_profile_id: null, brand_name: null, email: null, completed_at: null });
    expect(await historyCount()).toBe(0);
    expect((await q(`select business_key from business_profiles order by 1`)).map((r) => r.business_key)).toEqual(["botaniqals", "minileaf"]);
  });

  it("an incomplete profile leaves the purchase order profile as it was", async () => {
    expect(await cp(botaniqalsCp)).toMatchObject({ email: "old@company-a.example.test", website: "company-a.example.test", footer_note: "Old PO footer" });
  });
});

describe("access", () => {
  it("only admins read the profiles and history; nobody writes the table directly", async () => {
    await asUser(pg, admin);
    expect((await q(`select id from business_profiles`)).length).toBe(2);
    expect(await errorOf(`update business_profiles set brand_name = 'X'`)).toMatch(/permission denied/);
    expect(await errorOf(`insert into business_profiles (business_key) values ('minileaf')`)).toMatch(/permission denied/);
    for (const u of [poUser, mktUser, plainUser]) {
      await asUser(pg, u);
      expect((await q(`select id from business_profiles`)).length).toBe(0);
      expect((await q(`select id from business_profile_history`)).length).toBe(0);
      expect(await errorOf(`update business_profiles set brand_name = 'X'`)).toMatch(/permission denied/);
    }
    await asAnon(pg);
    expect(await errorOf(`select id from business_profiles`)).toMatch(/permission denied/);
    await asOwner(pg);
  });

  it("only admins can save", async () => {
    expect(await saveError(poUser, "botaniqals", full())).toMatch(/Only admins can change business profiles/);
    await asAnon(pg);
    expect(await errorOf(`select save_business_profile('botaniqals', '{}'::jsonb)`)).toMatch(/permission denied/);
    await asOwner(pg);
  });
});

describe("save_business_profile", () => {
  it("refuses blank required fields and bad formats with field messages, changing nothing", async () => {
    const before = await profile("botaniqals");
    const err = await saveError(admin, "botaniqals", full({ email: "", zip: "123", website: "company.example.test", contact_email: "nope", company_profile_id: botaniqalsCp }));
    expect(err).toMatch(/Business profile not saved/);
    const fields = JSON.parse(err.split(" | ")[1]);
    expect(fields).toEqual({
      email: "General email is required.",
      zip: "Enter a 5-digit ZIP (or ZIP+4, like 12345-6789).",
      website: "Start the website with http:// or https://.",
      contact_email: "Enter a valid email address.",
    });
    expect(await profile("botaniqals")).toEqual(before);
    expect(await cp(botaniqalsCp)).toMatchObject({ email: "old@company-a.example.test" });
    expect(await historyCount()).toBe(0);
    expect(JSON.parse((await saveError(admin, "botaniqals", full({ invoice_footer: "x".repeat(151) }))).split(" | ")[1])).toEqual({ invoice_footer: "Keep it to 150 characters or fewer." });
    expect(JSON.parse((await saveError(admin, "minileaf", full({ company_profile_id: botaniqalsCp }))).split(" | ")[1])).toEqual({
      company_profile_id: "That purchase order profile is linked to the other business.",
    });
  });

  it("a failure in the copy rolls the whole save back", async () => {
    await pg.exec(`
      create function test_boom() returns trigger language plpgsql as $$ begin if new.email = 'boom@example.test' then raise exception 'copy failed'; end if; return new; end $$;
      create trigger test_boom before update on company_profiles for each row execute function test_boom();
    `);
    const before = await profile("botaniqals");
    expect(await saveError(admin, "botaniqals", full({ email: "boom@example.test", company_profile_id: botaniqalsCp }))).toMatch(/copy failed/);
    expect(await profile("botaniqals")).toEqual(before);
    expect(await historyCount()).toBe(0);
    await pg.exec(`drop trigger test_boom on company_profiles; drop function test_boom();`);
  });

  it("saves, records one history row per changed field with the admin, and copies the letterhead without touching PO defaults", async () => {
    const cpBefore = await cp(botaniqalsCp);
    const r = (await save(admin, "botaniqals", full({ company_profile_id: botaniqalsCp }))).r;
    expect(r).toMatchObject({ brand_name: "Brand A", email: "hello@company-a.example.test", updated_by: admin });
    expect(r.completed_at).not.toBeNull();
    const hist = await q<{ field_name: string; old_value: string | null; new_value: string | null; changed_by: string; changed_by_name: string }>(
      `select field_name, old_value, new_value, changed_by, changed_by_name from business_profile_history order by field_name`,
    );
    // Every field that differed from the seeded values, and nothing else (the link was already set).
    expect(hist.map((h) => h.field_name).sort()).toEqual(
      ["address_line1", "brand_name", "city", "contact_email", "contact_name", "contact_phone", "country", "email", "invoice_footer", "legal_name", "payment_instructions", "phone", "po_footer", "remit_to", "website", "zip"].sort(),
    );
    expect(hist.find((h) => h.field_name === "email")).toEqual({ field_name: "email", old_value: "old@company-a.example.test", new_value: "hello@company-a.example.test", changed_by: admin, changed_by_name: "Avery Admin" });
    expect(hist.find((h) => h.field_name === "website")).toMatchObject({ old_value: null, new_value: "https://company-a.example.test" });

    const after = await cp(botaniqalsCp);
    expect(after).toMatchObject({
      display_name: "Brand A", legal_name: "Company A LLC", address_line1: "100 Example Street", address_line2: null, city: "Testville",
      state: "DE", zip: "19700", country: "United States", phone: "(555) 010-0100", email: "hello@company-a.example.test",
      website: "https://company-a.example.test", footer_note: "Questions: purchasing@company-a.example.test",
    });
    for (const k of ["po_prefix", "default_payment_terms", "default_shipping_method", "default_freight_terms", "default_special_instructions", "default_terms_text", "ship_to_default", "default_buyer_name", "default_buyer_email", "default_buyer_phone", "default_buyer_title", "accent_color", "logo_path", "archived_at", "id"]) {
      expect(after[k], k).toEqual(cpBefore[k]);
    }
    // Saving again with one change: one history row.
    const n = await historyCount();
    await save(admin, "botaniqals", full({ company_profile_id: botaniqalsCp, phone: "(555) 010-0199" }));
    expect(await historyCount()).toBe(n + 1);
    expect((await cp(botaniqalsCp)).phone).toBe("(555) 010-0199");
    expect(adminAccount).toBeTruthy();
  });

  it("an unlinked complete profile copies nothing until it is linked", async () => {
    const before = await cp(minileafCp);
    await save(admin, "minileaf", full({ brand_name: "Brand B", legal_name: "Company B LLC", email: "hello@company-b.example.test" }));
    expect(await cp(minileafCp)).toEqual(before);
    await save(admin, "minileaf", full({ brand_name: "Brand B", legal_name: "Company B LLC", email: "hello@company-b.example.test", company_profile_id: minileafCp }));
    expect(await cp(minileafCp)).toMatchObject({ display_name: "Brand B", email: "hello@company-b.example.test" });
    expect(await cp(minileafDupe)).toMatchObject({ display_name: " minileaf " });
  });
});

describe("letterhead lock", () => {
  it("Purchase Orders users can't change a linked profile's letterhead, even directly, but can change PO defaults and unlinked profiles", async () => {
    await asUser(pg, poUser);
    expect(await errorOf(`update company_profiles set email = 'x@example.test' where id = $1`, [botaniqalsCp])).toMatch(/Managed in Business Profiles \(admins only\)/);
    expect(await errorOf(`update company_profiles set footer_note = 'New' where id = $1`, [botaniqalsCp])).toMatch(/Managed in Business Profiles/);
    expect(await errorOf(`update company_profiles set default_payment_terms = 'Net 15', po_prefix = 'KCG-PO2' where id = $1`, [botaniqalsCp])).toBe("no error");
    expect(await errorOf(`update company_profiles set email = 'new@example.test' where id = $1`, [otherCp])).toBe("no error");
    // The same values (nothing changed) are fine.
    expect(await errorOf(`update company_profiles set email = email, default_freight_terms = 'FOB' where id = $1`, [botaniqalsCp])).toBe("no error");
    expect((await q(`select managed_company_profile_ids() as id`)).map((r) => r.id).sort()).toEqual([botaniqalsCp, minileafCp].sort());
    expect(await errorOf(`select company_profile_is_managed($1)`, [botaniqalsCp])).toBe("no error");
    await asUser(pg, admin);
    expect(await errorOf(`update company_profiles set email = 'x@example.test' where id = $1`, [botaniqalsCp])).toMatch(/Managed in Business Profiles/);
    await asService(pg);
    expect(await errorOf(`update company_profiles set email = 'x@example.test' where id = $1`, [botaniqalsCp])).toMatch(/Managed in Business Profiles/);
    await asOwner(pg);
    expect(await errorOf(`update company_profiles set email = 'x@example.test' where id = $1`, [botaniqalsCp])).toMatch(/Managed in Business Profiles/);
    await asUser(pg, plainUser);
    expect(await errorOf(`select managed_company_profile_ids()`)).toMatch(/Not allowed/);
    await asOwner(pg);
    expect((await cp(botaniqalsCp)).default_payment_terms).toBe("Net 15");
  });
});

describe("document function", () => {
  const COLUMNS = [
    "business_key", "company_profile_id", "is_complete", "brand_name", "legal_name", "address_line1", "address_line2", "city", "state", "zip", "country",
    "phone", "email", "website", "contact_name", "contact_email", "contact_phone", "payable_to", "remit_to", "payment_instructions", "invoice_footer", "po_footer",
  ];
  it("returns only the document fields to Purchase Orders, Marketing and Admin callers", async () => {
    for (const u of [poUser, mktUser, admin]) {
      await asUser(pg, u);
      const r = await one(`select * from get_business_profile_for_documents('botaniqals')`);
      expect(Object.keys(r).sort()).toEqual([...COLUMNS].sort());
      expect(r).toMatchObject({ business_key: "botaniqals", company_profile_id: botaniqalsCp, is_complete: true, email: "hello@company-a.example.test" });
      expect(r).not.toHaveProperty("updated_by");
    }
    await asOwner(pg);
  });
  it("refuses other users and anonymous callers", async () => {
    await asUser(pg, plainUser);
    expect(await errorOf(`select * from get_business_profile_for_documents('botaniqals')`)).toMatch(/Not allowed to read business details/);
    await asAnon(pg);
    expect(await errorOf(`select * from get_business_profile_for_documents('botaniqals')`)).toMatch(/permission denied/);
    await asOwner(pg);
  });
});

describe("database checks", () => {
  it("format and completeness checks allow blank optional fields only", async () => {
    const id = (await profile("minileaf")).id as string;
    await pg.exec(`alter table business_profiles disable trigger business_profiles_history`);
    try {
      expect(await errorOf(`update business_profiles set zip = '123' where id = $1`, [id])).toMatch(/bp_zip_format/);
      expect(await errorOf(`update business_profiles set email = 'nope' where id = $1`, [id])).toMatch(/bp_email_format/);
      expect(await errorOf(`update business_profiles set contact_email = 'nope' where id = $1`, [id])).toMatch(/bp_contact_email_format/);
      expect(await errorOf(`update business_profiles set website = 'ftp://x.example.test' where id = $1`, [id])).toMatch(/bp_website_format/);
      expect(await errorOf(`update business_profiles set invoice_footer = repeat('x', 151) where id = $1`, [id])).toMatch(/bp_lengths/);
      expect(await errorOf(`update business_profiles set phone = null where id = $1`, [id])).toMatch(/bp_complete_has_required/);
      expect(await errorOf(`update business_profiles set website = null, contact_email = null, zip = '19700-1234', address_line2 = null where id = $1`, [id])).toBe("no error");
      expect(await errorOf(`update business_profiles set business_key = 'other' where id = $1`, [id])).toMatch(/bp_key_ok/);
    } finally {
      await pg.exec(`alter table business_profiles enable trigger business_profiles_history`);
    }
  });

  it("history is append-only, even for the owner", async () => {
    const h = (await one<{ id: string }>(`select id from business_profile_history limit 1`)).id;
    expect(await errorOf(`update business_profile_history set new_value = 'x' where id = $1`, [h])).toMatch(/append-only/);
    expect(await errorOf(`delete from business_profile_history where id = $1`, [h])).toMatch(/append-only/);
  });

  it("existing purchase orders keep their company profile; new ones take the synced letterhead", async () => {
    const old = await one<{ company_profile_id: string; email: string }>(`select company_profile_id, company_snapshot->>'email' as email from purchase_orders where id = $1`, [legacyPo]);
    expect(old).toEqual({ company_profile_id: botaniqalsCp, email: "old@company-a.example.test" }); // snapshot unchanged
    expect(await errorOf(`delete from company_profiles where id = $1`, [botaniqalsCp])).toMatch(/foreign key|violates/);
    await asService(pg);
    const po = (
      await one<{ r: { id: string } }>(`select create_purchase_order($1::jsonb) as r`, [
        poPayload("2026-12-20"),
      ])
    ).r;
    await asOwner(pg);
    const snap = await one<{ s: Record<string, string> }>(`select company_snapshot as s from purchase_orders where id = $1`, [po.id]);
    expect(snap.s).toMatchObject({ display_name: "Brand A", email: "hello@company-a.example.test", footer_note: "Questions: purchasing@company-a.example.test" });
  });
});
