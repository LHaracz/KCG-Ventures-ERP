/**
 * Document emails (server): who may send, the document and its business's
 * sender, the saved template (or the default), preparing the dialog and
 * sending through Resend with the regenerated PDF attached. Reads and writes
 * with the service role after the caller's access is checked here; nothing
 * about the business, sender or hidden copies is taken from the browser.
 * Never changes a document or its status, and never touches the Drive
 * archive.
 */
import { createHash } from "node:crypto";
import { Resend } from "resend";
import { hasFeature } from "@/lib/access/catalog";
import type { Access } from "@/lib/access/access";
import { BUSINESS_LABEL, documentEmail, isBusinessKey, type BusinessKey, type DocumentKind } from "@/lib/businessProfiles/profile";
import { documentProfilesFor } from "@/lib/businessProfiles/server";
import { nyDateKey } from "@/lib/google/pure";
import { formatLongDate, formatMoney } from "@/lib/retail/format";
import {
  ATTACHMENT_MAX_BYTES,
  DEFAULT_TEMPLATES,
  EMAIL_DOC_LABEL,
  NO_SENDER_MESSAGE,
  SENDER_NOT_VERIFIED_MESSAGE,
  SENDS_PER_DOCUMENT_PER_DAY,
  SENDS_PER_USER_PER_HOUR,
  SEND_PERMISSION,
  errorCodeOf,
  fillPlaceholders,
  fromHeader,
  isEmailDocType,
  renderHtml,
  renderText,
  signatureLines,
  validateSend,
  type EmailDocType,
  type SendErrors,
} from "./pure";
import { attachmentName } from "./attachment";

/* eslint-disable @typescript-eslint/no-explicit-any -- Supabase client */
type Db = any;

// --- Access ---------------------------------------------------------------------------------
/** Who can view each document type today: purchase orders need Purchase Orders; invoices and line sheets are admin only. */
export function canViewDocType(access: Access | null, docType: EmailDocType): boolean {
  if (!access?.active) return false;
  return docType === "purchase_order" ? hasFeature(access, "inventory.purchase_orders") : access.isAdmin;
}
/** Sending needs the permission (admins always have it) and access to view the document type. */
export const canSendDocType = (access: Access | null, docType: EmailDocType) => !!access?.active && hasFeature(access, SEND_PERMISSION) && canViewDocType(access, docType);

// --- The document ---------------------------------------------------------------------------
export type LoadedDocument = {
  docType: EmailDocType;
  docId: string;
  /** Shown in the log ("INV-…", "PO-…", a line sheet's name). */
  docNumber: string;
  companyProfileId: string | null;
  counterparty: string | null;
  /** New York date key, as in the archive file name. */
  docDate: string;
  deleted: boolean;
  /** Stored recipient addresses, if any. */
  defaultTo: string[];
  values: Record<string, string | null | undefined>;
  render: () => Promise<Uint8Array>;
};
export type DocumentLoader = (db: Db, docType: EmailDocType, docId: string, request: Request) => Promise<LoadedDocument | null>;

const nonEmpty = (...v: Array<string | null | undefined>) => v.map((x) => (x ?? "").trim()).filter(Boolean);
const toBytes = (b: unknown): Uint8Array => (b instanceof Uint8Array ? b : new Uint8Array(b as ArrayBuffer));

const defaultLoader: DocumentLoader = async (db, docType, docId, request) => {
  if (docType === "purchase_order") {
    const { fetchPurchaseOrderWithLines } = await import("@/lib/purchaseOrders");
    const { renderPurchaseOrderPdf } = await import("@/lib/pdf/renderPurchaseOrderPdf");
    const po = await fetchPurchaseOrderWithLines(db, docId);
    if (!po) return null;
    return {
      docType,
      docId: po.id,
      docNumber: po.po_number,
      companyProfileId: po.company_profile_id,
      counterparty: po.vendor_name,
      docDate: nyDateKey(po.order_date),
      deleted: !!po.deleted_at,
      defaultTo: nonEmpty(po.vendor_email),
      values: { document_number: po.po_number, vendor_name: po.vendor_name, po_total: formatMoney(po.total), expected_delivery_date: formatLongDate(po.needed_by_date) || null },
      render: async () => toBytes(await renderPurchaseOrderPdf(po)),
    };
  }
  if (docType === "invoice") {
    const { getInvoice } = await import("@/lib/retail/service");
    const { renderInvoicePdf } = await import("@/lib/retail/renderInvoicePdf");
    let inv;
    try {
      inv = await getInvoice(db, docId);
    } catch {
      return null;
    }
    let to = nonEmpty(inv.retailer_snapshot?.contact_email);
    if (!to.length && inv.retailer_id) {
      const { data } = await db.from("retailers").select("contact_email").eq("id", inv.retailer_id).maybeSingle();
      to = nonEmpty(data?.contact_email);
    }
    return {
      docType,
      docId: inv.id,
      docNumber: inv.invoice_number,
      companyProfileId: inv.company_profile_id,
      counterparty: inv.retailer_snapshot?.name ?? null,
      docDate: nyDateKey(inv.invoice_date),
      deleted: !!inv.deleted_at,
      defaultTo: to,
      values: {
        document_number: inv.invoice_number,
        contact_name: inv.retailer_snapshot?.contact_name ?? null,
        company_name: inv.retailer_snapshot?.name ?? null,
        invoice_total: formatMoney(inv.total),
        due_date: formatLongDate(inv.due_date) || null,
        payment_instructions: inv.company_snapshot?.payment_instructions ?? null,
      },
      render: async () => toBytes(await renderInvoicePdf(inv)),
    };
  }
  const { getLineSheet, renderLineSheetPdf } = await import("@/lib/retail/lineSheetService");
  let sheet;
  try {
    sheet = await getLineSheet(db, docId);
  } catch {
    return null;
  }
  const { data: retailer } = sheet.retailer_id ? await db.from("retailers").select("name, contact_email").eq("id", sheet.retailer_id).maybeSingle() : { data: null };
  const retailerName: string | null = retailer?.name ?? null;
  const dateKey = nyDateKey(sheet.prices_saved_at ?? sheet.created_at);
  return {
    docType,
    docId: sheet.id,
    docNumber: sheet.name,
    companyProfileId: sheet.company_profile_id,
    counterparty: retailerName ?? sheet.prepared_for ?? null,
    docDate: dateKey,
    deleted: !!sheet.deleted_at,
    defaultTo: nonEmpty(retailer?.contact_email),
    values: { retailer_name: retailerName ?? sheet.prepared_for ?? null, line_sheet_date: formatLongDate(dateKey) || null, terms: sheet.payment_terms_text },
    render: async () => toBytes(await renderLineSheetPdf(db, sheet, { retailerName, profiles: () => documentProfilesFor(request) })),
  };
};
let loader: DocumentLoader = defaultLoader;
/** Tests: stand-in documents (no PDF rendering). */
export function setDocumentLoaderForTests(fn: DocumentLoader | null) {
  loader = fn ?? defaultLoader;
}

// --- Sender and template --------------------------------------------------------------------
export type Sender = { businessKey: BusinessKey; name: string; address: string | null; phone: string | null; website: string | null };

/** The business that issues the document (by its company profile) and that type's sender address. */
export async function senderFor(db: Db, companyProfileId: string | null, docType: EmailDocType): Promise<Sender | null> {
  if (!companyProfileId) return null;
  const { data, error } = await db
    .from("business_profiles")
    .select("business_key, brand_name, phone, website, email, invoice_email, purchase_order_email, line_sheet_email")
    .eq("company_profile_id", companyProfileId)
    .limit(1);
  if (error) throw new Error(`Couldn't read the business profile (${error.message}).`);
  const row = (data ?? [])[0];
  if (!row || !isBusinessKey(row.business_key)) return null;
  return {
    businessKey: row.business_key,
    name: (row.brand_name ?? "").trim() || BUSINESS_LABEL[row.business_key as BusinessKey],
    address: documentEmail(row, docType as DocumentKind),
    phone: row.phone ?? null,
    website: row.website ?? null,
  };
}

export type StoredTemplate = { subject: string; body: string; bcc_addresses: string[]; saved: boolean; updated_at: string | null };

/** The saved template, or the default (whose hidden copy starts as that type's sender address). */
export async function templateFor(db: Db, businessKey: BusinessKey, docType: EmailDocType, senderAddress: string | null): Promise<StoredTemplate> {
  const { data, error } = await db.from("document_email_templates").select("subject, body, bcc_addresses, updated_at").eq("business_key", businessKey).eq("doc_type", docType).maybeSingle();
  if (error) throw new Error(`Couldn't read the email template (${error.message}).`);
  if (data) return { subject: data.subject, body: data.body, bcc_addresses: [...(data.bcc_addresses ?? [])], saved: true, updated_at: data.updated_at ?? null };
  return { ...DEFAULT_TEMPLATES[docType], bcc_addresses: senderAddress ? [senderAddress] : [], saved: false, updated_at: null };
}

export type LastEmailed = { sent_at: string; sender_name: string; first_recipient: string | null } | null;
async function lastEmailed(db: Db, docType: EmailDocType, docId: string): Promise<LastEmailed> {
  const { data } = await db.from("document_email_log").select("sent_at, sent_by, to_addresses").eq("doc_type", docType).eq("doc_id", docId).eq("status", "sent").order("sent_at", { ascending: false }).limit(1);
  const row = (data ?? [])[0];
  if (!row) return null;
  const names = await namesOf(db, [row.sent_by]);
  return { sent_at: new Date(row.sent_at).toISOString(), sender_name: names.get(row.sent_by) ?? "A team member", first_recipient: row.to_addresses?.[0] ?? null };
}

export async function namesOf(db: Db, ids: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const unique = [...new Set(ids.filter(Boolean))];
  if (!unique.length) return out;
  const { data } = await db.from("employee_accounts").select("id, first_name, last_name").in("id", unique);
  for (const r of data ?? []) {
    const n = [r.first_name, r.last_name].map((x: string | null) => (x ?? "").trim()).filter(Boolean).join(" ");
    if (n) out.set(r.id, n);
  }
  return out;
}

// --- Errors ---------------------------------------------------------------------------------
export class DocumentEmailError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
    readonly errors?: SendErrors,
  ) {
    super(message);
    this.name = "DocumentEmailError";
  }
}
const fail = (message: string, status: number, code: string, errors?: SendErrors) => new DocumentEmailError(message, status, code, errors);

async function documentFor(db: Db, access: Access | null, docType: EmailDocType, docId: string, request: Request) {
  if (!canSendDocType(access, docType)) throw fail("You don't have access to email this document.", 403, "forbidden");
  const doc = await loader(db, docType, docId, request);
  if (!doc) throw fail(`That ${EMAIL_DOC_LABEL[docType].toLowerCase()} doesn't exist.`, 404, "not_found");
  if (doc.deleted) throw fail(`This ${EMAIL_DOC_LABEL[docType].toLowerCase()} is deleted, so it can't be emailed.`, 409, "deleted");
  const sender = await senderFor(db, doc.companyProfileId, docType);
  return { doc, sender };
}

const valuesFor = (doc: LoadedDocument, sender: Sender | null) => ({ business_name: sender?.name ?? null, sender_phone: sender?.phone ?? null, sender_website: sender?.website ?? null, ...doc.values });

// --- Prepare (the dialog) -------------------------------------------------------------------
export type PreparedEmail = {
  from: string | null;
  sender: { name: string; address: string } | null;
  to: string[];
  bcc: string[];
  subject: string;
  body: string;
  unresolved: string[];
  attachment: { name: string; size: number; tooLarge: boolean };
  /** The signature appended to every email (business name, phone, website). */
  signature: string[];
  last: LastEmailed;
};

export async function prepareDocumentEmail(db: Db, access: Access | null, docType: EmailDocType, docId: string, request: Request): Promise<PreparedEmail> {
  const { doc, sender } = await documentFor(db, access, docType, docId, request);
  const last = await lastEmailed(db, docType, doc.docId);
  const name = attachmentName(docType, doc.docNumber, doc.counterparty, doc.docDate);
  if (!sender?.address) {
    return { from: null, sender: null, to: doc.defaultTo, bcc: [], subject: "", body: "", unresolved: [], attachment: { name, size: 0, tooLarge: false }, signature: [], last };
  }
  const tpl = await templateFor(db, sender.businessKey, docType, sender.address);
  const values = valuesFor(doc, sender);
  const subject = fillPlaceholders(tpl.subject, values, docType);
  const body = fillPlaceholders(tpl.body, values, docType);
  const pdf = await doc.render();
  return {
    from: fromHeader(sender.name, sender.address),
    sender: { name: sender.name, address: sender.address },
    to: doc.defaultTo,
    bcc: tpl.bcc_addresses,
    subject: subject.text,
    body: body.text,
    unresolved: [...new Set([...subject.unresolved, ...body.unresolved])],
    attachment: { name, size: pdf.byteLength, tooLarge: pdf.byteLength > ATTACHMENT_MAX_BYTES },
    signature: signatureLines({ business_name: sender.name, phone: sender.phone, website: sender.website }),
    last,
  };
}

/** Only whether the document's business has a sender address (the button, before the dialog; no PDF). */
export async function senderStatus(db: Db, access: Access | null, docType: EmailDocType, docId: string, request: Request): Promise<{ sender: { name: string; address: string } | null }> {
  const { sender } = await documentFor(db, access, docType, docId, request);
  return { sender: sender?.address ? { name: sender.name, address: sender.address } : null };
}

// --- Send -----------------------------------------------------------------------------------
export type ResendPayload = {
  from: string;
  to: string[];
  cc?: string[];
  bcc?: string[];
  replyTo: string;
  subject: string;
  html: string;
  text: string;
  attachments: Array<{ filename: string; content: Buffer; contentType: string }>;
};
export type ResendResult = { id: string | null; error: { name?: string; message?: string; statusCode?: number | null } | null };
export type DocumentSender = (payload: ResendPayload, idempotencyKey: string) => Promise<ResendResult>;

const defaultSender: DocumentSender = async (payload, idempotencyKey) => {
  const key = process.env.RESEND_API_KEY;
  if (!key) return { id: null, error: { name: "missing_api_key", message: "RESEND_API_KEY is not set" } };
  try {
    const { data, error } = await new Resend(key).emails.send(payload, { idempotencyKey });
    if (error) return { id: null, error: { name: error.name, message: error.message, statusCode: (error as { statusCode?: number | null }).statusCode ?? null } };
    return { id: data?.id ?? null, error: null };
  } catch (e) {
    return { id: null, error: { name: "network_error", message: e instanceof Error ? e.message : String(e) } };
  }
};
let sender: DocumentSender = defaultSender;
/** Tests: a stand-in for Resend. */
export function setDocumentSenderForTests(fn: DocumentSender | null) {
  sender = fn ?? defaultSender;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export type SendRequest = { doc_type: unknown; doc_id: unknown; idempotency_key: unknown; to: unknown; cc: unknown; bcc: unknown; subject: unknown; body: unknown; send_again?: unknown };
export type SendResult = { ok: true; to: string; sent_at: string; duplicate: boolean };

const strList = (v: unknown): string[] => (Array.isArray(v) ? v.map((x) => String(x ?? "")) : typeof v === "string" ? [v] : []);

export async function sendDocumentEmail(db: Db, access: Access | null, input: SendRequest, request: Request, now: Date = new Date()): Promise<SendResult> {
  const docType = input.doc_type;
  if (!isEmailDocType(docType)) throw fail("Unknown document type.", 400, "bad_request");
  const docId = typeof input.doc_id === "string" ? input.doc_id.trim() : "";
  const key = typeof input.idempotency_key === "string" ? input.idempotency_key.trim() : "";
  if (!docId || docId.length > 100) throw fail("Missing the document.", 400, "bad_request");
  if (!UUID_RE.test(key)) throw fail("Missing the send key. Close the dialog and open it again.", 400, "bad_request");
  if (!access?.accountId || !canSendDocType(access, docType)) throw fail("You don't have access to email this document.", 403, "forbidden");

  // A repeated press of Send (same dialog) never sends twice.
  const existing = await db.from("document_email_log").select("id, status, sent_by, to_addresses, sent_at").eq("id", key).maybeSingle();
  if (existing.data) return duplicateOf(existing.data, access.accountId);

  const { doc, sender: from } = await documentFor(db, access, docType, docId, request);
  if (!from?.address) throw fail(NO_SENDER_MESSAGE + ".", 409, "no_sender");
  const tpl = await templateFor(db, from.businessKey, docType, from.address);
  const { value, errors } = validateSend(
    { to: strList(input.to), cc: strList(input.cc), bcc: strList(input.bcc), subject: String(input.subject ?? ""), body: String(input.body ?? "") },
    tpl.bcc_addresses,
  );
  if (Object.keys(errors).length) throw fail(Object.values(errors)[0]!, 400, "invalid", errors);

  const last = await lastEmailed(db, docType, doc.docId);
  if (last && input.send_again !== true) throw fail("This document was already emailed. Tick Send again to send it once more.", 409, "already_sent");

  // Caps: 30 an hour per person, 10 a day per document (attempts in progress or sent).
  const hourAgo = new Date(now.getTime() - 3600_000).toISOString();
  const dayAgo = new Date(now.getTime() - 24 * 3600_000).toISOString();
  const mine = await db.from("document_email_log").select("id").eq("sent_by", access.accountId).in("status", ["sending", "sent"]).gte("created_at", hourAgo).limit(SENDS_PER_USER_PER_HOUR + 1);
  if ((mine.data ?? []).length >= SENDS_PER_USER_PER_HOUR) throw fail(`You've sent ${SENDS_PER_USER_PER_HOUR} document emails in the last hour. Try again later.`, 429, "rate_limited_user");
  const perDoc = await db.from("document_email_log").select("id").eq("doc_type", docType).eq("doc_id", doc.docId).in("status", ["sending", "sent"]).gte("created_at", dayAgo).limit(SENDS_PER_DOCUMENT_PER_DAY + 1);
  if ((perDoc.data ?? []).length >= SENDS_PER_DOCUMENT_PER_DAY) throw fail(`This document was emailed ${SENDS_PER_DOCUMENT_PER_DAY} times in the last day. Try again tomorrow.`, 429, "rate_limited_document");

  const pdf = await doc.render();
  if (pdf.byteLength > ATTACHMENT_MAX_BYTES) throw fail("The PDF is too large to attach (over 25 MB).", 413, "attachment_too_large");
  const filename = attachmentName(docType, doc.docNumber, doc.counterparty, doc.docDate);
  const sig = { business_name: from.name, phone: from.phone, website: from.website };
  const text = renderText(value.body, sig);

  const inserted = await db.from("document_email_log").insert({
    id: key,
    doc_type: docType,
    doc_id: doc.docId,
    doc_number: doc.docNumber,
    business_key: from.businessKey,
    sent_by: access.accountId,
    status: "sending",
    from_address: from.address,
    reply_to: from.address,
    to_addresses: value.to,
    cc_addresses: value.cc,
    bcc_addresses: value.bcc,
    subject: value.subject,
    body_text: text,
    attachment_name: filename,
    attachment_sha256: createHash("sha256").update(pdf).digest("hex"),
  });
  if (inserted.error) {
    // Lost a race with the same key: report that attempt instead of sending again.
    const again = await db.from("document_email_log").select("id, status, sent_by, to_addresses, sent_at").eq("id", key).maybeSingle();
    if (again.data) return duplicateOf(again.data, access.accountId);
    throw new Error(`Couldn't record the email (${inserted.error.message}).`);
  }

  const result = await sender(
    {
      from: fromHeader(from.name, from.address),
      to: value.to,
      ...(value.cc.length ? { cc: value.cc } : {}),
      ...(value.bcc.length ? { bcc: value.bcc } : {}),
      replyTo: from.address,
      subject: value.subject,
      html: renderHtml(value.body, sig),
      text,
      attachments: [{ filename, content: Buffer.from(pdf), contentType: "application/pdf" }],
    },
    key,
  );
  if (result.error || !result.id) {
    const code = result.error ? errorCodeOf(result.error) : "send_failed";
    await db.from("document_email_log").update({ status: "failed", error_code: code }).eq("id", key);
    if (code === "sender_not_verified") throw fail(SENDER_NOT_VERIFIED_MESSAGE, 502, code);
    if (code === "resend_rate_limited") throw fail("The email service is busy. Wait a minute and try again.", 502, code);
    throw fail("The email couldn't be sent. Your changes are kept; try again.", 502, code);
  }
  const sentAt = new Date().toISOString();
  await db.from("document_email_log").update({ status: "sent", resend_message_id: result.id, sent_at: sentAt }).eq("id", key);
  return { ok: true, to: value.to[0], sent_at: sentAt, duplicate: false };
}

function duplicateOf(row: { status: string; sent_by: string; to_addresses: string[] | null; sent_at: string | null }, accountId: string): SendResult {
  if (row.sent_by !== accountId) throw fail("That send key was already used. Close the dialog and open it again.", 409, "key_used");
  if (row.status === "sent") return { ok: true, to: row.to_addresses?.[0] ?? "", sent_at: new Date(row.sent_at ?? Date.now()).toISOString(), duplicate: true };
  if (row.status === "sending") throw fail("This email is already being sent.", 409, "in_progress");
  throw fail("That attempt failed. Press Send to try again.", 409, "retry_new_key");
}

// --- Admin: templates and log ---------------------------------------------------------------
export type LogRow = { id: string; created_at: string; doc_type: EmailDocType; doc_number: string | null; sender_name: string; recipients: string[]; hidden_copies: number; status: "sending" | "sent" | "failed"; error_code: string | null };

export async function recentLog(db: Db, limit = 50): Promise<LogRow[]> {
  const { data, error } = await db
    .from("document_email_log")
    .select("id, created_at, doc_type, doc_number, sent_by, to_addresses, cc_addresses, bcc_addresses, status, error_code")
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) throw new Error(`Couldn't load the email log (${error.message}).`);
  const rows = data ?? [];
  const names = await namesOf(db, rows.map((r: { sent_by: string }) => r.sent_by));
  return rows.map((r: Record<string, any>) => ({
    id: r.id,
    created_at: new Date(r.created_at).toISOString(),
    doc_type: r.doc_type,
    doc_number: r.doc_number ?? null,
    sender_name: names.get(r.sent_by) ?? "A team member",
    recipients: [...(r.to_addresses ?? []), ...(r.cc_addresses ?? [])],
    hidden_copies: (r.bcc_addresses ?? []).length,
    status: r.status,
    error_code: r.error_code ?? null,
  }));
}
