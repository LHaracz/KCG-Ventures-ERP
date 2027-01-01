// @vitest-environment node
// Document email routes against the real migrations in PGlite, with Resend
// and the PDF stood in (invented data, example.test addresses): who may
// prepare and send (the permission and the document type; admins always),
// a missing or unverified sender, invalid and too many addresses, hidden
// copies only from the saved template, the hourly and daily caps, one send
// per dialog key (double submit), what the log keeps on success and failure
// (no personal data in the error), the document itself unchanged, and the
// admin-only template and log routes.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";

const h = vi.hoisted(() => ({
  db: null as unknown,
  tokens: new Map<string, string>(),
  sent: [] as Array<{ payload: Record<string, unknown>; key: string }>,
  mode: "ok" as "ok" | "unverified" | "fail" | "slow",
  release: null as null | (() => void),
}));
vi.mock("@/lib/supabaseAdmin", () => ({
  get supabaseAdmin() {
    const db = h.db as Record<string, unknown>;
    return { ...db, from: (db as { from: (t: string) => unknown }).from, rpc: (db as { rpc: (...a: unknown[]) => unknown }).rpc, auth: { getUser: async (token: string) => ({ data: { user: h.tokens.has(token) ? { id: h.tokens.get(token) } : null }, error: h.tokens.has(token) ? null : { message: "bad token" } }) } };
  },
}));

import { GET as prepareRoute } from "@/app/api/documents/email/prepare/route";
import { POST as sendRoute } from "@/app/api/documents/email/send/route";
import { GET as templatesGet, PUT as templatesPut } from "@/app/api/documents/email/templates/route";
import { GET as logGet } from "@/app/api/documents/email/log/route";
import { setDocumentLoaderForTests, setDocumentSenderForTests, type LoadedDocument } from "@/lib/documentEmail/server";
import { SENDER_NOT_VERIFIED_MESSAGE } from "@/lib/documentEmail/pure";
import { addEmployee, applyPolicies, asOwner, createAccessDb } from "./helpers/accessDb";
import { pgliteSupabase } from "./helpers/pgliteSupabase";

let pg: PGlite;
let senderAccount: string;
let cp: string;
const q = async <T = Record<string, unknown>>(sql: string, p: unknown[] = []) => (await pg.query<T>(sql, p)).rows;
const PDF = new TextEncoder().encode("%PDF-1.4 invented test document");
const PERSONAL = "Jane Q. Sample jane@example.test";
let uuidN = 0;
const key = () => `00000000-0000-4000-8000-${String(++uuidN).padStart(12, "0")}`;

const req = (path: string, opts: { token?: string; method?: string; body?: unknown } = {}) =>
  new Request(`http://erp.example.test${path}`, {
    method: opts.method ?? "POST",
    headers: { ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}), "content-type": "application/json" },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
const prepare = (token: string, type: string, id: string, only = "") => prepareRoute(req(`/api/documents/email/prepare?type=${type}&id=${id}${only}`, { token, method: "GET" }));
const baseBody = (over: Record<string, unknown> = {}) => ({
  doc_type: "purchase_order",
  doc_id: "po-1",
  idempotency_key: key(),
  to: ["vendor@example.test"],
  cc: [],
  bcc: ["orders@example.test"],
  subject: "Purchase order PO-2027-0003",
  body: "Hello,\n\nAttached.",
  send_again: true,
  ...over,
});
const send = (token: string, over: Record<string, unknown> = {}) => sendRoute(req("/api/documents/email/send", { token, body: baseBody(over) }));
const logRows = () => q<{ status: string; to_addresses: string[]; bcc_addresses: string[]; resend_message_id: string | null; error_code: string | null; attachment_name: string; attachment_sha256: string; subject: string }>(`select * from document_email_log order by created_at, id`);

const docs: Record<string, Partial<LoadedDocument>> = {};
beforeAll(async () => {
  ({ pg } = await createAccessDb());
  const admin = await addEmployee(pg, { roles: ["Admin"], first: "Avery", last: "Admin" });
  await applyPolicies(pg);
  await asOwner(pg);
  const mk = async (features: string[], first: string) => {
    const acc = await addEmployee(pg, { roles: [], first, last: "Example" });
    const role = (await q<{ id: string }>(`insert into roles (name) values ($1) returning id`, [`Role ${first}`]))[0].id;
    for (const f of features) await q(`insert into role_features (role_id, feature_key) values ($1, $2)`, [role, f]);
    await q(`insert into employee_roles (employee_id, role_id) values ($1, $2)`, [acc.accountId, role]);
    return acc;
  };
  const s = await mk(["inventory.purchase_orders", "documents.send_emails"], "Sam");
  senderAccount = s.accountId;
  const p = await mk(["inventory.purchase_orders"], "Pat");
  const sendOnly = await mk(["documents.send_emails"], "Sid");
  await pg.exec(`
    create table if not exists business_profiles (business_key text primary key, company_profile_id uuid, brand_name text, phone text, website text, email text, invoice_email text, purchase_order_email text, line_sheet_email text);
  `);
  cp = (await q<{ id: string }>(`insert into company_profiles (display_name, legal_name, po_prefix) values ('Example Goods', 'Example Goods LLC', 'EG') returning id`))[0].id;
  await q(`insert into business_profiles (business_key, company_profile_id, brand_name, phone, website, email, purchase_order_email) values ('botaniqals', $1, 'Example Goods Co.', '(555) 010-0142', 'https://www.example.test', 'hello@example.test', 'orders@example.test'), ('minileaf', null, 'Other Co.', null, null, null, null)`, [cp]);
  await pg.exec((await import("./helpers/accessDb")).migration("document_email_templates.sql"));
  await pg.exec(`grant all on all tables in schema public to service_role;`);
  h.db = pgliteSupabase(pg);
  h.tokens.set("t-admin", admin.userId).set("t-sender", s.userId).set("t-po", p.userId).set("t-sendonly", sendOnly.userId);
  // The document: a real purchase order row (to prove it never changes), PDF stood in.
  await q(
    `insert into purchase_orders (id, po_number, prefix, year, sequence, company_profile_id, company_snapshot, order_date, needed_by_date, vendor_name, vendor_email, vendor_address_line1, vendor_city, vendor_state, vendor_zip, vendor_country,
       ship_to, payment_terms, shipping_method, freight_terms, prepared_by_name, authorized_by_name, authorized_by_title, buyer_phone, buyer_email, subtotal, tax_amount, total, terms_text)
     values ('00000000-0000-4000-8000-0000000000a1', 'PO-2027-0003', 'EG', 2027, 3, $1, '{}', '2027-01-05', '2027-01-19', 'Sample Supply Co.', 'vendor@example.test', '1 Example Way', 'Testville', 'DE', '19700', 'US',
       '{}', 'Net 30', 'Ground', 'Prepaid', 'Sam Example', 'Sam Example', 'Buyer', '(555) 010-0142', 'orders@example.test', 3410, 0, 3410, 'Terms')`,
    [cp],
  );
  const base: LoadedDocument = {
    docType: "purchase_order",
    docId: "po-1",
    docNumber: "PO-2027-0003",
    companyProfileId: cp,
    counterparty: "Sample Supply Co.",
    docDate: "2027-01-05",
    deleted: false,
    defaultTo: ["vendor@example.test"],
    values: { document_number: "PO-2027-0003", vendor_name: "Sample Supply Co.", po_total: "$3,410.00", expected_delivery_date: null },
    render: async () => PDF,
  };
  docs["po-1"] = base;
  docs["po-nosender"] = { ...base, docId: "po-nosender", companyProfileId: null };
  docs["po-deleted"] = { ...base, docId: "po-deleted", deleted: true };
  docs["inv-1"] = { ...base, docType: "invoice", docId: "inv-1", docNumber: "INV-2027-0007" };
  setDocumentLoaderForTests(async (_db, type, id) => {
    const d = docs[id];
    return d && d.docType === type ? (d as LoadedDocument) : null;
  });
  setDocumentSenderForTests(async (payload, k) => {
    if (h.mode === "unverified") return { id: null, error: { name: "validation_error", message: `The example.test domain is not verified for ${PERSONAL}`, statusCode: 403 } };
    if (h.mode === "fail") return { id: null, error: { name: "application_error", message: `Internal error for ${PERSONAL}` } };
    if (h.mode === "slow") await new Promise<void>((r) => (h.release = r));
    h.sent.push({ payload: payload as unknown as Record<string, unknown>, key: k });
    return { id: `msg_${h.sent.length}`, error: null };
  });
}, 120_000);
afterAll(() => {
  setDocumentLoaderForTests(null);
  setDocumentSenderForTests(null);
});
beforeEach(async () => {
  h.sent = [];
  h.mode = "ok";
  await pg.exec(`delete from document_email_log; delete from document_email_templates;`);
  await q(`update business_profiles set purchase_order_email = 'orders@example.test' where business_key = 'botaniqals'`);
});

describe("who may email", () => {
  it("needs Send document emails AND access to the document type; admins always", async () => {
    expect((await prepare("t-po", "purchase_order", "po-1")).status).toBe(403); // no permission
    expect((await send("t-po")).status).toBe(403);
    expect((await prepare("t-sendonly", "purchase_order", "po-1")).status).toBe(403); // permission, but can't view POs
    expect((await send("t-sendonly")).status).toBe(403);
    expect((await prepare("t-sender", "invoice", "inv-1")).status).toBe(403); // invoices are admin only
    expect((await prepare("t-admin", "invoice", "inv-1")).status).toBe(200);
    expect((await send("t-admin", { doc_type: "invoice", doc_id: "inv-1", bcc: [] })).status).toBe(200);
    expect((await prepare("t-nobody", "purchase_order", "po-1")).status).toBe(401);
    expect((await send("t-sender", { doc_id: "po-missing" })).status).toBe(404);
    expect((await send("t-sender", { doc_id: "po-deleted" })).status).toBe(409);
  });

  it("prepares from the database: sender, stored To, template copies (the sender's address by default), filled text", async () => {
    const r = await (await prepare("t-sender", "purchase_order", "po-1")).json();
    expect(r).toMatchObject({
      from: "Example Goods Co. <orders@example.test>",
      to: ["vendor@example.test"],
      bcc: ["orders@example.test"],
      subject: "Purchase order PO-2027-0003 from Example Goods Co.",
      unresolved: ["expected_delivery_date"],
      attachment: { name: "PO-2027-0003 Sample Supply Co. 2027-01-05.pdf", size: PDF.byteLength, tooLarge: false },
      signature: ["Example Goods Co.", "(555) 010-0142", "https://www.example.test"],
      last: null,
    });
    expect(r.body).toContain("Hello Sample Supply Co.,");
    expect(await (await prepare("t-sender", "purchase_order", "po-1", "&only=sender")).json()).toEqual({ sender: { name: "Example Goods Co.", address: "orders@example.test" } });
  });
});

describe("sender and recipients", () => {
  it("no sender address: nothing sent", async () => {
    expect(await (await prepare("t-sender", "purchase_order", "po-nosender", "&only=sender")).json()).toEqual({ sender: null });
    const r = await send("t-sender", { doc_id: "po-nosender" });
    expect(r.status).toBe(409);
    expect((await r.json()).error).toMatch(/Add a sender address in Business Profiles/);
    await q(`update business_profiles set purchase_order_email = null, email = null where business_key = 'botaniqals'`);
    expect((await send("t-sender")).status).toBe(409);
    await q(`update business_profiles set email = 'hello@example.test' where business_key = 'botaniqals'`);
    expect(h.sent).toEqual([]);
  });

  it("an unverified domain: the specced message, logged failed with a short code and no personal data", async () => {
    h.mode = "unverified";
    const r = await send("t-sender");
    expect(r.status).toBe(502);
    expect((await r.json()).error).toBe(SENDER_NOT_VERIFIED_MESSAGE);
    const [row] = await logRows();
    expect(row).toMatchObject({ status: "failed", error_code: "sender_not_verified", resend_message_id: null });
    expect(JSON.stringify(row.error_code)).not.toMatch(/jane|Sample/i);
    h.mode = "fail";
    await send("t-sender");
    expect((await logRows())[1]).toMatchObject({ status: "failed", error_code: "application_error" });
  });

  it("invalid addresses, too many recipients, hidden copies not in the template: rejected before anything is sent", async () => {
    expect((await send("t-sender", { to: ["nope"] })).status).toBe(400);
    expect((await send("t-sender", { to: [] })).status).toBe(400);
    expect((await send("t-sender", { cc: ["bad@"] })).status).toBe(400);
    const r = await send("t-sender", { bcc: ["stranger@example.test"] });
    expect(r.status).toBe(400);
    expect((await r.json()).errors.bcc).toMatch(/saved in Business Profiles/);
    expect((await send("t-sender", { to: Array.from({ length: 11 }, (_, i) => `p${i}@example.test`), bcc: [] })).status).toBe(400);
    expect((await send("t-sender", { subject: "" })).status).toBe(400);
    expect((await send("t-sender", { idempotency_key: "not-a-key" })).status).toBe(400);
    expect(h.sent).toEqual([]);
    expect(await logRows()).toEqual([]);
  });
});

describe("sending", () => {
  it("sends once with the business's sender, reply-to, allowed copies, escaped HTML, text and the PDF; logs sent; the document is unchanged", async () => {
    const before = await q(`select * from purchase_orders`);
    await q(`insert into document_email_templates (business_key, doc_type, subject, body, bcc_addresses) values ('botaniqals', 'purchase_order', 's', 'b', '{owner@example.test,ops@example.test}')`);
    const r = await send("t-sender", { from: "evil@example.test", business_key: "minileaf", bcc: ["owner@example.test"], cc: ["cc@example.test"], body: "Hi <b>there</b>\n\nThanks", subject: "PO\r\nBcc: x@example.test" });
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ ok: true, to: "vendor@example.test", duplicate: false });
    expect(h.sent).toHaveLength(1);
    const p = h.sent[0].payload as Record<string, unknown> & { attachments: Array<{ filename: string; content: Buffer }> };
    expect(p).toMatchObject({ from: "Example Goods Co. <orders@example.test>", replyTo: "orders@example.test", to: ["vendor@example.test"], cc: ["cc@example.test"], bcc: ["owner@example.test"], subject: "PO Bcc: x@example.test" });
    expect(p.html).toContain("Hi &lt;b&gt;there&lt;/b&gt;");
    expect(p.html).not.toMatch(/<img|<b>/);
    expect(p.text).toMatch(/Thanks\n\n--\nExample Goods Co\./);
    expect(p.attachments[0].filename).toBe("PO-2027-0003 Sample Supply Co. 2027-01-05.pdf");
    expect(Buffer.from(p.attachments[0].content).equals(Buffer.from(PDF))).toBe(true);
    const [row] = await logRows();
    expect(row).toMatchObject({ status: "sent", resend_message_id: "msg_1", to_addresses: ["vendor@example.test"], bcc_addresses: ["owner@example.test"], error_code: null });
    expect(row.attachment_sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(h.sent[0].key).toBe((await q<{ id: string }>(`select id from document_email_log`))[0].id);
    expect(await q(`select * from purchase_orders`)).toEqual(before);
  });

  it("a double submit (same dialog key) sends once", async () => {
    h.mode = "slow";
    const k = key();
    const first = send("t-sender", { idempotency_key: k });
    await new Promise((r) => setTimeout(r, 30));
    const second = await send("t-sender", { idempotency_key: k });
    expect(second.status).toBe(409);
    h.release?.();
    expect((await first).status).toBe(200);
    const third = await send("t-sender", { idempotency_key: k });
    expect(await third.json()).toMatchObject({ ok: true, duplicate: true });
    expect(h.sent).toHaveLength(1);
    expect(await logRows()).toHaveLength(1);
  });

  it("an already emailed document needs Send again", async () => {
    expect((await send("t-sender")).status).toBe(200);
    const r = await send("t-sender", { send_again: false });
    expect(r.status).toBe(409);
    expect((await r.json()).code).toBe("already_sent");
    const prep = await (await prepare("t-sender", "purchase_order", "po-1")).json();
    expect(prep.last).toMatchObject({ sender_name: "Sam Example", first_recipient: "vendor@example.test" });
  });

  it("caps: 10 a day per document, 30 an hour per person", async () => {
    for (let i = 0; i < 10; i++) expect((await send("t-sender")).status).toBe(200);
    const r = await send("t-sender");
    expect(r.status).toBe(429);
    expect((await r.json()).code).toBe("rate_limited_document");
    await pg.exec(`delete from document_email_log`);
    const sha = "b".repeat(64);
    for (let i = 0; i < 30; i++)
      await q(`insert into document_email_log (doc_type, doc_id, business_key, sent_by, status, from_address, reply_to, to_addresses, subject, body_text, attachment_name, attachment_sha256, sent_at) values ('purchase_order', $1, 'botaniqals', $2, 'sent', 'a@example.test', 'a@example.test', '{v@example.test}', 's', 'b', 'a.pdf', $3, now())`, [`po-${i + 100}`, senderAccount, sha]);
    const u = await send("t-sender");
    expect(u.status).toBe(429);
    expect((await u.json()).code).toBe("rate_limited_user");
  });
});

describe("admin routes", () => {
  it("templates: admins only; the default copies the sender; saves with validation", async () => {
    expect((await templatesGet(req("/api/documents/email/templates", { token: "t-sender", method: "GET" }))).status).toBe(403);
    expect((await templatesPut(req("/api/documents/email/templates", { token: "t-sender", method: "PUT", body: {} }))).status).toBe(403);
    const g = await (await templatesGet(req("/api/documents/email/templates", { token: "t-admin", method: "GET" }))).json();
    expect(g.businesses[0].types.purchase_order).toMatchObject({ sender_address: "orders@example.test", template: { saved: false, bcc_addresses: ["orders@example.test"] } });
    const bad = await templatesPut(req("/api/documents/email/templates", { token: "t-admin", method: "PUT", body: { business_key: "botaniqals", doc_type: "invoice", subject: "s", body: "b", bcc_addresses: Array.from({ length: 6 }, (_, i) => `c${i}@example.test`) } }));
    expect(bad.status).toBe(400);
    const ok = await templatesPut(req("/api/documents/email/templates", { token: "t-admin", method: "PUT", body: { business_key: "botaniqals", doc_type: "invoice", subject: "Hi {document_number}", body: "Body", bcc_addresses: ["owner@example.test"] } }));
    expect((await ok.json()).template).toMatchObject({ subject: "Hi {document_number}", bcc_addresses: ["owner@example.test"], saved: true });
  });

  it("the log: admins only, last 50 with sender names and recipients", async () => {
    await send("t-sender");
    expect((await logGet(req("/api/documents/email/log", { token: "t-sender", method: "GET" }))).status).toBe(403);
    const r = await (await logGet(req("/api/documents/email/log", { token: "t-admin", method: "GET" }))).json();
    expect(r.rows[0]).toMatchObject({ doc_type: "purchase_order", doc_number: "PO-2027-0003", sender_name: "Sam Example", recipients: ["vendor@example.test"], hidden_copies: 1, status: "sent" });
  });
});
