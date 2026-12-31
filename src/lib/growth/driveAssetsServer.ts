/**
 * Large Ad Library files in Google Drive (server, service role).
 *
 *   createDriveUploadSession  validates the file, creates a Drive resumable
 *       upload session (with the site's origin, so the browser can upload to
 *       Google directly), a signed upload URL for the poster JPG in storage,
 *       and a signed ticket that ties the upload to this person and file.
 *   completeDriveUpload       checks Drive's metadata against the ticket (made
 *       by this app's session, same size, type, md5 and folder) and saves the
 *       asset with the existing naming rules; anything wrong goes to the trash.
 *   driveFileResponse         streams the original from Drive with Range
 *       support (206 pieces of at most 8 MB), never a Drive link.
 *   trashDriveAssetFile       moves an app-created file to the Drive trash.
 * Tokens stay on the server.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { gfetch } from "@/lib/google/api";
import { getAccessToken, loadConnection } from "@/lib/google/connection";
import { ensureFolderPath, trashFile } from "@/lib/google/drive";
import { safeError, sanitizeName, tokenConfigFrom, type GoogleConfig } from "@/lib/google/pure";
import { assetNameError } from "./assetNames";
import { PREVIEW_MAX_BYTES, isJpegBytes } from "./fileKinds";
import { GrowthError, idOrThrow } from "./errors";
import { ASSET_COLUMNS, MARKETING_BUCKET, assetFields, readObjectHead, setAssetTags, signUpload, type Asset } from "./marketingService";
import { DRIVE_FOLDER, DRIVE_MIME, UNAVAILABLE_MESSAGE, contentDisposition, contentRange, driveRangeHeader, driveUploadError, parseRange } from "./driveAssets";
import type { Db } from "./routeHelpers";

const DRIVE = "https://www.googleapis.com/drive/v3/files";
const UPLOAD = "https://www.googleapis.com/upload/drive/v3/files";
const TICKET_TTL_MS = 24 * 60 * 60 * 1000; // a resumable session lasts about a week; a day is plenty here
export const APP_MARK = "erpAdAsset";

let configFor: () => GoogleConfig | null = () => tokenConfigFrom(process.env);
/** Tests: the Google client settings. */
export function setDriveAssetsConfigForTests(fn: (() => GoogleConfig | null) | null) {
  configFor = fn ?? (() => tokenConfigFrom(process.env));
}

export class DriveUnavailableError extends GrowthError {
  constructor() {
    super(UNAVAILABLE_MESSAGE, 503);
  }
}
async function tokenOrThrow(db: Db): Promise<{ token: string; config: GoogleConfig }> {
  const config = configFor();
  if (!config) throw new DriveUnavailableError();
  const conn = await loadConnection(db).catch(() => null);
  if (conn?.status !== "connected") throw new DriveUnavailableError();
  const token = await getAccessToken(db, config).catch(() => null);
  if (!token) throw new DriveUnavailableError();
  return { token, config };
}

// --- The ticket (signed, so the browser can't change what the server agreed to) -------------------
export type Ticket = { nonce: string; mime: string; size: number; folder: string; poster: string | null; uid: string; exp: number };
const b64u = (b: Buffer) => b.toString("base64url");
export function sealTicket(t: Ticket, key: Buffer): string {
  const body = b64u(Buffer.from(JSON.stringify(t)));
  return `${body}.${b64u(createHmac("sha256", key).update(`ad-asset:${body}`).digest())}`;
}
export function openTicket(raw: unknown, key: Buffer, uid: string, now = Date.now()): Ticket | null {
  if (typeof raw !== "string" || raw.length > 4000) return null;
  const [body, sig] = raw.split(".");
  if (!body || !sig) return null;
  const want = createHmac("sha256", key).update(`ad-asset:${body}`).digest();
  const got = Buffer.from(sig, "base64url");
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  try {
    const t = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as Ticket;
    if (t.uid !== uid || typeof t.exp !== "number" || t.exp < now) return null;
    return t;
  } catch {
    return null;
  }
}

// --- 1) Start ------------------------------------------------------------------------------------
export async function createDriveUploadSession(db: Db, input: Record<string, unknown>, ctx: { origin: string; uid: string }) {
  const title = typeof input.title === "string" ? input.title.trim() : "";
  const nameErr = assetNameError(title);
  if (nameErr) throw new GrowthError(nameErr, 400, { title: nameErr });
  const mime = input.mime_type;
  const size = Number(input.size_bytes);
  const err = driveUploadError(mime, size);
  if (err) throw new GrowthError(err, 400);
  const posterSize = input.poster_size_bytes === undefined || input.poster_size_bytes === null ? null : Number(input.poster_size_bytes);
  if (posterSize !== null && (!Number.isFinite(posterSize) || posterSize <= 0 || posterSize > PREVIEW_MAX_BYTES)) throw new GrowthError("The preview image is too large.", 400);

  const { token, config } = await tokenOrThrow(db);
  const year = new Date().getUTCFullYear();
  const folder = await ensureFolderPath(db, token, DRIVE_FOLDER(year));
  const nonce = b64u(randomBytes(18));
  const type = DRIVE_MIME[mime as string];
  const fileName = `${sanitizeName(title, 120) || "Asset"}.${type.extension}`;
  const res = await gfetch(`${UPLOAD}?uploadType=resumable&fields=id,size,mimeType,md5Checksum`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json; charset=UTF-8",
      "X-Upload-Content-Type": mime as string,
      "X-Upload-Content-Length": String(size),
      // Lets the browser PUT the bytes to the session URL from this site (CORS).
      Origin: ctx.origin,
    },
    body: JSON.stringify({ name: fileName, parents: [folder], mimeType: mime, appProperties: { [APP_MARK]: nonce } }),
  });
  if (!res.ok) throw new GrowthError(`Google Drive refused the upload (${res.status}). Try again.`, 502);
  const sessionUrl = res.headers.get("location");
  if (!sessionUrl) throw new GrowthError("Google Drive didn't start the upload. Try again.", 502);
  let poster: { path: string; token: string; signedUrl: string | null } | null = null;
  if (posterSize !== null) poster = await signUpload(db, `assets/${new Date().toISOString().slice(0, 7)}/drive-${nonce}.poster.jpg`);
  const ticket = sealTicket({ nonce, mime: mime as string, size, folder, poster: poster?.path ?? null, uid: ctx.uid, exp: Date.now() + TICKET_TTL_MS }, config.key);
  return { session_url: sessionUrl, ticket, poster };
}

// --- 2) Finish -------------------------------------------------------------------------------------
type DriveMeta = { id: string; name?: string; size?: string; mimeType?: string; md5Checksum?: string; parents?: string[]; appProperties?: Record<string, string>; trashed?: boolean };
async function driveMeta(token: string, fileId: string): Promise<DriveMeta | null> {
  const res = await gfetch(`${DRIVE}/${encodeURIComponent(fileId)}?fields=id,name,size,mimeType,md5Checksum,parents,appProperties,trashed`, { headers: { Authorization: `Bearer ${token}` } });
  if (res.status === 404) return null;
  if (!res.ok) throw new GrowthError(`Google Drive answered ${res.status}. Try again.`, 502);
  return (await res.json()) as DriveMeta;
}
const isAppFile = (m: DriveMeta | null) => !!m?.appProperties?.[APP_MARK];

export async function completeDriveUpload(db: Db, input: Record<string, unknown>, ctx: { uid: string; actor: string | null }): Promise<Asset> {
  const { token, config } = await tokenOrThrow(db);
  const t = openTicket(input.ticket, config.key, ctx.uid);
  if (!t) throw new GrowthError("This upload can't be finished (it expired or belongs to someone else). Upload the file again.", 400);
  const fileId = typeof input.drive_file_id === "string" && /^[A-Za-z0-9_-]{10,200}$/.test(input.drive_file_id) ? input.drive_file_id : null;
  if (!fileId) throw new GrowthError("Unknown upload.", 400);
  const md5 = typeof input.md5 === "string" ? input.md5.toLowerCase() : "";

  const meta = await driveMeta(token, fileId);
  const reject = async (message: string): Promise<never> => {
    // Only a file this app created goes to the trash; anything else is left alone.
    if (isAppFile(meta)) await trashFile(token, fileId).catch(() => undefined);
    if (t.poster) {
      try {
        await db.storage.from(MARKETING_BUCKET).remove([t.poster]);
      } catch {
        // a leftover poster is harmless
      }
    }
    throw new GrowthError(message, 400);
  };
  if (!meta || meta.trashed) return reject("The upload wasn't found in Google Drive. Try again.");
  if (meta.appProperties?.[APP_MARK] !== t.nonce) return reject("This file wasn't uploaded by the ERP for this upload.");
  if (!(meta.parents ?? []).includes(t.folder)) return reject("The file isn't in the Ad Library folder.");
  if (Number(meta.size) !== t.size) return reject("The uploaded file's size doesn't match. Upload it again.");
  if (meta.mimeType !== t.mime) return reject("The uploaded file's type doesn't match.");
  if (!/^[0-9a-f]{32}$/.test(md5) || (meta.md5Checksum ?? "").toLowerCase() !== md5) return reject("The uploaded file's checksum doesn't match. Upload it again.");

  let posterPath: string | null = null;
  if (t.poster && input.poster_uploaded === true) {
    const h = await readObjectHead(db, t.poster).catch(() => null);
    if (!h || !isJpegBytes(h.head) || h.size <= 0 || h.size > PREVIEW_MAX_BYTES) return reject("The preview image is missing or not valid. Try again.");
    posterPath = t.poster;
  }
  let v: Awaited<ReturnType<typeof assetFields>>;
  try {
    v = await assetFields(db, input);
  } catch (e) {
    return reject(e instanceof Error ? e.message : "Check the asset's details.");
  }
  const num = (x: unknown, max: number) => {
    const n = Number(x);
    return x === null || x === undefined || x === "" || !Number.isFinite(n) || n < 0 || n > max ? null : n;
  };
  const width = num(input.width, 100000);
  const height = num(input.height, 100000);
  const duration = num(input.duration_seconds, 86400);
  const { data, error } = await db
    .from("marketing_assets")
    .insert({
      ...v.row,
      source: "upload",
      storage_provider: "drive",
      file_path: null,
      drive_file_id: fileId,
      drive_md5: md5,
      mime_type: t.mime,
      size_bytes: t.size,
      poster_path: posterPath,
      preview_path: null,
      width: width === null ? null : Math.round(width),
      height: height === null ? null : Math.round(height),
      duration_seconds: duration === null ? null : Math.round(duration * 100) / 100,
      created_by_name: ctx.actor,
    })
    .select(ASSET_COLUMNS)
    .single();
  if (error) return reject(/duplicate|unique/i.test(error.message) ? "This file is already saved." : "Could not save the asset.");
  await setAssetTags(db, data.id, v.productIds, v.ingredientIds);
  return data as Asset;
}

// --- 3) Serve ------------------------------------------------------------------------------------
type Row = { id: string; title: string; mime_type: string | null; size_bytes: number | null; storage_provider: string | null; drive_file_id: string | null; source: string };
async function driveAsset(db: Db, id: unknown): Promise<Row> {
  const aid = idOrThrow(id, "asset");
  const { data } = await db.from("marketing_assets").select("id, title, mime_type, size_bytes, storage_provider, drive_file_id, source").eq("id", aid).maybeSingle();
  const a = data as Row | null;
  if (!a || a.source !== "upload" || a.storage_provider !== "drive" || !a.drive_file_id) throw new GrowthError("Unknown asset.", 404);
  return a;
}

/** The original from Drive, streamed: 206 pieces for Range requests, the whole file otherwise (a download when asked). */
export async function driveFileResponse(db: Db, id: unknown, request: Request): Promise<Response> {
  const a = await driveAsset(db, id);
  const { token } = await tokenOrThrow(db);
  const size = Number(a.size_bytes);
  const download = new URL(request.url).searchParams.get("download") === "1";
  const range = parseRange(request.headers.get("range"), size);
  if (range === "invalid") return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}`, "Cache-Control": "private, no-store" } });
  const res = await gfetch(`${DRIVE}/${encodeURIComponent(a.drive_file_id!)}?alt=media`, {
    headers: { Authorization: `Bearer ${token}`, ...(range ? { Range: driveRangeHeader(range) } : {}) },
  });
  if (res.status === 404) throw new GrowthError("The original file is no longer in Google Drive.", 404);
  if (res.status === 401) throw new DriveUnavailableError();
  if (!res.ok || !res.body) throw new GrowthError(`Google Drive answered ${res.status}. Try again.`, 502);
  const headers: Record<string, string> = {
    "Content-Type": a.mime_type ?? "application/octet-stream",
    "Accept-Ranges": "bytes",
    "Cache-Control": "private, max-age=3600",
    "Content-Disposition": contentDisposition(a.title, a.mime_type, download),
    "X-Content-Type-Options": "nosniff",
  };
  if (range) {
    headers["Content-Range"] = contentRange(range, size);
    headers["Content-Length"] = String(range.end - range.start + 1);
    return new Response(res.body, { status: 206, headers });
  }
  headers["Content-Length"] = String(size);
  return new Response(res.body, { status: 200, headers });
}

/** Admins: the file's page in Drive (for the owner's account). */
export async function driveWebLink(db: Db, id: unknown): Promise<string> {
  const a = await driveAsset(db, id);
  const { token } = await tokenOrThrow(db);
  const res = await gfetch(`${DRIVE}/${encodeURIComponent(a.drive_file_id!)}?fields=webViewLink`, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) throw new GrowthError(`Google Drive answered ${res.status}.`, 502);
  const j = (await res.json()) as { webViewLink?: string };
  if (!j.webViewLink) throw new GrowthError("Google Drive didn't return a link.", 502);
  return j.webViewLink;
}

/** For a permanently deleted Drive asset: the file goes to the Drive trash, only if this app created it. Returns whether it did. */
export async function trashDriveAssetFile(db: Db, asset: { storage_provider?: string | null; drive_file_id?: string | null }): Promise<boolean> {
  if (asset.storage_provider !== "drive" || !asset.drive_file_id) return false;
  try {
    const { token } = await tokenOrThrow(db);
    const meta = await driveMeta(token, asset.drive_file_id);
    if (!isAppFile(meta) || meta!.trashed) return false;
    await trashFile(token, asset.drive_file_id);
    return true;
  } catch (e) {
    console.error(`[ad-assets] trash: ${safeError(e)}`);
    return false;
  }
}

/** The Google Workspace page line: Drive-stored assets, their total size, and the account's Drive quota when Google gives it. */
export async function driveAssetUsage(db: Db): Promise<{ count: number; bytes: number; quota: { usage: number; limit: number | null } | null }> {
  const { data } = await db.from("marketing_assets").select("size_bytes").eq("storage_provider", "drive");
  const rows = (data ?? []) as Array<{ size_bytes: number | null }>;
  let quota: { usage: number; limit: number | null } | null = null;
  try {
    const { token } = await tokenOrThrow(db);
    const res = await gfetch("https://www.googleapis.com/drive/v3/about?fields=storageQuota", { headers: { Authorization: `Bearer ${token}` } });
    if (res.ok) {
      const j = (await res.json()) as { storageQuota?: { usage?: string; limit?: string } };
      if (j.storageQuota?.usage) quota = { usage: Number(j.storageQuota.usage), limit: j.storageQuota.limit ? Number(j.storageQuota.limit) : null };
    }
  } catch {
    // Not connected: no quota line.
  }
  return { count: rows.length, bytes: rows.reduce((s, r) => s + Number(r.size_bytes ?? 0), 0), quota };
}
