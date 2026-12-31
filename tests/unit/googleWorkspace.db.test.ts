// google_workspace_archive.sql against the real migrations in PGlite (invented
// data): one connection row, admin-only access with the token columns closed
// to everyone but the server, document_archives uniqueness, and
// archive_status_for_document returning only status and uploaded_at, gated by
// the feature that can view the document type.
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { addEmployee, applyPolicies, asAnon, asOwner, asService, asUser, createAccessDb, migration } from "./helpers/accessDb";

let pg: PGlite;
let admin: string;
let poUser: string; // Purchase Orders feature only
let staff: string; // no features
const q = async <T = Record<string, unknown>>(sql: string, p: unknown[] = []) => (await pg.query<T>(sql, p)).rows;
const errorOf = async (sql: string, p: unknown[] = []) => {
  try {
    await pg.query(sql, p);
  } catch (e) {
    return (e as Error).message;
  }
  return "no error";
};
const SHA = (c: string) => c.repeat(64);
const insertArchive = (docType: string, docId: string, sha: string, version: number, status = "pending") =>
  q(
    `insert into document_archives (doc_type, doc_id, doc_number, business_key, version, content_sha256, file_name, folder_path, status, uploaded_at)
     values ($1, $2, 'DOC-1', 'botaniqals', $4, $3, 'DOC-1 2026-12-30.pdf', 'KCG ERP/BotanIQals/Invoices/2026', $5, case when $5 = 'uploaded' then now() end)`,
    [docType, docId, sha, version, status],
  );

beforeAll(async () => {
  ({ pg } = await createAccessDb());
  admin = (await addEmployee(pg, { roles: ["Admin"] })).userId;
  await applyPolicies(pg);
  staff = (await addEmployee(pg, { roles: [] })).userId;
  const acc = await addEmployee(pg, { roles: [] });
  const role = (await q<{ id: string }>(`insert into roles (name) values ('PO Clerk') returning id`))[0].id;
  await q(`insert into role_features (role_id, feature_key) values ($1, 'inventory.purchase_orders')`, [role]);
  await q(`insert into employee_roles (employee_id, role_id) values ($1, $2)`, [acc.accountId, role]);
  poUser = acc.userId;
  await asOwner(pg);
  await pg.exec(migration("google_workspace_archive.sql"));
  await pg.exec(migration("google_workspace_archive.sql")); // safe to run again
}, 120_000);

describe("google_connection", () => {
  it("is a single row, disconnected and with every archive off by default", async () => {
    expect(await q(`select id, status, account_email, encrypted_refresh_token, archive_purchase_orders, archive_invoices, archive_line_sheets from google_connection`)).toEqual([
      { id: 1, status: "disconnected", account_email: null, encrypted_refresh_token: null, archive_purchase_orders: false, archive_invoices: false, archive_line_sheets: false },
    ]);
    expect(await errorOf(`insert into google_connection (id) values (2)`)).toMatch(/one_row|check/);
    expect(await errorOf(`update google_connection set status = 'odd'`)).toMatch(/check/);
    expect(await errorOf(`update google_connection set status = 'connected'`)).toMatch(/check/); // connected needs a token
    expect(await errorOf(`update google_connection set encrypted_refresh_token = 'abc'`)).toMatch(/check/); // token and iv together
  });

  it("only the server writes it or reads the token; admins read the rest", async () => {
    await asService(pg);
    expect(await errorOf(`update google_connection set encrypted_refresh_token = 'Y2lwaGVy', token_iv = 'aXY=', status = 'connected', account_email = 'owner@example.test', granted_scopes = 'https://www.googleapis.com/auth/drive.file'`)).toBe("no error");
    await asUser(pg, admin);
    expect(await q(`select status, account_email from google_connection`)).toEqual([{ status: "connected", account_email: "owner@example.test" }]);
    expect(await errorOf(`select encrypted_refresh_token from google_connection`)).toMatch(/permission denied/);
    expect(await errorOf(`select token_iv from google_connection`)).toMatch(/permission denied/);
    expect(await errorOf(`update google_connection set archive_invoices = true`)).toMatch(/permission denied/);
    await asUser(pg, staff);
    expect(await q(`select status from google_connection`)).toEqual([]);
    await asAnon(pg);
    expect(await errorOf(`select status from google_connection`)).toMatch(/permission denied/);
  });
});

describe("drive_folders", () => {
  it("one row per path; admins read it, only the server writes it", async () => {
    await asService(pg);
    expect(await errorOf(`insert into drive_folders (path_key, folder_id) values ('KCG ERP', 'folder-1')`)).toBe("no error");
    expect(await errorOf(`insert into drive_folders (path_key, folder_id) values ('KCG ERP', 'folder-2')`)).toMatch(/duplicate key|unique/);
    await asUser(pg, admin);
    expect(await q(`select folder_id from drive_folders`)).toEqual([{ folder_id: "folder-1" }]);
    expect(await errorOf(`insert into drive_folders (path_key) values ('x')`)).toMatch(/permission denied/);
    await asUser(pg, staff);
    expect(await q(`select folder_id from drive_folders`)).toEqual([]);
  });
});

describe("document_archives", () => {
  it("one row per document and content; checks the values", async () => {
    await asService(pg);
    await insertArchive("invoice", "inv-1", SHA("a"), 1);
    expect(await errorOf(`insert into document_archives (doc_type, doc_id, doc_number, version, content_sha256, file_name, folder_path) values ('invoice', 'inv-1', 'DOC-1', 2, '${SHA("a")}', 'x.pdf', 'p')`)).toMatch(/duplicate key|unique/);
    await insertArchive("invoice", "inv-1", SHA("b"), 2); // new content: a new version
    await insertArchive("line_sheet", "inv-1", SHA("a"), 1); // another type: fine
    expect(await errorOf(`insert into document_archives (doc_type, doc_id, doc_number, version, content_sha256, file_name, folder_path) values ('memo', 'm', 'M', 1, '${SHA("c")}', 'x.pdf', 'p')`)).toMatch(/check/);
    expect(await errorOf(`insert into document_archives (doc_type, doc_id, doc_number, version, content_sha256, file_name, folder_path) values ('invoice', 'i', 'I', 1, 'nothex', 'x.pdf', 'p')`)).toMatch(/check/);
    expect(await errorOf(`update document_archives set status = 'odd'`)).toMatch(/check/);
    expect((await q<{ attempts: number }>(`select attempts from document_archives limit 1`))[0].attempts).toBe(0);
  });

  it("admins read it; nobody but the server writes it", async () => {
    await asUser(pg, admin);
    expect((await q(`select id from document_archives`)).length).toBe(3);
    expect(await errorOf(`update document_archives set status = 'uploaded'`)).toMatch(/permission denied/);
    for (const u of [poUser, staff]) {
      await asUser(pg, u);
      expect(await q(`select id from document_archives`)).toEqual([]);
    }
  });
});

describe("archive_status_for_document", () => {
  it("returns only the latest status and uploaded_at", async () => {
    await asService(pg);
    await insertArchive("purchase_order", "po-1", SHA("d"), 1, "uploaded");
    await asUser(pg, admin);
    const rows = await q(`select * from archive_status_for_document('purchase_order', 'po-1')`);
    expect(rows.length).toBe(1);
    expect(Object.keys(rows[0]).sort()).toEqual(["status", "uploaded_at"]);
    expect(rows[0].status).toBe("uploaded");
    expect(await q(`select * from archive_status_for_document('invoice', 'inv-1')`)).toEqual([expect.objectContaining({ status: "pending" })]);
    expect(await q(`select * from archive_status_for_document('invoice', 'none')`)).toEqual([]);
    expect(await errorOf(`select * from archive_status_for_document('memo', 'x')`)).not.toBe("no error");
  });

  it("is gated by the feature that can view the document", async () => {
    await asUser(pg, poUser);
    expect((await q(`select status from archive_status_for_document('purchase_order', 'po-1')`))[0]).toEqual({ status: "uploaded" });
    expect(await errorOf(`select * from archive_status_for_document('invoice', 'inv-1')`)).toMatch(/permission|not allowed|denied/i);
    await asUser(pg, staff);
    expect(await errorOf(`select * from archive_status_for_document('purchase_order', 'po-1')`)).toMatch(/permission|not allowed|denied/i);
    await asAnon(pg);
    expect(await errorOf(`select * from archive_status_for_document('purchase_order', 'po-1')`)).toMatch(/permission denied/);
    await asService(pg);
    expect(await errorOf(`select * from archive_status_for_document('purchase_order', 'po-1')`)).toMatch(/permission denied/);
  });
});
