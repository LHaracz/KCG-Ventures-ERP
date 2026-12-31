/**
 * The Drive archive (server, service role). archiveDocument saves an issued
 * PDF: skipped when Google isn't connected or that document type is off,
 * skipped when the same content is already archived, otherwise queued
 * (the exact bytes, in a private bucket) and uploaded to
 * KCG ERP / {business} / {type} / {year}. Never throws; one log line on
 * failure, without personal data. Retries come from the daily cron and the
 * Retry button. "Archive existing documents" regenerates past documents.
 */
import { after } from "next/server";
import { BUSINESS_LABEL, isBusinessKey } from "@/lib/businessProfiles/profile";
import { baseUrlFrom } from "@/lib/teamAlerts/teamAlerts";
import { getAccessToken, loadConnection, type ConnectionRow } from "./connection";
import { ensureFolderPath, uploadPdf } from "./drive";
import {
  DOC_TYPES,
  archiveFileName,
  typeLabelFor,
  contentHash,
  folderSegments,
  nyDateKey,
  safeError,
  tokenConfigFrom,
  versionFor,
  type DocType,
  type ExistingVersion,
  type GoogleConfig,
} from "./pure";
import type { PurchaseOrderWithLines } from "@/lib/purchaseOrders";
import type { InvoiceWithLines } from "@/lib/retail/types";
import type { LineSheetWithLines } from "@/lib/retail/lineSheets";

/* eslint-disable @typescript-eslint/no-explicit-any -- Supabase client */
type Db = any;

export const MAX_RETRY_ATTEMPTS = 10;
export const QUEUE_BUCKET = "drive-archive-queue";

export type ArchiveDoc = {
  docType: DocType;
  docId: string;
  docNumber: string;
  companyProfileId: string | null;
  counterparty: string | null;
  /** The document's own date (YYYY-MM-DD, New York). */
  docDate: string;
  pdf: Uint8Array;
  /** Set by "Archive existing documents": the file name says it was regenerated on this date. */
  regeneratedOn?: string | null;
};
export type ArchiveOutcome = "off" | "not_connected" | "not_configured" | "duplicate" | "uploaded" | "failed" | "error";

export type ArchiveRow = {
  id: string;
  doc_type: DocType;
  doc_id: string;
  doc_number: string;
  business_key: string | null;
  version: number;
  content_sha256: string;
  file_name: string;
  folder_path: string;
  status: "pending" | "uploaded" | "failed";
  attempts: number;
  last_error: string | null;
  created_at: string;
  uploaded_at: string | null;
  drive_file_id: string | null;
  drive_web_link: string | null;
};

// --- The queue of PDFs waiting for Drive (private storage; replaceable in tests) ---------------
export type QueueStore = {
  put(path: string, bytes: Uint8Array): Promise<void>;
  get(path: string): Promise<Uint8Array | null>;
  remove(path: string): Promise<void>;
};
function storageQueue(db: Db): QueueStore {
  const bucket = () => db.storage.from(QUEUE_BUCKET);
  return {
    async put(path, bytes) {
      const { error } = await bucket().upload(path, Buffer.from(bytes), { contentType: "application/pdf", upsert: true });
      if (error) throw new Error(`Could not queue the PDF: ${error.message}`);
    },
    async get(path) {
      const { data, error } = await bucket().download(path);
      if (error || !data) return null;
      return new Uint8Array(await (data as Blob).arrayBuffer());
    },
    async remove(path) {
      await bucket().remove([path]);
    },
  };
}
let queueFor: (db: Db) => QueueStore = storageQueue;
/** Tests: replace the queue storage. */
export function setArchiveQueueForTests(fn: ((db: Db) => QueueStore) | null) {
  queueFor = fn ?? storageQueue;
}
const queuePath = (rowId: string) => `${rowId}.pdf`;

let configFor: () => GoogleConfig | null = () => tokenConfigFrom(process.env);
/** Tests: the Google client settings. */
export function setArchiveConfigForTests(fn: (() => GoogleConfig | null) | null) {
  configFor = fn ?? (() => tokenConfigFrom(process.env));
}

const logLine = (where: string, e: unknown) => console.error(`[drive-archive] ${where}: ${safeError(e)}`);

export const toggleOn = (c: Pick<ConnectionRow, "archive_purchase_orders" | "archive_invoices" | "archive_line_sheets"> | null, t: DocType) =>
  !!c && (t === "purchase_order" ? c.archive_purchase_orders : t === "invoice" ? c.archive_invoices : c.archive_line_sheets);

/** The business a document belongs to: its Business Profile (by the linked purchase order profile), else the profile's own name. */
async function businessFor(db: Db, companyProfileId: string | null): Promise<{ key: string | null; label: string }> {
  if (companyProfileId) {
    const { data: bp } = await db.from("business_profiles").select("business_key").eq("company_profile_id", companyProfileId).maybeSingle();
    const key: unknown = bp?.business_key;
    if (isBusinessKey(key)) return { key, label: BUSINESS_LABEL[key] };
    const { data: cp } = await db.from("company_profiles").select("display_name").eq("id", companyProfileId).maybeSingle();
    if (cp?.display_name) return { key: null, label: String(cp.display_name) };
  }
  return { key: null, label: "Other" };
}

/** Uploads a queued row's bytes; records the result. Returns "uploaded" or "failed". */
async function uploadRow(db: Db, config: GoogleConfig, row: ArchiveRow, bytes: Uint8Array): Promise<"uploaded" | "failed" | "not_connected"> {
  const token = await getAccessToken(db, config);
  if (!token) {
    await db.from("document_archives").update({ last_error: "Google isn't connected." }).eq("id", row.id);
    return "not_connected";
  }
  try {
    const parentId = await ensureFolderPath(db, token, row.folder_path.split("/"));
    const up = await uploadPdf(token, { name: row.file_name, parentId, bytes, appProperties: { docType: row.doc_type, docId: row.doc_id, version: String(row.version) } });
    await db
      .from("document_archives")
      .update({ status: "uploaded", drive_file_id: up.id, drive_web_link: up.webViewLink, uploaded_at: new Date().toISOString(), attempts: row.attempts + 1, last_error: null })
      .eq("id", row.id);
    try {
      await queueFor(db).remove(queuePath(row.id));
    } catch {
      // Leftover queue file: harmless.
    }
    return "uploaded";
  } catch (e) {
    const err = safeError(e);
    logLine(`upload ${row.doc_type}`, err);
    await db.from("document_archives").update({ status: "failed", attempts: row.attempts + 1, last_error: err }).eq("id", row.id);
    return "failed";
  }
}

/** Archives an issued PDF. Never throws. */
export async function archiveDocument(db: Db, doc: ArchiveDoc): Promise<ArchiveOutcome> {
  try {
    const conn = await loadConnection(db);
    if (!toggleOn(conn, doc.docType)) return "off";
    if (conn?.status !== "connected") return "not_connected";
    const config = configFor();
    if (!config) return "not_configured";

    const sha = contentHash(doc.pdf);
    const { data: existing, error } = await db
      .from("document_archives")
      .select("id, doc_type, doc_id, doc_number, business_key, version, content_sha256, file_name, folder_path, status, attempts, last_error, created_at, uploaded_at, drive_file_id, drive_web_link")
      .eq("doc_type", doc.docType)
      .eq("doc_id", doc.docId);
    if (error) throw new Error(`Could not read the archive: ${error.message}`);
    const rows = (existing ?? []) as ArchiveRow[];
    const { duplicate, version } = versionFor(rows as ExistingVersion[], sha);
    if (duplicate?.status === "uploaded") return "duplicate";

    let row: ArchiveRow;
    if (duplicate) {
      row = duplicate as unknown as ArchiveRow; // the same content queued before: try it again with these bytes
    } else {
      const biz = await businessFor(db, doc.companyProfileId);
      const segments = folderSegments(biz.label, doc.docType, doc.docDate.slice(0, 4));
      const file_name = archiveFileName({ docNumber: doc.docNumber, counterparty: doc.counterparty, date: doc.docDate, version, regeneratedOn: doc.regeneratedOn ?? null, typeLabel: typeLabelFor(doc.docType) });
      const { data: inserted, error: insErr } = await db
        .from("document_archives")
        .insert({
          doc_type: doc.docType,
          doc_id: doc.docId,
          doc_number: doc.docNumber.slice(0, 120),
          business_key: biz.key,
          version,
          content_sha256: sha,
          file_name,
          folder_path: segments.join("/"),
          status: "pending",
        })
        .select("*")
        .single();
      if (insErr) {
        if (/duplicate key|document_archives_one_per_content|23505/.test(`${insErr.message} ${insErr.code ?? ""}`)) return "duplicate"; // another request got there first
        throw new Error(`Could not record the archive: ${insErr.message}`);
      }
      row = inserted as ArchiveRow;
    }
    await queueFor(db).put(queuePath(row.id), doc.pdf);
    const r = await uploadRow(db, config, row, doc.pdf);
    return r === "not_connected" ? "not_connected" : r;
  } catch (e) {
    logLine(`archive ${doc.docType}`, e);
    return "error";
  }
}

/** Runs after the response when possible (Vercel keeps the function alive), else in the background. Never throws. */
export function scheduleArchive(task: () => Promise<unknown>): void {
  const run = () => {
    try {
      return task().catch((e) => logLine("scheduled", e));
    } catch (e) {
      logLine("scheduled", e); // a task that throws before it starts still never reaches the document action
      return Promise.resolve();
    }
  };
  try {
    after(run);
  } catch {
    void run(); // outside a request (tests, scripts)
  }
}

// --- Hooks for the three documents ------------------------------------------------------------
export const archivePurchaseOrder = (db: Db, po: PurchaseOrderWithLines, pdf: Uint8Array) =>
  archiveDocument(db, { docType: "purchase_order", docId: po.id, docNumber: po.po_number, companyProfileId: po.company_profile_id, counterparty: po.vendor_name, docDate: nyDateKey(po.order_date), pdf });
export const archiveInvoice = (db: Db, inv: InvoiceWithLines, pdf: Uint8Array) =>
  archiveDocument(db, {
    docType: "invoice",
    docId: inv.id,
    docNumber: inv.invoice_number,
    companyProfileId: inv.company_profile_id,
    counterparty: inv.retailer_snapshot?.name ?? null,
    docDate: nyDateKey(inv.invoice_date),
    pdf,
  });
export const archiveLineSheet = (db: Db, sheet: LineSheetWithLines, retailerName: string | null, pdf: Uint8Array) =>
  archiveDocument(db, {
    docType: "line_sheet",
    docId: sheet.id,
    docNumber: sheet.name,
    companyProfileId: sheet.company_profile_id,
    counterparty: retailerName ?? sheet.prepared_for ?? null,
    docDate: nyDateKey(sheet.prices_saved_at ?? sheet.created_at),
    pdf,
  });

// --- Retries ---------------------------------------------------------------------------------------
export type RetryResult = { tried: number; uploaded: number; failed: number; skipped: number };

/** Pending and failed rows (fewer than 10 attempts), oldest first; or one row by id. */
export async function retryArchives(db: Db, opts: { limit?: number; id?: string } = {}): Promise<RetryResult> {
  const out: RetryResult = { tried: 0, uploaded: 0, failed: 0, skipped: 0 };
  const conn = await loadConnection(db);
  const config = configFor();
  if (!conn || conn.status !== "connected" || !config) return out;
  let query = db.from("document_archives").select("*").in("status", ["pending", "failed"]).lt("attempts", MAX_RETRY_ATTEMPTS).order("created_at", { ascending: true });
  query = opts.id ? query.eq("id", opts.id) : query.limit(opts.limit ?? 25);
  const { data, error } = await query;
  if (error) throw new Error(`Could not read the archive: ${error.message}`);
  for (const row of (data ?? []) as ArchiveRow[]) {
    if (!toggleOn(conn, row.doc_type)) {
      out.skipped++;
      continue;
    }
    out.tried++;
    const bytes = await queueFor(db)
      .get(queuePath(row.id))
      .catch(() => null);
    if (!bytes) {
      await db
        .from("document_archives")
        .update({ status: "failed", attempts: MAX_RETRY_ATTEMPTS, last_error: "The PDF is no longer queued. Use Archive existing documents to regenerate it." })
        .eq("id", row.id);
      out.failed++;
      continue;
    }
    const r = await uploadRow(db, config, row, bytes);
    if (r === "uploaded") out.uploaded++;
    else out.failed++;
  }
  return out;
}

// --- Page summary ------------------------------------------------------------------------------
export type ArchiveSummary = {
  counts: { uploaded: number; pending: number; failed: number };
  lastUploadAt: string | null;
  failures: Array<Pick<ArchiveRow, "id" | "doc_type" | "doc_number" | "version" | "attempts" | "last_error" | "created_at">>;
};
export async function archiveSummary(db: Db): Promise<ArchiveSummary> {
  const counts = { uploaded: 0, pending: 0, failed: 0 };
  for (const s of ["uploaded", "pending", "failed"] as const) {
    const { count } = await db.from("document_archives").select("id", { count: "exact", head: true }).eq("status", s);
    counts[s] = count ?? 0;
  }
  const { data: last } = await db.from("document_archives").select("uploaded_at").eq("status", "uploaded").order("uploaded_at", { ascending: false }).limit(1);
  const { data: failures } = await db
    .from("document_archives")
    .select("id, doc_type, doc_number, version, attempts, last_error, created_at")
    .eq("status", "failed")
    .order("created_at", { ascending: false })
    .limit(50);
  return { counts, lastUploadAt: last?.[0]?.uploaded_at ?? null, failures: failures ?? [] };
}

// --- Archive existing documents ----------------------------------------------------------------
export const BACKFILL_CHUNK = 10;
type Pending = { docType: DocType; id: string };

/** Past documents of the turned-on types that have never been archived (any version or status). */
export async function unarchivedDocuments(db: Db): Promise<{ byType: Record<DocType, number>; items: Pending[] }> {
  const conn = await loadConnection(db);
  const byType = { purchase_order: 0, invoice: 0, line_sheet: 0 } as Record<DocType, number>;
  const items: Pending[] = [];
  const tables: Record<DocType, { table: string; filter?: (q: any) => any }> = {
    purchase_order: { table: "purchase_orders" },
    invoice: { table: "invoices", filter: (q) => q.is("deleted_at", null) },
    line_sheet: { table: "line_sheets", filter: (q) => q.is("deleted_at", null) },
  };
  for (const t of DOC_TYPES) {
    if (!toggleOn(conn, t)) continue;
    let q = db.from(tables[t].table).select("id, created_at").order("created_at", { ascending: true });
    if (tables[t].filter) q = tables[t].filter!(q);
    const { data, error } = await q;
    if (error) throw new Error(`Could not list ${t} documents: ${error.message}`);
    const { data: done } = await db.from("document_archives").select("doc_id").eq("doc_type", t);
    const archived = new Set(((done ?? []) as Array<{ doc_id: string }>).map((d) => d.doc_id));
    for (const d of (data ?? []) as Array<{ id: string }>) {
      if (archived.has(d.id)) continue;
      items.push({ docType: t, id: d.id });
      byType[t]++;
    }
  }
  return { byType, items };
}

export type Regenerators = {
  purchase_order: (id: string) => Promise<ArchiveDoc | null>;
  invoice: (id: string) => Promise<ArchiveDoc | null>;
  line_sheet: (id: string) => Promise<ArchiveDoc | null>;
};

/** One chunk (about 10): regenerate each with today's business profile and archive it. */
export async function backfillChunk(db: Db, regen: Regenerators, today: string, size = BACKFILL_CHUNK): Promise<{ processed: number; uploaded: number; failed: number; remaining: number }> {
  const { items } = await unarchivedDocuments(db);
  const chunk = items.slice(0, size);
  let uploaded = 0;
  let failed = 0;
  for (const it of chunk) {
    let outcome: ArchiveOutcome = "error";
    try {
      const doc = await regen[it.docType](it.id);
      outcome = doc ? await archiveDocument(db, { ...doc, regeneratedOn: today }) : "error";
    } catch (e) {
      logLine(`backfill ${it.docType}`, e);
    }
    if (outcome === "uploaded" || outcome === "duplicate") uploaded++;
    else failed++;
  }
  // A document that couldn't be regenerated has no archive row and stays in the list; the page stops when a chunk makes no progress.
  const left = (await unarchivedDocuments(db)).items.length;
  return { processed: chunk.length, uploaded, failed, remaining: left };
}

export const redirectBase = () => baseUrlFrom(process.env);
