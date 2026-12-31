/**
 * Drive (server): the archive folder tree, created on demand and cached in
 * drive_folders (a path is claimed before its folder is created, so
 * concurrent calls never make two), and PDF uploads (multipart, or
 * resumable above 5 MB) with appProperties, checksum verification and up to
 * 3 attempts with backoff on 429, 5xx and checksum mismatches.
 */
import { GoogleHttpError, gfetch } from "./api";
import { folderPathKeys, md5Hex } from "./pure";

/* eslint-disable @typescript-eslint/no-explicit-any -- Supabase client */
type Db = any;

const DRIVE = "https://www.googleapis.com/drive/v3/files";
const UPLOAD = "https://www.googleapis.com/upload/drive/v3/files";
const FOLDER_MIME = "application/vnd.google-apps.folder";
export const RESUMABLE_OVER = 5 * 1024 * 1024;
export const MAX_ATTEMPTS = 3;

let sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
/** Tests: no real waiting. */
export function setDriveSleepForTests(fn: ((ms: number) => Promise<void>) | null) {
  sleep = fn ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
}
const retryable = (status: number) => status === 429 || status >= 500;

async function driveJson(token: string, url: string, init: RequestInit = {}): Promise<any> {
  const res = await gfetch(url, { ...init, headers: { Authorization: `Bearer ${token}`, ...(init.headers ?? {}) } });
  if (!res.ok) throw new GoogleHttpError(`Drive answered ${res.status}.`, res.status);
  return res.json();
}

const q = (s: string) => s.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
async function findFolder(token: string, name: string, parentId: string | null): Promise<string | null> {
  const query = `name = '${q(name)}' and mimeType = '${FOLDER_MIME}' and trashed = false and '${parentId ?? "root"}' in parents`;
  const j = await driveJson(token, `${DRIVE}?q=${encodeURIComponent(query)}&fields=files(id)&spaces=drive&pageSize=1`);
  return j.files?.[0]?.id ?? null;
}
async function createFolder(token: string, name: string, parentId: string | null): Promise<string> {
  const j = await driveJson(token, `${DRIVE}?fields=id`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, mimeType: FOLDER_MIME, ...(parentId ? { parents: [parentId] } : {}) }),
  });
  return String(j.id);
}

const inFlight = new Map<string, Promise<string>>();

/** One folder level: cached, or claimed then found/created in Drive. */
async function ensureOne(db: Db, token: string, pathKey: string, name: string, parentId: string | null): Promise<string> {
  const { data: have } = await db.from("drive_folders").select("folder_id, created_at").eq("path_key", pathKey).maybeSingle();
  if (have?.folder_id) return have.folder_id as string;
  let claimed = false;
  if (!have) {
    const { error } = await db.from("drive_folders").insert({ path_key: pathKey, folder_id: null });
    claimed = !error;
  } else if (Date.now() - new Date(have.created_at).getTime() > 60_000) {
    claimed = true; // a stale claim (its request died): take over
  }
  if (!claimed) {
    // Someone else is creating it: wait for their folder id.
    for (let i = 0; i < 20; i++) {
      await sleep(250);
      const { data } = await db.from("drive_folders").select("folder_id").eq("path_key", pathKey).maybeSingle();
      if (data?.folder_id) return data.folder_id as string;
    }
    throw new Error("A folder is still being created; try again shortly.");
  }
  try {
    const id = (await findFolder(token, name, parentId)) ?? (await createFolder(token, name, parentId));
    await db.from("drive_folders").update({ folder_id: id }).eq("path_key", pathKey);
    return id;
  } catch (e) {
    await db.from("drive_folders").delete().eq("path_key", pathKey).is("folder_id", null);
    throw e;
  }
}

/** The id of the last folder in the path, creating any missing levels. */
export async function ensureFolderPath(db: Db, token: string, segments: readonly string[]): Promise<string> {
  const keys = folderPathKeys(segments);
  let parent: string | null = null;
  for (let i = 0; i < segments.length; i++) {
    const key = keys[i];
    let p = inFlight.get(key);
    if (!p) {
      p = ensureOne(db, token, key, segments[i], parent).finally(() => inFlight.delete(key));
      inFlight.set(key, p);
    }
    parent = await p;
  }
  return parent!;
}

export type UploadInput = { name: string; parentId: string; bytes: Uint8Array; appProperties: Record<string, string>; mimeType?: string };
export type Uploaded = { id: string; webViewLink: string | null; md5Checksum: string | null };

async function uploadOnce(token: string, u: UploadInput): Promise<Uploaded> {
  const mime = u.mimeType ?? "application/pdf";
  const meta = { name: u.name, parents: [u.parentId], mimeType: mime, appProperties: u.appProperties };
  const fields = "fields=id,webViewLink,md5Checksum";
  if (u.bytes.length > RESUMABLE_OVER) {
    const start = await gfetch(`${UPLOAD}?uploadType=resumable&${fields}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json; charset=UTF-8", "X-Upload-Content-Type": mime, "X-Upload-Content-Length": String(u.bytes.length) },
      body: JSON.stringify(meta),
    });
    if (!start.ok) throw new GoogleHttpError(`Drive answered ${start.status}.`, start.status);
    const location = start.headers.get("location");
    if (!location) throw new GoogleHttpError("Drive didn't return an upload address.", 500);
    const res = await gfetch(location, { method: "PUT", headers: { "Content-Type": mime, "Content-Length": String(u.bytes.length) }, body: Buffer.from(u.bytes) });
    if (!res.ok) throw new GoogleHttpError(`Drive answered ${res.status}.`, res.status);
    return res.json();
  }
  const boundary = `kcg${Math.random().toString(36).slice(2)}`;
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${boundary}\r\nContent-Type: ${mime}\r\n\r\n`),
    Buffer.from(u.bytes),
    Buffer.from(`\r\n--${boundary}--`),
  ]);
  return driveJson(token, `${UPLOAD}?uploadType=multipart&${fields}`, { method: "POST", headers: { "Content-Type": `multipart/related; boundary=${boundary}` }, body });
}
/** Re-sends the content of a file whose checksum didn't match (same file, no duplicate left behind). */
export async function replaceContent(token: string, fileId: string, bytes: Uint8Array, mimeType = "application/pdf"): Promise<Uploaded> {
  return driveJson(token, `${UPLOAD}/${encodeURIComponent(fileId)}?uploadType=media&fields=id,webViewLink,md5Checksum`, {
    method: "PATCH",
    headers: { "Content-Type": mimeType },
    body: Buffer.from(bytes),
  });
}

/** Uploads and verifies the md5 checksum; up to 3 attempts with backoff on 429, 5xx and mismatches. Throws after that. */
export async function uploadPdf(token: string, u: UploadInput): Promise<Uploaded> {
  const want = md5Hex(u.bytes);
  let fileId: string | null = null;
  let lastErr: unknown = null;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      const r: Uploaded = fileId ? await replaceContent(token, fileId, u.bytes) : await uploadOnce(token, u);
      fileId = r.id;
      if (r.md5Checksum && r.md5Checksum.toLowerCase() === want) return r;
      lastErr = new Error("Drive's checksum didn't match the file.");
    } catch (e) {
      lastErr = e;
      if (!(e instanceof GoogleHttpError) || !retryable(e.status)) throw e;
    }
    if (attempt < MAX_ATTEMPTS) await sleep(500 * 2 ** (attempt - 1));
  }
  throw lastErr instanceof Error ? lastErr : new Error("Upload failed.");
}

/** Renames a file the ERP created (name only: content, folder and links stay). */
export async function renameFile(token: string, fileId: string, name: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await driveJson(token, `${DRIVE}/${encodeURIComponent(fileId)}?fields=id,name`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
      return;
    } catch (e) {
      if (!(e instanceof GoogleHttpError) || !retryable(e.status) || attempt >= MAX_ATTEMPTS) throw e;
      await sleep(500 * 2 ** (attempt - 1));
    }
  }
}

/** Moves a file the ERP created to the Drive trash (recoverable for 30 days). */
export async function trashFile(token: string, fileId: string): Promise<void> {
  await driveJson(token, `${DRIVE}/${encodeURIComponent(fileId)}?fields=id`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ trashed: true }),
  });
}

/** Resumable upload chunk size: a multiple of 256 KB, as Drive requires. */
export const CHUNK_BYTES = 8 * 1024 * 1024;
export type LargeUpload = { name: string; parentId: string; mimeType: string; appProperties: Record<string, string>; size: number; read: (start: number, length: number) => Promise<Buffer> };

/**
 * Uploads a file from disk in 8 MB chunks (resumable session), retrying a
 * chunk on 429/5xx with backoff. Returns Drive's id, link and md5Checksum
 * (the caller verifies it). Never holds more than one chunk in memory.
 */
export async function uploadLargeFile(token: string, u: LargeUpload): Promise<Uploaded> {
  const start = await gfetch(`${UPLOAD}?uploadType=resumable&fields=id,webViewLink,md5Checksum`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json; charset=UTF-8", "X-Upload-Content-Type": u.mimeType, "X-Upload-Content-Length": String(u.size) },
    body: JSON.stringify({ name: u.name, parents: [u.parentId], mimeType: u.mimeType, appProperties: u.appProperties }),
  });
  if (!start.ok) throw new GoogleHttpError(`Drive answered ${start.status}.`, start.status);
  const location = start.headers.get("location");
  if (!location) throw new GoogleHttpError("Drive didn't return an upload address.", 500);
  let offset = 0;
  for (;;) {
    const len = Math.min(CHUNK_BYTES, u.size - offset);
    const body = len > 0 ? await u.read(offset, len) : Buffer.alloc(0);
    const range = u.size === 0 ? "bytes */0" : `bytes ${offset}-${offset + len - 1}/${u.size}`;
    let res: Response | null = null;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      res = await gfetch(location, { method: "PUT", headers: { "Content-Length": String(len), "Content-Range": range }, body: new Uint8Array(body) });
      if (!retryable(res.status) || attempt === MAX_ATTEMPTS) break;
      await sleep(500 * 2 ** (attempt - 1));
    }
    if (res!.status === 308) {
      const got = /bytes=0-(\d+)/.exec(res!.headers.get("range") ?? "");
      offset = got ? Number(got[1]) + 1 : offset + len;
      continue;
    }
    if (!res!.ok) throw new GoogleHttpError(`Drive answered ${res!.status}.`, res!.status);
    return (await res!.json()) as Uploaded;
  }
}
