/**
 * Google Workspace (pure, Node crypto only): OAuth PKCE and state helpers,
 * refresh-token encryption (AES-256-GCM), the signed OAuth state cookie,
 * archive file names, Drive folder paths, the content hash used to skip
 * repeats, and versioning. No I/O, no secrets in code: keys come in as
 * arguments (from environment variables).
 */
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

// --- OAuth --------------------------------------------------------------------------------
/**
 * The scopes the ERP asks for: Drive files the ERP creates (nothing else in
 * Drive), and calendars the ERP creates with their events (no other
 * calendar). Asked for together with include_granted_scopes, so adding one
 * is a single Reconnect.
 */
export const GOOGLE_SCOPES = ["https://www.googleapis.com/auth/drive.file", "https://www.googleapis.com/auth/calendar.app.created"] as const;
export const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const GOOGLE_REVOKE_URL = "https://oauth2.googleapis.com/revoke";
export const CALLBACK_PATH = "/api/google/callback";
export const STATE_COOKIE = "kcg_google_oauth";
export const STATE_TTL_MS = 10 * 60 * 1000;

const b64url = (b: Buffer) => b.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
export const randomToken = (bytes = 32) => b64url(randomBytes(bytes));
/** PKCE: a random verifier and its S256 challenge. */
export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = randomToken(32);
  return { verifier, challenge: pkceChallenge(verifier) };
}
export const pkceChallenge = (verifier: string) => b64url(createHash("sha256").update(verifier).digest());

export type GoogleConfig = { clientId: string; clientSecret: string; key: Buffer; redirectUri: string };
export type ConfigResult = { ok: true; config: GoogleConfig } | { ok: false; missing: string[] };

/** 32 bytes from GOOGLE_TOKEN_ENCRYPTION_KEY: base64 (44 characters) or hex (64). Null if it isn't exactly 32 bytes. */
export function parseKey(value: string | undefined): Buffer | null {
  const v = (value ?? "").trim();
  if (!v) return null;
  const buf = /^[0-9a-fA-F]{64}$/.test(v) ? Buffer.from(v, "hex") : Buffer.from(v, "base64");
  return buf.length === 32 ? buf : null;
}

/** The Google settings from the environment, or which ones are missing (never their values). */
export function googleConfigFrom(env: Record<string, string | undefined>, baseUrl: string | null): ConfigResult {
  const missing: string[] = [];
  const clientId = env.GOOGLE_CLIENT_ID?.trim() ?? "";
  const clientSecret = env.GOOGLE_CLIENT_SECRET?.trim() ?? "";
  const key = parseKey(env.GOOGLE_TOKEN_ENCRYPTION_KEY);
  if (!clientId) missing.push("GOOGLE_CLIENT_ID");
  if (!clientSecret) missing.push("GOOGLE_CLIENT_SECRET");
  if (!key) missing.push("GOOGLE_TOKEN_ENCRYPTION_KEY");
  if (!baseUrl) missing.push("ERP_BASE_URL");
  if (missing.length) return { ok: false, missing };
  return { ok: true, config: { clientId, clientSecret, key: key!, redirectUri: `${baseUrl!.replace(/\/+$/, "")}${CALLBACK_PATH}` } };
}

/** The client id, secret and key only (enough to refresh a token); null if any is missing. */
export function tokenConfigFrom(env: Record<string, string | undefined>): GoogleConfig | null {
  const r = googleConfigFrom(env, "https://placeholder.invalid");
  return r.ok ? { ...r.config, redirectUri: "" } : null;
}

export function authorizationUrl(c: Pick<GoogleConfig, "clientId" | "redirectUri">, state: string, challenge: string): string {
  const q = new URLSearchParams({
    client_id: c.clientId,
    redirect_uri: c.redirectUri,
    response_type: "code",
    scope: GOOGLE_SCOPES.join(" "),
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "true",
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
  });
  return `${GOOGLE_AUTH_URL}?${q.toString()}`;
}

// --- Token encryption ---------------------------------------------------------------------
export function encryptToken(plain: string, key: Buffer): { ciphertext: string; iv: string } {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const enc = Buffer.concat([cipher.update(plain, "utf8"), cipher.final(), cipher.getAuthTag()]);
  return { ciphertext: enc.toString("base64"), iv: iv.toString("base64") };
}
/** Throws if the key is wrong or the data was changed. */
export function decryptToken(ciphertext: string, iv: string, key: Buffer): string {
  const data = Buffer.from(ciphertext, "base64");
  if (data.length < 17) throw new Error("Stored token is unreadable.");
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64"));
  decipher.setAuthTag(data.subarray(data.length - 16));
  return Buffer.concat([decipher.update(data.subarray(0, data.length - 16)), decipher.final()]).toString("utf8");
}

// --- Signed state cookie ----------------------------------------------------------------------
export type OAuthState = { state: string; verifier: string; uid: string; exp: number };
const hmacKey = (key: Buffer) => createHash("sha256").update(Buffer.concat([Buffer.from("kcg-oauth-state:"), key])).digest();

/** The state, PKCE verifier and the admin who started, signed so the callback can trust it. */
export function sealState(s: OAuthState, key: Buffer): string {
  const body = b64url(Buffer.from(JSON.stringify(s)));
  const sig = b64url(createHmac("sha256", hmacKey(key)).update(body).digest());
  return `${body}.${sig}`;
}
/** The state if the signature, expiry, state value and user all match; otherwise null. */
export function openState(cookie: string | null | undefined, key: Buffer, expect: { state: string | null; uid: string; now?: number }): OAuthState | null {
  if (!cookie || !expect.state) return null;
  const [body, sig] = cookie.split(".");
  if (!body || !sig) return null;
  const want = Buffer.from(b64url(createHmac("sha256", hmacKey(key)).update(body).digest()));
  const got = Buffer.from(sig);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  let s: OAuthState;
  try {
    s = JSON.parse(Buffer.from(body.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8")) as OAuthState;
  } catch {
    return null;
  }
  const a = Buffer.from(String(s.state));
  const b = Buffer.from(expect.state);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  if (s.uid !== expect.uid) return null;
  if (!(s.exp > (expect.now ?? Date.now()))) return null;
  return s;
}

// --- Archive naming and folders ---------------------------------------------------------------
export type DocType = "purchase_order" | "invoice" | "line_sheet";
export const DOC_TYPES: readonly DocType[] = ["purchase_order", "invoice", "line_sheet"];
export const DOC_LABEL: Record<DocType, string> = { purchase_order: "Purchase Orders", invoice: "Invoices", line_sheet: "Line Sheets" };
export const ROOT_FOLDER = "KCG ERP";

/** Letters, digits, spaces and . _ - only; runs of spaces collapsed. */
export const sanitizeName = (s: string | null | undefined, max = 80) =>
  (s ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^A-Za-z0-9 ._-]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max)
    .trim();

/** Letters and digits only, lower case: "Good News, Natural-Foods" and "good news natural foods" compare equal. */
const comparable = (s: string | null | undefined) => sanitizeName(s, 300).toLowerCase().replace(/[^a-z0-9]/g, "");

/** The label used in place of a document number: line sheets have none (their name is usually the retailer's). */
export const typeLabelFor = (docType: DocType): string | null => (docType === "line_sheet" ? "Line Sheet" : null);

/**
 * "{NUMBER} {short counterparty} {YYYY-MM-DD}[ vN][ regenerated YYYY-MM-DD].pdf".
 * With a type label (line sheets): "{Label} {counterparty} {date}...". A
 * number that is empty, or equals or contains the counterparty's name
 * (any case, punctuation and spacing ignored), is left out, so the name is
 * never repeated.
 */
export function archiveFileName(i: { docNumber: string; counterparty: string | null; date: string; version: number; regeneratedOn?: string | null; typeLabel?: string | null }): string {
  const cp = sanitizeName(i.counterparty, 30);
  let lead = i.typeLabel ? sanitizeName(i.typeLabel, 30) : sanitizeName(i.docNumber, 60);
  if (!i.typeLabel && lead) {
    const n = comparable(lead);
    const c = comparable(i.counterparty);
    if (!n || (c && n.includes(c))) lead = "";
  }
  const parts = [lead, cp, sanitizeName(i.date, 10)].filter(Boolean);
  if (!lead && !cp) parts.unshift("Document");
  let name = parts.join(" ");
  if (i.version > 1) name += ` v${i.version}`;
  if (i.regeneratedOn) name += ` regenerated ${sanitizeName(i.regeneratedOn, 10)}`;
  return `${name}.pdf`;
}

/** The date and "regenerated" date in a stored archive file name (to rebuild it under the current rules), or null. */
export function parseArchiveFileName(name: string): { date: string; regeneratedOn: string | null } | null {
  const m = /^(?:.*? )?(\d{4}-\d{2}-\d{2})(?: v\d+)?(?: regenerated (\d{4}-\d{2}-\d{2}))?\.pdf$/.exec(name);
  return m ? { date: m[1], regeneratedOn: m[2] ?? null } : null;
}

/** The folder names from the top: KCG ERP / {business} / {document type} / {year}. */
export function folderSegments(businessLabel: string, docType: DocType, year: string | number): string[] {
  return [ROOT_FOLDER, sanitizeName(businessLabel, 60) || "Other", DOC_LABEL[docType], String(year)];
}
/** The cache key for each level: "KCG ERP", "KCG ERP/BotanIQals", ... */
export const folderPathKeys = (segments: readonly string[]) => segments.map((_, i) => segments.slice(0, i + 1).join("/"));

// --- Content hash and versions ----------------------------------------------------------------
/**
 * The hash used to recognize the same document: the PDF with its creation
 * and modification dates and file ID blanked out (they change on every
 * render), so a repeat download of unchanged content is skipped. The real
 * bytes are what gets uploaded.
 */
export function contentHash(pdf: Uint8Array): string {
  const text = Buffer.from(pdf).toString("latin1");
  const normalized = text
    .replace(/\(D:[0-9]{14}[^)]*\)/g, "(D:00000000000000)")
    .replace(/\/ID \[<[0-9a-fA-F]+> <[0-9a-fA-F]+>\]/g, "/ID [<0> <0>]");
  return createHash("sha256").update(Buffer.from(normalized, "latin1")).digest("hex");
}
export const md5Hex = (b: Uint8Array) => createHash("md5").update(b).digest("hex");

export type ExistingVersion = { content_sha256: string; version: number; status: string };
/** Already archived with this content (skip), or the version number this content gets. */
export function versionFor(existing: readonly ExistingVersion[], sha: string): { duplicate: ExistingVersion | null; version: number } {
  const same = existing.find((e) => e.content_sha256 === sha) ?? null;
  if (same) return { duplicate: same, version: same.version };
  return { duplicate: null, version: existing.reduce((m, e) => Math.max(m, e.version), 0) + 1 };
}

/** A short error safe to store and log: no email addresses or tokens, at most 300 characters. */
export function safeError(e: unknown): string {
  return String(e instanceof Error ? e.message : e)
    .replace(/[^\s@]+@[^\s@]+/g, "<address>")
    .replace(/\b(ya29\.[\w.-]+|1\/\/[\w.-]+)\b/g, "<token>")
    .replace(/\s+/g, " ")
    .slice(0, 300);
}

/** "YYYY-MM-DD" in New York for a timestamp, or the date part of a date string. */
export function nyDateKey(v: string | Date): string {
  if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(v));
}
