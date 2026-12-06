/**
 * Error reference codes and the browser-error log line (pure). Server errors
 * use the first 8 characters of Next's digest (already in the server log);
 * browser errors get a random 8-character code, sent once to
 * /api/client-errors, which writes one sanitized log line.
 */
export const CODE_RE = /^[A-Za-z0-9]{8}$/;

export function codeFromDigest(digest: string | null | undefined): string | null {
  const d = String(digest ?? "").replace(/[^A-Za-z0-9]/g, "");
  return d.length >= 8 ? d.slice(0, 8).toUpperCase() : null;
}

export function randomCode(rand: () => number = Math.random): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let s = "";
  for (let i = 0; i < 8; i++) s += chars[Math.floor(rand() * chars.length) % chars.length];
  return s;
}

/** The page path only: no query string, no hash, at most 120 characters. */
export function cleanPath(path: string): string {
  return String(path ?? "")
    .split(/[?#]/)[0]
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .slice(0, 120);
}

/** Removes emails, 4+ digit runs, key/JWT-like tokens, query strings and control characters (no log injection). */
export function sanitizeMessage(message: string): string {
  return String(message ?? "")
    .replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ")
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[email]")
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)?/g, "[token]")
    .replace(/\b(?:sk|pk|rk|shpat|shpca|shpss|ghp|xox[abp])[-_][A-Za-z0-9_-]{8,}\b/gi, "[token]")
    .replace(/\b[A-Za-z0-9_-]{32,}\b/g, "[token]")
    .replace(/\?[^\s]*/g, "")
    .replace(/\d{4,}/g, "[n]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);
}

export type ClientErrorBody = { code: string; path: string; message: string };

/** Exactly { code, path, message } with the right shapes, or null. */
export function parseClientError(raw: unknown): ClientErrorBody | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const keys = Object.keys(raw).sort();
  if (keys.join(",") !== "code,message,path") return null;
  const { code, path, message } = raw as Record<string, unknown>;
  if (typeof code !== "string" || !CODE_RE.test(code)) return null;
  if (typeof path !== "string" || path.length > 120 || !path.startsWith("/") || /[?#]/.test(path)) return null;
  if (typeof message !== "string" || message.length > 200) return null;
  return { code, path, message };
}

/** One line; the path is sanitized too (record ids, long numbers and emails removed). */
export const logLine = (b: ClientErrorBody) => `client-error code=${b.code} path=${sanitizeMessage(cleanPath(b.path)).replace(/\s+/g, "")} message=${sanitizeMessage(b.message)}`;
