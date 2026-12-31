"use client";

/**
 * Large Ad Library files (MP4, MOV, GIF over 45 MB) go straight from the
 * browser to Google Drive: the ERP starts a resumable session, the browser
 * uploads 8 MB chunks to Google (so Vercel's request limits don't apply)
 * while computing the file's MD5, retries a chunk with backoff after an
 * error (asking Google how much arrived), and keeps an interrupted upload
 * so saving the same file again resumes it. Then the ERP checks Drive's
 * metadata and saves the asset. The poster JPG goes to storage as before.
 */
import { supabase } from "@/lib/supabaseClient";
import { SUPABASE_URL } from "@/lib/supabaseConfig";
import { GrowthApiError } from "./client";
import { DRIVE_UPLOAD_CHUNK_BYTES } from "./driveAssets";
import { Md5 } from "./md5";
import { makeMediaPreview } from "./mediaPreview";
import { requestAssetMirrorSync } from "./assetMirrorRequest";
import type { FileKind } from "./fileKinds";
import type { Asset } from "./marketingService";
import type { UploadOptions } from "./assetUpload";

export const PAUSED_MESSAGE = "The upload paused: the connection dropped. Save the same file again to resume where it stopped.";
const MAX_TRIES = 5;

type Session = { session_url: string; ticket: string; poster: { path: string; token: string; signedUrl: string | null } | null };
type Pending = { session: Session; md5: Md5; hashedTo: number; posterUploaded: boolean; media: Awaited<ReturnType<typeof makeMediaPreview>> };
/** Interrupted uploads in this tab, by file (name, size, last modified). */
const pending = new Map<string, Pending>();
export const fileKey = (f: File) => `${f.name}|${f.size}|${f.lastModified}`;

/** The network pieces (replaceable in tests). */
export const driveTransport = {
  async api<T>(path: string, body: unknown): Promise<T> {
    const { data } = await supabase.auth.getSession();
    const res = await fetch(path, { method: "POST", headers: { Authorization: `Bearer ${data.session?.access_token ?? ""}`, "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const json = (await res.json().catch(() => ({}))) as { error?: string; fields?: Record<string, string> | null } & T;
    if (!res.ok) throw new GrowthApiError(json.error || `Request failed (${res.status}).`, res.status, json.fields ?? null);
    return json;
  },
  /** One PUT to the Drive session URL (no token: the session URL is the permission). */
  put(url: string, headers: Record<string, string>, body: Blob | null): Promise<{ status: number; range: string | null; json: unknown }> {
    return fetch(url, { method: "PUT", headers, body }).then(async (r) => ({ status: r.status, range: r.headers.get("range"), json: r.status === 200 || r.status === 201 ? await r.json().catch(() => null) : null }));
  },
  async putPoster(u: { path: string; token: string; signedUrl: string | null }, blob: Blob): Promise<void> {
    const url = u.signedUrl ?? `${SUPABASE_URL}/storage/v1/object/upload/sign/marketing-assets/${u.path}?token=${encodeURIComponent(u.token)}`;
    const r = await fetch(url, { method: "PUT", headers: { "content-type": "image/jpeg", "x-upsert": "false" }, body: blob });
    if (!r.ok) throw new Error("poster");
  },
  sleep: (ms: number) => new Promise<void>((r) => setTimeout(r, ms)),
};

/** A Blob's bytes (FileReader where arrayBuffer isn't there). */
function readBlob(b: Blob): Promise<Uint8Array> {
  if (typeof b.arrayBuffer === "function") return b.arrayBuffer().then((x) => new Uint8Array(x));
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(new Uint8Array(r.result as ArrayBuffer));
    r.onerror = () => reject(r.error);
    r.readAsArrayBuffer(b);
  });
}

const nextOffset = (range: string | null) => {
  const m = /bytes=0-(\d+)/.exec(range ?? "");
  return m ? Number(m[1]) + 1 : 0;
};

/** Uploads the bytes; returns Drive's file id. Throws PAUSED_MESSAGE (keeping the session) when the connection keeps failing. */
async function sendBytes(file: File, p: Pending, onProgress?: (f: number) => void): Promise<string> {
  const size = file.size;
  const url = p.session.session_url;
  // Where Google is now (a fresh session starts at 0; a resumed one may be further along).
  let offset = 0;
  if (p.hashedTo > 0) {
    const s = await driveTransport.put(url, { "Content-Range": `bytes */${size}` }, null);
    if ((s.status === 200 || s.status === 201) && s.json) return (s.json as { id: string }).id;
    offset = s.status === 308 ? nextOffset(s.range) : 0;
  }
  let tries = 0;
  while (offset < size) {
    const end = Math.min(offset + DRIVE_UPLOAD_CHUNK_BYTES, size);
    const chunk = file.slice(offset, end);
    if (end > p.hashedTo) {
      const buf = await readBlob(chunk);
      p.md5.update(buf.subarray(Math.max(0, p.hashedTo - offset)));
      p.hashedTo = end;
    }
    let r: Awaited<ReturnType<typeof driveTransport.put>> | null = null;
    try {
      r = await driveTransport.put(url, { "Content-Range": `bytes ${offset}-${end - 1}/${size}` }, chunk);
    } catch {
      r = null;
    }
    if (r && (r.status === 200 || r.status === 201)) {
      onProgress?.(1);
      return (r.json as { id: string }).id;
    }
    if (r && r.status === 308) {
      offset = nextOffset(r.range);
      tries = 0;
      onProgress?.(offset / size);
      continue;
    }
    if (r && r.status >= 400 && r.status < 500 && r.status !== 408 && r.status !== 429) {
      pending.delete(fileKey(file));
      throw new GrowthApiError(r.status === 404 || r.status === 410 ? "The upload expired. Save the file again to start over." : `Google Drive refused the upload (${r.status}).`, r.status, null);
    }
    // Network error, 5xx, 408 or 429: wait, ask Google how much arrived, and go on from there.
    if (++tries > MAX_TRIES) throw new GrowthApiError(PAUSED_MESSAGE, 0, null);
    await driveTransport.sleep(Math.min(16000, 1000 * 2 ** (tries - 1)));
    try {
      const s = await driveTransport.put(url, { "Content-Range": `bytes */${size}` }, null);
      if ((s.status === 200 || s.status === 201) && s.json) return (s.json as { id: string }).id;
      if (s.status === 308) offset = nextOffset(s.range);
    } catch {
      // still offline: the next try asks again
    }
  }
  throw new GrowthApiError(PAUSED_MESSAGE, 0, null);
}

/** Uploads one large file to Drive and saves it as an asset with the given fields (same naming rules as other uploads). */
export async function uploadAssetToDrive(file: File, detected: { kind: FileKind; mime: string }, meta: Record<string, unknown>, opts: UploadOptions = {}): Promise<{ asset: Asset; previewFailed: boolean }> {
  const key = fileKey(file);
  let p = pending.get(key);
  if (!p) {
    opts.onStage?.("converting");
    const media = await makeMediaPreview(file, detected.kind);
    const session = await driveTransport.api<Session>("/api/ad-assets/drive-upload-session", {
      title: meta.title,
      mime_type: detected.mime,
      size_bytes: file.size,
      poster_size_bytes: media?.poster ? media.poster.size : null,
    });
    p = { session, md5: new Md5(), hashedTo: 0, posterUploaded: false, media };
    pending.set(key, p);
  }
  opts.onStage?.("uploading");
  if (p.media?.poster && p.session.poster && !p.posterUploaded) {
    await driveTransport.putPoster(p.session.poster, p.media.poster);
    p.posterUploaded = true;
  }
  const fileId = await sendBytes(file, p, opts.onProgress);
  opts.onStage?.("saving");
  const md5 = p.md5.hex();
  pending.delete(key);
  const res = await driveTransport.api<{ asset: Asset }>("/api/ad-assets/drive-complete", {
    ...meta,
    ticket: p.session.ticket,
    drive_file_id: fileId,
    md5,
    poster_uploaded: p.posterUploaded,
    width: p.media?.width ?? null,
    height: p.media?.height ?? null,
    duration_seconds: p.media?.duration_seconds ?? null,
  });
  requestAssetMirrorSync(); // the Drive mirror adds a shortcut in the asset's category folder
  return { asset: res.asset, previewFailed: !!p.media?.failed || !p.posterUploaded };
}
