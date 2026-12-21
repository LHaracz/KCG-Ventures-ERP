// @vitest-environment node
// Documents read Business Profiles (invented data: "Company A", "Retailer A",
// example.test addresses). Routes against the real migrations in PGlite, with
// the profile read through get_business_profile_for_documents as a signed-in
// admin: before the profile is complete, the invoice preview and line sheet
// PDF use the existing company profile and Invoice settings values; once it
// is complete they use only the profile (letterhead, payable-to, remit-to,
// payment instructions, invoice footer, the line sheet's primary contact when
// a sheet has none; a sheet's own contact still wins); saved snapshots stay
// as they were; a complete profile missing a required value is a clear error.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { isValidElement, type ReactElement, type ReactNode } from "react";

const h = vi.hoisted(() => ({ db: null as unknown, invoices: [] as Array<Record<string, unknown>>, sheets: [] as Array<Record<string, unknown>> }));
vi.mock("@/lib/access/api", () => ({ guardApi: async () => null, callerOf: () => ({ user: { id: "u1" }, access: { isAdmin: true, fullName: "Test Admin" } }) }));
vi.mock("@/lib/retail/routeHelpers", async (orig) => ({ ...(await orig<typeof import("@/lib/retail/routeHelpers")>()), retailDb: () => h.db }));
vi.mock("@/lib/retail/renderInvoicePdf", async (orig) => {
  const real = await orig<typeof import("@/lib/retail/renderInvoicePdf")>();
  return { ...real, renderInvoicePdf: async (inv: Record<string, unknown>) => (h.invoices.push(inv), Buffer.from("pdf")) };
});
vi.mock("@/lib/pdf/lineSheetPdf", async (orig) => {
  const real = await orig<typeof import("@/lib/pdf/lineSheetPdf")>();
  return {
    ...real,
    LineSheetPdfDocument: (props: Record<string, unknown>) => {
      h.sheets.push(props);
      return real.LineSheetPdfDocument(props as Parameters<typeof real.LineSheetPdfDocument>[0]);
    },
  };
});

import { POST as invoicePreview } from "@/app/api/retail/invoices/preview/route";
import { POST as createSheetRoute } from "@/app/api/retail/line-sheets/route";
import { GET as sheetPdfRoute } from "@/app/api/retail/line-sheets/[sheetId]/pdf/route";
import { setDocumentProfileClientForTests } from "@/lib/businessProfiles/server";
import { InvoicePdfDocument } from "@/lib/pdf/invoicePdf";
import { PurchaseOrderPdfDocument } from "@/lib/pdf/purchaseOrderPdf";
import type { PurchaseOrderWithLines } from "@/lib/purchaseOrders";
import { createRetailer, type Db } from "@/lib/retail/service";
import type { InvoiceWithLines } from "@/lib/retail/types";
import type { LineSheetWithLines } from "@/lib/retail/lineSheets";
import { addEmployee, asOwner, asService, asUser, createAccessDb, migration } from "./helpers/accessDb";
import { pgliteSupabase } from "./helpers/pgliteSupabase";

let pg: PGlite;
let admin: string;
let biz: string;
let retailer: string;
let product: string;
const q = async <T = Record<string, unknown>>(sql: string, p: unknown[] = []) => (await pg.query<T>(sql, p)).rows;

// Collects the text a react-pdf element tree prints.
function pdfTexts(node: ReactNode, out: string[] = []): string[] {
  if (node === null || node === undefined || typeof node === "boolean") return out;
  if (Array.isArray(node)) {
    for (const n of node) pdfTexts(n, out);
    return out;
  }
  if (!isValidElement(node)) return out;
  const el = node as ReactElement<{ children?: ReactNode; render?: unknown }>;
  if (typeof el.type === "function") return pdfTexts((el.type as (p: unknown) => ReactNode)(el.props), out);
  if (el.type === "TEXT") {
    const flat: string[] = [];
    const walk = (c: ReactNode) => {
      if (typeof c === "string" || typeof c === "number") flat.push(String(c));
      else if (Array.isArray(c)) c.forEach(walk);
    };
    walk(el.props.children);
    out.push(flat.join("").replace(/\u200b/g, ""));
  }
  pdfTexts(el.props.children, out);
  return out;
}

const invoiceBody = () => ({
  company_profile_id: biz,
  retailer_id: retailer,
  order_number: "1001",
  invoice_date: "2026-12-15",
  delivery_date: "2026-12-16",
  terms: { terms_type: "net", net_days: 30, terms_start: "invoice_date" },
  delivery_fee: "0",
  tax_exempt: true,
  tax_rate_percent: "0",
  bill_to: { name: "Retailer A", contact_name: "", line1: "1 Market Way", line2: "", city: "Shopton", state: "PA", zip: "19100", country: "United States", email: "", phone: "" },
  ship_to: { name: "Retailer A", line1: "1 Market Way", line2: "", city: "Shopton", state: "PA", zip: "19100", country: "United States" },
  notes_to_retailer: null,
  internal_notes: null,
  lines: [{ product_id: product, description: "Product A", quantity: "2", unit: "each", unit_price: "6", save_to_price_list: false }],
});
const post = (path: string, body: unknown) =>
  new Request(`http://test.local${path}`, { method: "POST", headers: { authorization: "Bearer t", "content-type": "application/json" }, body: JSON.stringify(body) });
const preview = async () => {
  const res = await invoicePreview(post("/api/retail/invoices/preview", { invoice: invoiceBody() }));
  return { res, inv: h.invoices.at(-1) as unknown as InvoiceWithLines };
};
const newSheet = async (contact: Record<string, string> = {}) => {
  const res = await createSheetRoute(
    post("/api/retail/line-sheets", {
      name: "Spring Wholesale", company_profile_id: biz, price_basis: "standard", standard_wholesale_percent: "50",
      contact_name: "", contact_email: "", contact_phone: "", ...contact,
      lines: [{ product_id: product, name: "Product A", wholesale_price: "6", msrp: "12" }],
    }),
  );
  expect(res.status).toBe(200);
  return ((await res.json()) as { id: string }).id;
};
const sheetPdf = async (id: string) => {
  const res = await sheetPdfRoute(new Request(`http://test.local/api/retail/line-sheets/${id}/pdf?disposition=inline`), { params: Promise.resolve({ sheetId: id }) });
  return { res, sheet: (h.sheets.at(-1) as { sheet: LineSheetWithLines }).sheet };
};
const lineSheetTexts = (sheet: LineSheetWithLines) => pdfTexts(createElementLs(sheet));
let createElementLs: (s: LineSheetWithLines) => ReactNode;

const complete = {
  brand_name: "Brand A", legal_name: "Company A LLC", website: "https://company-a.example.test", address_line1: "100 Example Street", address_line2: "",
  city: "Testville", state: "DE", zip: "19700", country: "", phone: "(555) 010-0100", email: "hello@company-a.example.test",
  contact_name: "Contact A", contact_email: "contact@company-a.example.test", contact_phone: "(555) 010-0101",
  payable_to: "Company A Payables", remit_to: "PO Box 1\nTestville, DE 19700", payment_instructions: "Pay by ACH to the account on file.",
  invoice_footer: "Thank you for your business.", po_footer: "",
};

beforeAll(async () => {
  ({ pg } = await createAccessDb());
  admin = (await addEmployee(pg, { roles: ["Admin"] })).userId;
  await asOwner(pg);
  await pg.exec(`
    alter table products add column if not exists unit text;
    alter table products add column if not exists sale_price_per_unit numeric;
    alter table products add column if not exists deleted_at timestamptz;
    alter table products add column if not exists is_microgreen boolean default false;
  `);
  for (const f of ["formulation.sql", "procurement_suppliers.sql", "retail_invoices.sql", "marketing_sales.sql", "line_sheet_live_product_content.sql"]) await pg.exec(migration(f));
  biz = (await q<{ id: string }>(`select id from company_profiles where display_name = 'BotanIQals'`))[0].id;
  // The existing values (invented).
  await q(`update company_profiles set address_line1 = '1 Old Road', city = 'Oldtown', state = 'DE', zip = '19701', phone = '(555) 010-0001', email = 'old@company-a.example.test' where id = $1`, [biz]);
  await q(`update invoice_settings set payable_to = 'Old Payables', remit_line1 = '1 Remit Way', remit_city = 'Payville', remit_state = 'DE', remit_zip = '19702', payment_instructions = 'Old instructions', footer_note = 'Old footer' where company_profile_id = $1`, [biz]);
  await pg.exec(migration("business_profiles.sql"));
  await pg.exec(migration("business_profile_document_emails.sql"));
  h.db = pgliteSupabase(pg);
  product = (await q<{ id: string }>(`insert into products (name, unit, sale_price_per_unit) values ('Product A', 'each', 12) returning id`))[0].id;
  retailer = (await createRetailer(h.db as Db, { retailer: { name: "Retailer A", billing_line1: "1 Market Way", billing_city: "Shopton", billing_state: "PA", billing_zip: "19100", shipping_same_as_billing: true } }, "Test Admin")).id;
  // The document function, called as the signed-in admin.
  setDocumentProfileClientForTests(async () => ({
    rpc: async (_fn: string, args: Record<string, unknown>) => {
      await asUser(pg, admin);
      try {
        return { data: (await pg.query(`select * from get_business_profile_for_documents($1)`, [args.p_business])).rows, error: null };
      } catch (e) {
        return { data: null, error: { message: (e as Error).message } };
      } finally {
        await asOwner(pg);
      }
    },
  }));
  const { LineSheetPdfDocument } = await import("@/lib/pdf/lineSheetPdf");
  const { createElement } = await import("react");
  createElementLs = (s) => createElement(LineSheetPdfDocument, { sheet: s, logoDataUri: null, photos: {}, retailerName: null });
}, 120_000);
afterAll(() => setDocumentProfileClientForTests(null));

let sheetBefore: string;

describe("before the profile is complete", () => {
  it("the invoice uses the company profile and Invoice settings", async () => {
    const { res, inv } = await preview();
    expect(res.status).toBe(200);
    expect(inv.company_snapshot).toMatchObject({ display_name: "BotanIQals", email: "old@company-a.example.test", payable_to: "Old Payables", remit_line1: "1 Remit Way", payment_instructions: "Old instructions", footer_note: "Old footer" });
    expect(inv.company_snapshot.remit_text).toBeUndefined();
    const texts = pdfTexts(InvoicePdfDocument({ invoice: inv, logoDataUri: null }));
    expect(texts).toContain("1 Remit Way");
    expect(texts).toContain("Payville, DE 19702");
    expect(texts).toContain("Old footer");
  });

  it("the line sheet uses the company profile, and a blank Contact stays blank", async () => {
    sheetBefore = await newSheet();
    const { res, sheet } = await sheetPdf(sheetBefore);
    expect(res.status).toBe(200);
    expect(sheet.company_snapshot).toMatchObject({ display_name: "BotanIQals", email: "old@company-a.example.test" });
    expect([sheet.contact_name, sheet.contact_email, sheet.contact_phone]).toEqual([null, null, null]);
  });
});

describe("once the profile is complete", () => {
  beforeAll(async () => {
    await asUser(pg, admin);
    await pg.query(`select save_business_profile('botaniqals', $1::jsonb)`, [JSON.stringify({ ...complete, company_profile_id: biz })]);
    await asOwner(pg);
  });

  it("the invoice uses only the profile: letterhead, payable-to, remit-to, payment instructions and footer", async () => {
    const { res, inv } = await preview();
    expect(res.status).toBe(200);
    expect(inv.company_snapshot).toMatchObject({
      display_name: "Brand A", legal_name: "Company A LLC", address_line1: "100 Example Street", city: "Testville", zip: "19700", country: null,
      email: "hello@company-a.example.test", website: "https://company-a.example.test", payable_to: "Company A Payables",
      remit_text: "PO Box 1\nTestville, DE 19700", remit_line1: null, payment_instructions: "Pay by ACH to the account on file.", footer_note: "Thank you for your business.",
    });
    const texts = pdfTexts(InvoicePdfDocument({ invoice: inv, logoDataUri: null }));
    expect(texts).toEqual(expect.arrayContaining(["Brand A", "PO Box 1", "Testville, DE 19700", "Payable to: Company A Payables", "Pay by ACH to the account on file.", "Thank you for your business."]));
    expect(texts.join("\n")).toContain("Questions about this invoice? Contact hello@company-a.example.test");
    expect(texts.join("\n")).not.toMatch(/old@company-a|Old footer|1 Remit Way|Old instructions/);
  });

  it("a new line sheet uses the profile; a blank Contact uses the primary contact, a sheet's own contact wins", async () => {
    const id = await newSheet();
    const { sheet } = await sheetPdf(id);
    expect(sheet.company_snapshot).toMatchObject({ display_name: "Brand A", email: "hello@company-a.example.test", website: "https://company-a.example.test" });
    expect([sheet.contact_name, sheet.contact_email, sheet.contact_phone]).toEqual(["Contact A", "contact@company-a.example.test", "(555) 010-0101"]);
    expect(lineSheetTexts(sheet)).toEqual(expect.arrayContaining(["Contact A", "contact@company-a.example.test"]));
    const own = await newSheet({ contact_name: "Sales Desk" });
    expect([(await sheetPdf(own)).sheet.contact_name, (await sheetPdf(own)).sheet.contact_email]).toEqual(["Sales Desk", null]);
  });

  it("a sheet saved before keeps its saved letterhead (the snapshot) until it is refreshed", async () => {
    const { sheet } = await sheetPdf(sheetBefore);
    expect(sheet.company_snapshot).toMatchObject({ display_name: "BotanIQals", email: "old@company-a.example.test" });
  });

  it("each document prints its own email, falling back to the general email (the Contact box is unchanged)", async () => {
    const saveWith = async (emails: Record<string, string>) => {
      await asUser(pg, admin);
      await pg.query(`select save_business_profile('botaniqals', $1::jsonb)`, [JSON.stringify({ ...complete, ...emails, company_profile_id: biz })]);
      await asOwner(pg);
    };
    const poEmailPrinted = async () => {
      await asService(pg);
      const id = (
        await pg.query<{ r: { id: string } }>(`select create_purchase_order($1::jsonb) as r`, [
          JSON.stringify({
            company_profile_id: biz, order_date: "2026-12-20", needed_by_date: "2026-12-31", vendor_name: "Vendor One", vendor_address_line1: "1 Test St",
            vendor_city: "Testville", vendor_state: "DE", vendor_zip: "19700", vendor_country: "US", payment_terms: "Net 30", shipping_method: "Ground",
            freight_terms: "FOB", prepared_by_name: "Test Person", authorized_by_name: "Test Person", authorized_by_title: "Owner",
            buyer_phone: "(555) 010-0000", buyer_email: "buyer@example.test",
            ship_to: { name: "Test Co", address_line1: "2 Test St", city: "Testville", state: "DE", zip: "19700", country: "US" },
            shipping_cost: "0", tax_exempt: true, tax_rate_percent: "0", lines: [{ description: "Ingredient G", quantity: "1", unit: "kg", unit_price: "2" }],
          }),
        ])
      ).rows[0].r.id;
      await asOwner(pg);
      const po = (await pg.query<{ po: Record<string, unknown> }>(`select to_jsonb(p) as po from purchase_orders p where id = $1`, [id])).rows[0].po;
      const lines = (await pg.query(`select * from po_lines where po_id = $1 order by line_number`, [id])).rows;
      return pdfTexts(PurchaseOrderPdfDocument({ po: { ...po, po_lines: lines } as unknown as PurchaseOrderWithLines, logoDataUri: null }));
    };

    // All three set.
    await saveWith({ invoice_email: "billing@company-a.example.test", purchase_order_email: "purchasing@company-a.example.test", line_sheet_email: "sheets@company-a.example.test" });
    const inv = pdfTexts(InvoicePdfDocument({ invoice: (await preview()).inv, logoDataUri: null })).join("\n");
    expect(inv).toContain("billing@company-a.example.test");
    expect(inv).toContain("Questions about this invoice? Contact billing@company-a.example.test");
    expect(inv).not.toContain("hello@company-a.example.test");
    const po = await poEmailPrinted();
    expect(po).toContain("purchasing@company-a.example.test");
    expect(po.join("\n")).not.toContain("hello@company-a.example.test");
    const { sheet } = await sheetPdf(await newSheet());
    expect(sheet.company_snapshot.email).toBe("sheets@company-a.example.test");
    expect(lineSheetTexts(sheet)).toContain("sheets@company-a.example.test");
    expect(lineSheetTexts(sheet)).toContain("contact@company-a.example.test"); // Contact box: the primary contact, as before

    // Blank: each falls back to the general email.
    await saveWith({ invoice_email: "", purchase_order_email: "", line_sheet_email: "" });
    expect(pdfTexts(InvoicePdfDocument({ invoice: (await preview()).inv, logoDataUri: null })).join("\n")).toContain("Questions about this invoice? Contact hello@company-a.example.test");
    expect(await poEmailPrinted()).toContain("hello@company-a.example.test");
    expect((await sheetPdf(await newSheet())).sheet.company_snapshot.email).toBe("hello@company-a.example.test");
  });

  it("a complete profile missing a required value is a clear error, never a blank", async () => {
    await pg.exec(`alter table business_profiles drop constraint bp_complete_has_required; update business_profiles set phone = null where business_key = 'botaniqals'`);
    const res = (await preview()).res;
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("The BotanIQals business profile is missing Phone. An admin can fill it in on Business Profiles.");
  });
});
