/**
 * Large Ad Library files in Google Drive (pure, safe in the browser): which
 * store a file goes to, what Drive accepts, Range parsing for the file
 * route, and the download name. Files at or under DRIVE_THRESHOLD_BYTES keep
 * the existing Supabase flow unchanged.
 */
import { UPLOAD_MIME, type FileKind } from "./fileKinds";
import { assetExtension, safeDownloadName } from "./assetNames";

const MB = 1024 * 1024;
/** Above this a file goes to Drive (kept under Supabase's 50 MB global limit on the Free plan). */
export const DRIVE_THRESHOLD_BYTES = 45 * MB;
/** The largest file the Ad Library takes into Drive. */
export const DRIVE_MAX_BYTES = 1024 * MB;
/** Browser upload chunks: a multiple of 256 KB, as Drive's resumable upload requires. */
export const DRIVE_UPLOAD_CHUNK_BYTES = 8 * MB;
/** The file route answers each Range request with at most this much (the browser asks for the next piece). */
export const RANGE_CHUNK_BYTES = 8 * MB;
/** Over this, a full download through the ERP may stop on slow connections (one streamed response, 300 s limit). */
export const LARGE_DOWNLOAD_BYTES = 250 * MB;
export const DRIVE_FOLDER = (year: string | number) => ["KCG ERP", "Marketing", "Ad Library", String(year)];
export const UNAVAILABLE_MESSAGE = "Original file unavailable: ask an admin to reconnect Google.";

/** What goes to Drive: the kinds already allowed above 45 MB (MP4, MOV, GIF). Photos, HEIC and PDF keep their 25 MB limit. */
export const DRIVE_KINDS: readonly FileKind[] = ["mp4", "mov", "gif"];
export const DRIVE_MIME = Object.fromEntries(Object.entries(UPLOAD_MIME).filter(([, v]) => DRIVE_KINDS.includes(v.kind))) as Record<string, { kind: FileKind; extension: string }>;

export type StoreRoute = { store: "supabase" } | { store: "drive" } | { error: string };

/**
 * Where a checked file goes: MP4, MOV and GIF above 45 MB go to Drive (up
 * to 1 GB); everything else takes the existing flow, with its existing
 * limits and messages, unchanged.
 */
export function routeFor(kind: FileKind, size: number): StoreRoute {
  if (!DRIVE_KINDS.includes(kind) || !(size > DRIVE_THRESHOLD_BYTES)) return { store: "supabase" };
  if (size > DRIVE_MAX_BYTES) return { error: "Videos and GIFs can be up to 1 GB. Paste a link for larger files." };
  return { store: "drive" };
}

/** Server check for a Drive upload request: an allowed type, over the threshold and within the maximum. */
export function driveUploadError(mime: unknown, size: unknown): string | null {
  if (typeof mime !== "string" || !DRIVE_MIME[mime]) return "Only MP4, MOV and GIF files over 45 MB are stored in Drive.";
  const n = Number(size);
  if (!Number.isInteger(n) || n <= 0) return "The file size is missing.";
  if (n <= DRIVE_THRESHOLD_BYTES) return "Files up to 45 MB use the regular upload.";
  if (n > DRIVE_MAX_BYTES) return "Videos and GIFs can be up to 1 GB.";
  return null;
}

// --- Range --------------------------------------------------------------------------------------
export type ByteRange = { start: number; end: number };
/**
 * One byte range from a Range header for a file of `size` bytes: "bytes=a-b",
 * "bytes=a-" or "bytes=-n" (the last n). null when there's no header (the
 * whole file); "invalid" for anything unsatisfiable or with several ranges.
 * The result is capped at RANGE_CHUNK_BYTES (a shorter 206 is valid HTTP).
 */
export function parseRange(header: string | null | undefined, size: number, cap = RANGE_CHUNK_BYTES): ByteRange | null | "invalid" {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (m[1] === "" && m[2] === "") || size <= 0) return "invalid";
  let start: number;
  let end: number;
  if (m[1] === "") {
    const n = Number(m[2]);
    if (n === 0) return "invalid";
    start = Math.max(0, size - n);
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= size || end < start) return "invalid";
  return { start, end: Math.min(end, start + cap - 1) };
}
/** The Range header sent to Drive for this piece (passthrough of the clamped range). */
export const driveRangeHeader = (r: ByteRange) => `bytes=${r.start}-${r.end}`;
export const contentRange = (r: ByteRange, size: number) => `bytes ${r.start}-${r.end}/${size}`;

/** "{asset title}.{ext}" for Content-Disposition, plus an ASCII fallback. */
export function downloadNames(title: string, mime: string | null): { utf8: string; ascii: string } {
  const ext = DRIVE_MIME[mime ?? ""]?.extension ?? assetExtension(null, mime);
  const utf8 = safeDownloadName(title, ext);
  const ascii = utf8.normalize("NFKD").replace(/[^\x20-\x7e]/g, "").replace(/["\\]/g, "") || `asset.${ext}`;
  return { utf8, ascii };
}
export const contentDisposition = (title: string, mime: string | null, attachment: boolean) => {
  const n = downloadNames(title, mime);
  return `${attachment ? "attachment" : "inline"}; filename="${n.ascii}"; filename*=UTF-8''${encodeURIComponent(n.utf8)}`;
};
