/**
 * Document emails (pure): the placeholders each document type offers, the
 * default templates, filling placeholders (unknown or empty ones stay
 * visible and are listed), address and length rules, which hidden copies
 * (BCC) may go out, the HTML and text versions, the attachment name and
 * mapping Resend errors to short codes. No I/O; safe in the browser (the
 * attachment name, which uses the archive helpers, is in attachment.ts).
 */
import { formatLongDate } from "@/lib/retail/format";

export const EMAIL_DOC_TYPES = ["invoice", "purchase_order", "line_sheet"] as const;
export type EmailDocType = (typeof EMAIL_DOC_TYPES)[number];
export const isEmailDocType = (v: unknown): v is EmailDocType => typeof v === "string" && (EMAIL_DOC_TYPES as readonly string[]).includes(v);
export const EMAIL_DOC_LABEL: Record<EmailDocType, string> = { invoice: "Invoice", purchase_order: "Purchase order", line_sheet: "Line sheet" };

/** The permission (role_features only accepts dotted keys). */
export const SEND_PERMISSION = "documents.send_emails" as const;

// --- Limits ---------------------------------------------------------------------------------
export const SUBJECT_MAX = 200;
export const BODY_MAX = 10_000;
export const BCC_MAX = 5;
/** To, CC and BCC together. */
export const RECIPIENTS_MAX = 10;
export const ADDRESS_MAX = 254;
/** Resend allows 40 MB per email after base64 (about a third larger), so stay well under. */
export const ATTACHMENT_MAX_BYTES = 25 * 1024 * 1024;
export const SENDS_PER_USER_PER_HOUR = 30;
export const SENDS_PER_DOCUMENT_PER_DAY = 10;

export const BCC_HELP =
  "These people receive a hidden copy of every email sent for this document type. Use it for the person responsible, for example an alias for the person who handles these documents.";
export const NO_SENDER_MESSAGE = "Add a sender address in Business Profiles";
export const SENDER_NOT_VERIFIED_MESSAGE = "That sender address's domain isn't verified in Resend. Ask an admin to check it.";

// --- Placeholders ---------------------------------------------------------------------------
export type Placeholder = { key: string; label: string; sample: string };

const COMMON: Placeholder[] = [
  { key: "business_name", label: "Business name", sample: "Example Goods Co." },
  { key: "sender_phone", label: "Business phone", sample: "(555) 010-0142" },
  { key: "sender_website", label: "Business website", sample: "https://www.example.test" },
];
const NUMBER: Placeholder = { key: "document_number", label: "Document number", sample: "INV-2027-0007" };

/** Every placeholder, by document type, in the order the editor shows them. Line sheets have no number, so {document_number} isn't offered there. */
export const PLACEHOLDERS: Record<EmailDocType, Placeholder[]> = {
  invoice: [
    ...COMMON,
    NUMBER,
    { key: "contact_name", label: "Contact name", sample: "Alex Sample" },
    { key: "company_name", label: "Retailer name", sample: "Sample Corner Market" },
    { key: "invoice_total", label: "Invoice total", sample: "$1,248.50" },
    { key: "due_date", label: "Due date", sample: "January 5, 2027" },
    { key: "payment_instructions", label: "Payment instructions", sample: "Pay by check or bank transfer; details are on the invoice." },
  ],
  purchase_order: [
    ...COMMON,
    { ...NUMBER, sample: "PO-2027-0003" },
    { key: "vendor_name", label: "Vendor name", sample: "Sample Supply Co." },
    { key: "po_total", label: "PO total", sample: "$3,410.00" },
    { key: "expected_delivery_date", label: "Expected delivery date", sample: "January 19, 2027" },
  ],
  line_sheet: [
    ...COMMON,
    { key: "retailer_name", label: "Retailer name", sample: "Sample Corner Market" },
    { key: "line_sheet_date", label: "Line sheet date", sample: "January 5, 2027" },
    { key: "terms", label: "Terms", sample: "Net 30" },
  ],
};

export const placeholderKeys = (docType: EmailDocType) => PLACEHOLDERS[docType].map((p) => p.key);
export const sampleValues = (docType: EmailDocType): Record<string, string> => Object.fromEntries(PLACEHOLDERS[docType].map((p) => [p.key, p.sample]));
export const token = (key: string) => `{${key}}`;

// --- Defaults -------------------------------------------------------------------------------
export type TemplateText = { subject: string; body: string };
export const DEFAULT_TEMPLATES: Record<EmailDocType, TemplateText> = {
  invoice: {
    subject: "Invoice {document_number} from {business_name}",
    body: "Hi {contact_name},\n\nPlease find attached invoice {document_number} for {invoice_total}, due {due_date}.\n\nThank you for your business. Reply to this email with any questions.",
  },
  purchase_order: {
    subject: "Purchase order {document_number} from {business_name}",
    body: "Hello {vendor_name},\n\nPlease find attached purchase order {document_number} for {po_total}. We would like it delivered by {expected_delivery_date}.\n\nPlease reply to confirm you received it, and let us know if anything needs to change.",
  },
  line_sheet: {
    subject: "{business_name} line sheet for {retailer_name}",
    body: "Hi {retailer_name} team,\n\nAttached is our current line sheet, with prices as of {line_sheet_date}.\n\nReply to this email to place an order or with any questions.",
  },
};

const TOKEN_RE = /\{([a-zA-Z0-9_]+)\}/g;

/** Placeholder names used in a text that this document type doesn't offer (flagged in the editor). */
export function unknownPlaceholders(text: string, docType: EmailDocType): string[] {
  const known = new Set(placeholderKeys(docType));
  const out: string[] = [];
  for (const m of text.matchAll(TOKEN_RE)) if (!known.has(m[1]) && !out.includes(m[1])) out.push(m[1]);
  return out;
}

export type Segment = { text: string; kind: "plain" | "filled" | "unresolved"; key?: string };

/** The text split into plain parts, filled placeholders and unresolved ones (unknown, or known but with no value: they stay visible). */
export function segments(text: string, values: Record<string, string | null | undefined>, docType: EmailDocType): Segment[] {
  const known = new Set(placeholderKeys(docType));
  const out: Segment[] = [];
  let last = 0;
  for (const m of text.matchAll(TOKEN_RE)) {
    const at = m.index ?? 0;
    if (at > last) out.push({ text: text.slice(last, at), kind: "plain" });
    const v = known.has(m[1]) ? (values[m[1]] ?? "").trim() : "";
    out.push(v ? { text: v, kind: "filled", key: m[1] } : { text: m[0], kind: "unresolved", key: m[1] });
    last = at + m[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last), kind: "plain" });
  return out;
}

/** Fills the placeholders; unresolved ones stay as written and are listed (each once, in order). */
export function fillPlaceholders(text: string, values: Record<string, string | null | undefined>, docType: EmailDocType): { text: string; unresolved: string[] } {
  const segs = segments(text, values, docType);
  const unresolved: string[] = [];
  for (const s of segs) if (s.kind === "unresolved" && s.key && !unresolved.includes(s.key)) unresolved.push(s.key);
  return { text: segs.map((s) => s.text).join(""), unresolved };
}

/** Placeholders still written as {name} in an already filled text (what the dialog highlights after edits). */
export function unresolvedIn(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(TOKEN_RE)) if (!out.includes(m[1])) out.push(m[1]);
  return out;
}

// --- Addresses and text ---------------------------------------------------------------------
export const EMAIL_RE = /^[^@\s<>"(),;:[\]\\]+@[^@\s<>"(),;:[\]\\]+\.[^@\s<>"(),;:[\]\\]+$/;
/** Line breaks and control characters removed (no header injection), trimmed. */
export const cleanLine = (v: string) => v.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
export const cleanAddress = (v: string) => v.replace(/[\u0000-\u001f\u007f\s]+/g, "").trim();
export const isValidAddress = (v: string) => v.length > 0 && v.length <= ADDRESS_MAX && EMAIL_RE.test(v);
const lower = (v: string) => v.toLowerCase();

/** Several addresses typed in one field (commas, semicolons, spaces or new lines between them). */
export function parseAddresses(input: string | readonly string[] | null | undefined): string[] {
  const parts = Array.isArray(input) ? input.flatMap((x) => String(x).split(/[,;\s]+/)) : String(input ?? "").split(/[,;\s]+/);
  const out: string[] = [];
  for (const p of parts) {
    const a = cleanAddress(p);
    if (a && !out.some((x) => lower(x) === lower(a))) out.push(a);
  }
  return out;
}

/** The copy addresses an admin saves: up to 5 valid, unique addresses. */
export function validateBccList(list: readonly string[]): { list: string[]; error: string | null } {
  const clean = parseAddresses(list);
  const bad = clean.find((a) => !isValidAddress(a));
  if (bad) return { list: clean, error: `${bad} isn't a valid email address.` };
  if (clean.length > BCC_MAX) return { list: clean, error: `Add at most ${BCC_MAX} copy addresses.` };
  return { list: clean, error: null };
}

export type TemplateDraft = { subject: string; body: string; bcc_addresses: string[] };
export type TemplateErrors = Partial<Record<"subject" | "body" | "bcc_addresses", string>>;
export function validateTemplate(d: TemplateDraft): { value: TemplateDraft; errors: TemplateErrors } {
  const errors: TemplateErrors = {};
  const subject = cleanLine(d.subject ?? "");
  const body = String(d.body ?? "").replace(/\r\n?/g, "\n").trim();
  if (!subject) errors.subject = "Enter a subject.";
  else if (subject.length > SUBJECT_MAX) errors.subject = `Keep the subject to ${SUBJECT_MAX} characters.`;
  if (!body) errors.body = "Enter a message.";
  else if (body.length > BODY_MAX) errors.body = `Keep the message to ${BODY_MAX.toLocaleString("en-US")} characters.`;
  const bcc = validateBccList(d.bcc_addresses ?? []);
  if (bcc.error) errors.bcc_addresses = bcc.error;
  return { value: { subject, body, bcc_addresses: bcc.list }, errors };
}

/** The hidden copies that go out: the ones still ticked, and only from the saved template's list. */
export function selectBcc(templateBcc: readonly string[], requested: readonly string[]): { bcc: string[]; notAllowed: string[] } {
  const allowed = new Map(templateBcc.map((a) => [lower(a), a]));
  const bcc: string[] = [];
  const notAllowed: string[] = [];
  for (const r of parseAddresses(requested)) {
    const hit = allowed.get(lower(r));
    if (hit) {
      if (!bcc.includes(hit)) bcc.push(hit);
    } else notAllowed.push(r);
  }
  return { bcc, notAllowed };
}

export type SendDraft = { to: string[]; cc: string[]; bcc: string[]; subject: string; body: string };
export type SendErrors = Partial<Record<"to" | "cc" | "bcc" | "subject" | "body" | "recipients", string>>;

/** Checks one email before it goes out (the server runs this again on what it received). */
export function validateSend(d: { to: string | readonly string[]; cc: string | readonly string[]; bcc: readonly string[]; subject: string; body: string }, templateBcc: readonly string[]): { value: SendDraft; errors: SendErrors } {
  const errors: SendErrors = {};
  const to = parseAddresses(d.to);
  const cc = parseAddresses(d.cc).filter((a) => !to.some((t) => lower(t) === lower(a)));
  const { bcc, notAllowed } = selectBcc(templateBcc, d.bcc);
  const subject = cleanLine(d.subject ?? "");
  const body = String(d.body ?? "").replace(/\r\n?/g, "\n").trim();
  const badTo = to.find((a) => !isValidAddress(a));
  const badCc = cc.find((a) => !isValidAddress(a));
  if (!to.length) errors.to = "Add at least one recipient.";
  else if (badTo) errors.to = `${badTo} isn't a valid email address.`;
  if (badCc) errors.cc = `${badCc} isn't a valid email address.`;
  if (notAllowed.length) errors.bcc = "Hidden copies can only go to the addresses saved in Business Profiles.";
  if (to.length + cc.length + bcc.length > RECIPIENTS_MAX) errors.recipients = `Send to at most ${RECIPIENTS_MAX} addresses in all (To, CC and hidden copies).`;
  if (!subject) errors.subject = "Enter a subject.";
  else if (subject.length > SUBJECT_MAX) errors.subject = `Keep the subject to ${SUBJECT_MAX} characters.`;
  if (!body) errors.body = "Enter a message.";
  else if (body.length > BODY_MAX) errors.body = `Keep the message to ${BODY_MAX.toLocaleString("en-US")} characters.`;
  return { value: { to, cc, bcc, subject, body }, errors };
}

// --- Rendering ------------------------------------------------------------------------------
export const escapeHtml = (v: string) => v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

export type Signature = { business_name: string; phone: string | null; website: string | null };
export const signatureLines = (s: Signature) => [s.business_name, s.phone, s.website].map((v) => cleanLine(v ?? "")).filter(Boolean);

/** Paragraphs: blank lines split them; single line breaks stay inside one. */
export const paragraphs = (body: string) =>
  body
    .replace(/\r\n?/g, "\n")
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);

export function renderText(body: string, sig: Signature): string {
  return `${paragraphs(body).join("\n\n")}\n\n--\n${signatureLines(sig).join("\n")}\n`;
}

/** Minimal single column HTML: escaped text only, no remote images, no links added, no tracking. */
export function renderHtml(body: string, sig: Signature): string {
  const ps = paragraphs(body)
    .map((p) => `<p style="margin:0 0 16px 0">${escapeHtml(p).replace(/\n/g, "<br>")}</p>`)
    .join("");
  const sg = signatureLines(sig).map(escapeHtml).join("<br>");
  return (
    `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head>` +
    `<body style="margin:0;padding:0;background:#ffffff">` +
    `<div style="max-width:600px;margin:0 auto;padding:24px 16px;font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;color:#1f2937">` +
    ps +
    `<div style="margin-top:24px;padding-top:12px;border-top:1px solid #e5e7eb;font-size:13px;color:#374151">${sg}</div>` +
    `</div></body></html>`
  );
}

/** "Business name <address>" with quotes and line breaks kept out of the name. */
export function fromHeader(name: string, address: string): string {
  const n = cleanLine(name.replace(/["<>\\]/g, ""));
  return n ? `${n} <${cleanAddress(address)}>` : cleanAddress(address);
}

/** "January 5, 2027" for a moment, in New York. */
export function longNyDate(iso: string | Date): string {
  const key = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
  return formatLongDate(key);
}

export const formatBytes = (n: number) => (n >= 1024 * 1024 ? `${(n / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

// --- Resend errors --------------------------------------------------------------------------
/** A short code for the log (never the message, which can hold addresses). */
export function errorCodeOf(err: { name?: string | null; message?: string | null; statusCode?: number | null } | null | undefined): string {
  const name = String(err?.name ?? "").toLowerCase();
  const msg = String(err?.message ?? "");
  if (/domain.*(not verified|isn't verified|is not verified)|verify a domain|not.*own.*domain/i.test(msg) || name === "invalid_from_address") return "sender_not_verified";
  if (["invalid_api_key", "restricted_api_key", "missing_api_key"].includes(name) || err?.statusCode === 401) return "sender_not_verified";
  if (name === "rate_limit_exceeded" || err?.statusCode === 429) return "resend_rate_limited";
  const code = name.replace(/[^a-z_]/g, "").slice(0, 40);
  return code || "send_failed";
}
