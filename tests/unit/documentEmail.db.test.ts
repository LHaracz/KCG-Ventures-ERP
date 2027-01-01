// document_email_templates.sql against the real migrations in PGlite
// (invented data, example.test addresses): the Send document emails
// permission exists in code, is off for everyone and fits role_features;
// templates are admin only with the copy (BCC) limit and address check and
// one row per business and type; the log is admin only and written only by
// the server; emailed_status_for_document returns only the date, the
// sender's name and the first recipient, to people who can view the type.
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { addEmployee, applyPolicies, asOwner, asUser, createAccessDb, migration } from "./helpers/accessDb";
import { FEATURE_KEYS } from "@/lib/access/catalog";

let pg: PGlite;
let admin: string;
let adminAccount: string;
let poUser: string;
let sender: string;
let other: string;
const q = async <T = Record<string, unknown>>(sql: string, p: unknown[] = []) => (await pg.query<T>(sql, p)).rows;
const errorOf = async (sql: string, p: unknown[] = []) => {
  try {
    await pg.query(sql, p);
  } catch (e) {
    return (e as Error).message;
  }
  return "no error";
};
async function as<T>(userId: string, fn: () => Promise<T>): Promise<T> {
  await asUser(pg, userId);
  try {
    return await fn();
  } finally {
    await asOwner(pg);
  }
}
const SHA = "a".repeat(64);
const logRow = (over: Record<string, unknown> = {}) =>
  q(
    `insert into document_email_log (doc_type, doc_id, doc_number, business_key, sent_by, status, from_address, reply_to, to_addresses, cc_addresses, bcc_addresses, subject, body_text, attachment_name, attachment_sha256, sent_at, created_at)
     values ($1, $2, $3, 'botaniqals', $4, $5, 'orders@example.test', 'orders@example.test', $6, '{}', $7, 'Subject', 'Body', 'PO-2027-0003 Sample 2027-01-05.pdf', $8, $9, $10)`,
    [over.doc_type ?? "purchase_order", over.doc_id ?? "po-1", "PO-2027-0003", over.sent_by ?? adminAccount, over.status ?? "sent", over.to ?? ["vendor@example.test", "second@example.test"], over.bcc ?? ["owner@example.test"], SHA, over.sent_at ?? "2027-01-05T15:00:00Z", over.created_at ?? "2027-01-05T15:00:00Z"],
  );

beforeAll(async () => {
  ({ pg } = await createAccessDb());
  const a = await addEmployee(pg, { roles: ["Admin"], first: "Avery", last: "Admin" });
  admin = a.userId;
  adminAccount = a.accountId;
  await applyPolicies(pg);
  await asOwner(pg);
  await pg.exec(migration("document_email_templates.sql"));
  await pg.exec(migration("document_email_templates.sql")); // safe to run again
  const mk = async (features: string[], first: string) => {
    const acc = await addEmployee(pg, { roles: [], first, last: "Example" });
    const role = (await q<{ id: string }>(`insert into roles (name) values ($1) returning id`, [`Role ${first}`]))[0].id;
    for (const f of features) await q(`insert into role_features (role_id, feature_key) values ($1, $2)`, [role, f]);
    await q(`insert into employee_roles (employee_id, role_id) values ($1, $2)`, [acc.accountId, role]);
    return acc.userId;
  };
  poUser = await mk(["inventory.purchase_orders"], "Pat");
  sender = await mk(["inventory.purchase_orders", "documents.send_emails"], "Sam");
  other = await mk(["compliance.logs"], "Olive");
}, 120_000);

describe("the permission", () => {
  it("exists in the catalog with a dotted key that role_features accepts, and is off for everyone but admins", async () => {
    expect(FEATURE_KEYS).toContain("documents.send_emails");
    expect(await as(poUser, async () => (await q<{ r: boolean }>(`select has_feature('documents.send_emails') as r`))[0].r)).toBe(false);
    expect(await as(other, async () => (await q<{ r: boolean }>(`select has_feature('documents.send_emails') as r`))[0].r)).toBe(false);
    expect(await as(admin, async () => (await q<{ r: boolean }>(`select has_feature('documents.send_emails') as r`))[0].r)).toBe(true);
    expect(await as(sender, async () => (await q<{ r: boolean }>(`select has_feature('documents.send_emails') as r`))[0].r)).toBe(true);
    // The migration gave it to no one: only the role made in this test holds it.
    expect((await q(`select r.name from role_features rf join roles r on r.id = rf.role_id where rf.feature_key = 'documents.send_emails'`)).map((r) => r.name)).toEqual(["Role Sam"]);
    expect(await errorOf(`insert into role_features (role_id, feature_key) values ((select id from roles where name = 'Role Pat'), 'send_document_emails')`)).toMatch(/check constraint/);
  });
});

describe("templates", () => {
  it("admins only: others can't read or write", async () => {
    await as(admin, () => q(`insert into document_email_templates (business_key, doc_type, subject, body, bcc_addresses) values ('botaniqals', 'invoice', 'Invoice {document_number}', 'Hi', '{owner@example.test}')`));
    expect(await as(admin, async () => (await q(`select * from document_email_templates`)).length)).toBe(1);
    expect(await as(sender, async () => (await q(`select * from document_email_templates`)).length)).toBe(0);
    expect(await as(sender, () => errorOf(`insert into document_email_templates (business_key, doc_type, subject, body) values ('minileaf', 'invoice', 's', 'b')`))).toMatch(/row-level security|permission/);
    expect(await as(sender, async () => (await q(`update document_email_templates set subject = 'x' returning 1`)).length)).toBe(0);
  });

  it("at most 5 valid copy addresses; single-line subject; one row per business and type", async () => {
    const six = `{${Array.from({ length: 6 }, (_, i) => `c${i}@example.test`).join(",")}}`;
    expect(await as(admin, () => errorOf(`update document_email_templates set bcc_addresses = $1 where doc_type = 'invoice'`, [six]))).toMatch(/bcc_count/);
    expect(await as(admin, () => errorOf(`update document_email_templates set bcc_addresses = '{nope}' where doc_type = 'invoice'`))).toMatch(/valid email/);
    expect(await as(admin, () => errorOf(`update document_email_templates set subject = E'a\\nBcc: x@example.test' where doc_type = 'invoice'`))).toMatch(/subject_len/);
    expect(await as(admin, () => errorOf(`update document_email_templates set bcc_addresses = '{a@example.test,b@example.test,c@example.test,d@example.test,e@example.test}' where doc_type = 'invoice'`))).toBe("no error");
    expect(await as(admin, () => errorOf(`insert into document_email_templates (business_key, doc_type, subject, body) values ('botaniqals', 'invoice', 's', 'b')`))).toMatch(/duplicate key|unique/);
    expect(await as(admin, () => errorOf(`insert into document_email_templates (business_key, doc_type, subject, body) values ('other', 'invoice', 's', 'b')`))).toMatch(/business_ok/);
  });
});

describe("the send log", () => {
  it("admins read it; nobody else can read or write it", async () => {
    await logRow();
    expect(await as(admin, async () => (await q(`select * from document_email_log`)).length)).toBe(1);
    expect(await as(sender, async () => (await q(`select * from document_email_log`)).length)).toBe(0);
    expect(await as(admin, () => errorOf(`insert into document_email_log (doc_type, doc_id, business_key, sent_by, from_address, reply_to, to_addresses, subject, body_text, attachment_name, attachment_sha256) values ('invoice', 'x', 'botaniqals', $1, 'a@example.test', 'a@example.test', '{b@example.test}', 's', 'b', 'a.pdf', $2)`, [adminAccount, SHA]))).toMatch(/permission|row-level/);
    expect(await errorOf(`update document_email_log set error_code = 'Jane jane@example.test'`)).toMatch(/error_code_ok/);
  });
});

describe("emailed_status_for_document", () => {
  it("returns only the last sent email's date, sender's name and first recipient", async () => {
    await logRow({ sent_at: "2027-01-06T15:00:00Z", created_at: "2027-01-06T15:00:00Z", to: ["newer@example.test"] });
    await logRow({ status: "failed", sent_at: null, created_at: "2027-01-07T15:00:00Z", to: ["failed@example.test"] });
    const rows = await as(poUser, () => q(`select * from emailed_status_for_document('purchase_order', 'po-1')`));
    expect(rows).toHaveLength(1);
    expect(Object.keys(rows[0]).sort()).toEqual(["first_recipient", "sender_name", "sent_at"]);
    expect(rows[0]).toMatchObject({ sender_name: "Avery Admin", first_recipient: "newer@example.test" });
    expect(await as(poUser, async () => (await q(`select * from emailed_status_for_document('purchase_order', 'po-unknown')`)).length)).toBe(0);
  });

  it("is gated like the documents: purchase orders need Purchase Orders; invoices and line sheets are admin only", async () => {
    await logRow({ doc_type: "invoice", doc_id: "inv-1" });
    expect(await as(other, () => errorOf(`select * from emailed_status_for_document('purchase_order', 'po-1')`))).toMatch(/Not allowed/);
    expect(await as(sender, () => errorOf(`select * from emailed_status_for_document('invoice', 'inv-1')`))).toMatch(/Not allowed/);
    expect(await as(admin, async () => (await q(`select * from emailed_status_for_document('invoice', 'inv-1')`)).length)).toBe(1);
    expect(await as(admin, () => errorOf(`select * from emailed_status_for_document('receipt', 'x')`))).toMatch(/Unknown document type/);
  });
});
