/**
 * The Marketing Hub asset mirror (server, service role). Keeps an organized
 * copy of every uploaded asset in Google Drive, by category:
 *   KCG ERP / Marketing / Assets / {Category}[ / Archived] / {title}.{ext}
 *
 * - The ERP keeps serving assets from its own storage; no asset row, storage
 *   original or Drive-stored original is ever changed, moved or deleted.
 * - Storage files are copied (streamed in 8 MB pieces, never whole in
 *   memory) and kept only when Drive's md5 matches the bytes read.
 * - A large video already stored in Drive gets a Drive shortcut in its
 *   category folder, never a second copy.
 * - Renames, category changes, archive and restore move or rename the Drive
 *   copy (one PATCH), never re-upload it.
 * - One sync at a time (a lease); a change made during a sync marks it dirty
 *   so the sync runs again. When Google isn't connected nothing happens; the
 *   next sync catches up from the current state.
 * Never throws into callers.
 */
import { createHash } from "node:crypto";
import { gfetch, GoogleHttpError } from "@/lib/google/api";
import { getAccessToken, loadConnection } from "@/lib/google/connection";
import { ensureFolderPath, trashFile, uploadLargeFile } from "@/lib/google/drive";
import { safeError, tokenConfigFrom, type GoogleConfig } from "@/lib/google/pure";
import { MARKETING_BUCKET } from "./marketingService";
import { MIRROR_MAX_ATTEMPTS, folderKey, planMirror, previewMirror, type MirrorAction, type MirrorAsset, type MirrorRow } from "./assetMirror";
import type { Db } from "./routeHelpers";

const DRIVE = "https://www.googleapis.com/drive/v3/files";
export const MIRROR_BUDGET_MS = 240_000;
const COPY_MIN_MS = 30_000;
const MAX_FAILURES_KEPT = 30;
export const MIRROR_MARK = "erpAssetMirror";

// --- Dependencies (replaceable in tests) --------------------------------------------------------
type Deps = {
  config: () => GoogleConfig | null;
  /** Reads bytes [start, start+length) of a stored asset file. */
  readStorage: (db: Db, path: string, start: number, length: number) => Promise<Buffer>;
  now: () => number;
};
const defaultDeps: Deps = {
  config: () => tokenConfigFrom(process.env),
  async readStorage(db, path, start, length) {
    const { data, error } = await db.storage.from(MARKETING_BUCKET).createSignedUrl(path, 600);
    if (error || !data?.signedUrl) throw new Error("The stored file couldn't be opened.");
    const res = await fetch(data.signedUrl, { headers: { Range: `bytes=${start}-${start + length - 1}` }, cache: "no-store" });
    if (!res.ok) throw new Error(`Storage answered ${res.status}.`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length !== length) throw new Error("Storage returned a short read.");
    return buf;
  },
  now: () => Date.now(),
};
let deps: Deps = defaultDeps;
/** Tests: replace any dependency. */
export function setAssetMirrorDepsForTests(over: Partial<Deps> | null) {
  deps = over ? { ...defaultDeps, ...over } : defaultDeps;
}

// --- State ---------------------------------------------------------------------------------------
export type MirrorSettings = { enabled: boolean; confirmed_at: string | null; lease_until: string | null; dirty_at: string | null; last_run_at: string | null; last_result: MirrorResult | null };
export type MirrorFailure = { asset_id: string; title: string; error: string };
export type MirrorResult = { copied: number; shortcuts: number; moved: number; renamed: number; skipped: number; failed: number; unchanged: number; remaining: number; failures: MirrorFailure[]; error?: string };
export type MirrorOutcome = { status: "disabled" | "not_connected" | "busy" | "ok" | "error"; result?: MirrorResult };

export async function loadMirrorSettings(db: Db): Promise<MirrorSettings | null> {
  const { data, error } = await db.from("asset_mirror_settings").select("enabled, confirmed_at, lease_until, dirty_at, last_run_at, last_result").eq("id", 1).maybeSingle();
  if (error) throw new Error(`Could not read the mirror settings: ${error.message}`);
  return (data as MirrorSettings | null) ?? null;
}

async function loadState(db: Db) {
  const [assetsRes, rowsRes, catsRes] = await Promise.all([
    db.from("marketing_assets").select("id, title, source, status, category, mime_type, size_bytes, file_path, storage_provider, drive_file_id, drive_md5"),
    db.from("asset_drive_mirror").select("asset_id, drive_file_id, folder_path, file_name, status, attempts"),
    db.from("asset_categories").select("key, label"),
  ]);
  if (assetsRes.error) throw new Error(`Could not read the assets: ${assetsRes.error.message}`);
  if (rowsRes.error) throw new Error(`Could not read the mirror: ${rowsRes.error.message}`);
  const labels: Record<string, string> = {};
  for (const c of (catsRes.data ?? []) as Array<{ key: string; label: string }>) labels[c.key] = c.label;
  return { assets: (assetsRes.data ?? []) as MirrorAsset[], rows: (rowsRes.data ?? []) as MirrorRow[], labels };
}

/** The count and total size the admin confirms before the first full copy, and what will be skipped. */
export async function mirrorPreview(db: Db) {
  const s = await loadState(db);
  return previewMirror(planMirror(s.assets, s.rows, s.labels));
}

/** Status counts and the latest failures and skips, for the card. */
export async function mirrorStatus(db: Db) {
  const [settings, rowsRes, assetsRes] = await Promise.all([
    loadMirrorSettings(db),
    db.from("asset_drive_mirror").select("asset_id, status, last_error, size_bytes, synced_at"),
    db.from("marketing_assets").select("id, title"),
  ]);
  const titles = new Map(((assetsRes.data ?? []) as Array<{ id: string; title: string }>).map((a) => [a.id, a.title]));
  const rows = (rowsRes.data ?? []) as Array<{ asset_id: string; status: string; last_error: string | null; size_bytes: number | null; synced_at: string | null }>;
  const counts = { synced: 0, failed: 0, skipped: 0 };
  let bytes = 0;
  for (const r of rows) {
    counts[r.status as keyof typeof counts]++;
    if (r.status === "synced") bytes += Number(r.size_bytes ?? 0);
  }
  return {
    settings: settings
      ? { enabled: settings.enabled, confirmed_at: settings.confirmed_at, running: !!(settings.lease_until && new Date(settings.lease_until).getTime() > Date.now()), last_run_at: settings.last_run_at, last_result: settings.last_result }
      : null,
    counts,
    bytes,
    failures: rows.filter((r) => r.status === "failed").slice(0, 50).map((r) => ({ asset_id: r.asset_id, title: titles.get(r.asset_id) ?? "Asset", error: r.last_error ?? "" })),
    skipped: rows.filter((r) => r.status === "skipped").slice(0, 50).map((r) => ({ asset_id: r.asset_id, title: titles.get(r.asset_id) ?? "Asset", size_bytes: Number(r.size_bytes ?? 0), error: r.last_error ?? "" })),
  };
}

/** Marks that assets changed (a sync running now runs again before it stops). */
export async function markMirrorDirty(db: Db) {
  await db.from("asset_mirror_settings").update({ dirty_at: new Date(deps.now()).toISOString() }).eq("id", 1);
}

// --- Drive operations ------------------------------------------------------------------------------
async function driveJson(token: string, url: string, init: RequestInit = {}) {
  const res = await gfetch(url, { ...init, headers: { Authorization: `Bearer ${token}`, ...(init.headers ?? {}) } });
  if (!res.ok) throw new GoogleHttpError(`Drive answered ${res.status}.`, res.status);
  return res.json();
}
/** The file's parents, or null when it's gone (deleted or trashed in Drive). */
async function parentsOf(token: string, fileId: string): Promise<string[] | null> {
  try {
    const j = await driveJson(token, `${DRIVE}/${encodeURIComponent(fileId)}?fields=parents,trashed`);
    return j.trashed ? null : ((j.parents as string[] | undefined) ?? []);
  } catch (e) {
    if (e instanceof GoogleHttpError && e.status === 404) return null;
    throw e;
  }
}
/** Moves and/or renames a file the mirror created (one PATCH; the content is untouched). */
async function moveRename(token: string, fileId: string, to: { parent: string; name: string }, currentParents: string[]) {
  const remove = currentParents.filter((p) => p !== to.parent);
  const qs = new URLSearchParams({ fields: "id" });
  if (!currentParents.includes(to.parent)) qs.set("addParents", to.parent);
  if (remove.length) qs.set("removeParents", remove.join(","));
  await driveJson(token, `${DRIVE}/${encodeURIComponent(fileId)}?${qs.toString()}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: to.name }) });
}

async function saveRow(db: Db, row: Record<string, unknown>) {
  const { error } = await db.from("asset_drive_mirror").upsert({ ...row, updated_at: new Date().toISOString() }, { onConflict: "asset_id" });
  if (error) throw new Error(`Could not record the mirror: ${error.message}`);
}

/** Copies one stored file to Drive in pieces, keeping it only if Drive's md5 matches the bytes read. */
async function copyOne(db: Db, token: string, a: MirrorAsset, parent: string, name: string): Promise<{ id: string; md5: string }> {
  const size = Number(a.size_bytes ?? 0);
  const md5 = createHash("md5");
  let hashedTo = 0;
  let sequential = true;
  const up = await uploadLargeFile(token, {
    name,
    parentId: parent,
    mimeType: a.mime_type ?? "application/octet-stream",
    appProperties: { [MIRROR_MARK]: a.id },
    size,
    read: async (start, length) => {
      const buf = await deps.readStorage(db, a.file_path!, start, length);
      if (start === hashedTo) {
        md5.update(buf);
        hashedTo += buf.length;
      } else if (start + length > hashedTo) sequential = false;
      return buf;
    },
  });
  let local: string;
  if (sequential && hashedTo === size) local = md5.digest("hex");
  else {
    // Pieces were re-sent out of order: hash the stored file again in order.
    const h = createHash("md5");
    for (let o = 0; o < size; o += 8 * 1024 * 1024) h.update(await deps.readStorage(db, a.file_path!, o, Math.min(8 * 1024 * 1024, size - o)));
    local = h.digest("hex");
  }
  if (!up.md5Checksum || up.md5Checksum.toLowerCase() !== local) {
    await trashFile(token, up.id).catch(() => undefined); // only this bad copy, which the mirror just made
    throw new Error("Drive's checksum didn't match the copy.");
  }
  return { id: up.id, md5: local };
}

/** A shortcut to a Drive-stored original (the original stays where it is). */
async function createShortcut(token: string, targetId: string, parent: string, name: string, assetId: string): Promise<string> {
  const j = await driveJson(token, `${DRIVE}?fields=id`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, parents: [parent], mimeType: "application/vnd.google-apps.shortcut", shortcutDetails: { targetId }, appProperties: { [MIRROR_MARK]: assetId } }),
  });
  return String(j.id);
}

async function act(db: Db, token: string, x: MirrorAction, result: MirrorResult) {
  const fail = async (a: MirrorAsset, attempts: number, e: unknown, keepFile: string | null = null) => {
    const err = safeError(e);
    result.failed++;
    if (result.failures.length < MAX_FAILURES_KEPT) result.failures.push({ asset_id: a.id, title: a.title, error: err });
    await saveRow(db, { asset_id: a.id, status: "failed", attempts, last_error: err, drive_file_id: keepFile, size_bytes: a.size_bytes });
  };
  if (x.kind === "skip") {
    await saveRow(db, { asset_id: x.asset.id, status: "skipped", last_error: x.reason, size_bytes: x.asset.size_bytes, drive_file_id: null });
    result.skipped++;
    return;
  }
  const prevAttempts = x.kind === "update" ? x.row.attempts : 0;
  try {
    const parent = await ensureFolderPath(db, token, x.folder);
    if (x.kind === "copy") {
      const c = await copyOne(db, token, x.asset, parent, x.name);
      await saveRow(db, { asset_id: x.asset.id, drive_file_id: c.id, folder_path: folderKey(x.folder), file_name: x.name, md5: c.md5, size_bytes: x.asset.size_bytes, status: "synced", attempts: 0, last_error: null, synced_at: new Date().toISOString() });
      result.copied++;
    } else if (x.kind === "adopt") {
      const id = await createShortcut(token, x.asset.drive_file_id!, parent, x.name, x.asset.id);
      await saveRow(db, { asset_id: x.asset.id, drive_file_id: id, folder_path: folderKey(x.folder), file_name: x.name, md5: x.asset.drive_md5 ?? null, size_bytes: x.asset.size_bytes, status: "synced", attempts: 0, last_error: null, synced_at: new Date().toISOString() });
      result.shortcuts++;
    } else {
      const parents = await parentsOf(token, x.row.drive_file_id!);
      if (!parents) {
        // The Drive copy was deleted in Drive: make it again.
        const again: MirrorAction = x.asset.storage_provider === "drive" ? { kind: "adopt", asset: x.asset, folder: x.folder, name: x.name } : { kind: "copy", asset: x.asset, folder: x.folder, name: x.name };
        await act(db, token, again, result);
        return;
      }
      await moveRename(token, x.row.drive_file_id!, { parent, name: x.name }, parents);
      await saveRow(db, { asset_id: x.asset.id, drive_file_id: x.row.drive_file_id, folder_path: folderKey(x.folder), file_name: x.name, status: "synced", attempts: 0, last_error: null, synced_at: new Date().toISOString() });
      if (x.move) result.moved++;
      if (x.rename) result.renamed++;
    }
  } catch (e) {
    await fail(x.asset, Math.min(prevAttempts + 1, MIRROR_MAX_ATTEMPTS + 1), e, x.kind === "update" ? x.row.drive_file_id : null);
  }
}

// --- A sync ----------------------------------------------------------------------------------------
export async function runMirror(db: Db, opts: { budgetMs?: number; now?: () => number } = {}): Promise<MirrorOutcome> {
  const now = opts.now ?? deps.now;
  const budget = opts.budgetMs ?? MIRROR_BUDGET_MS;
  const result: MirrorResult = { copied: 0, shortcuts: 0, moved: 0, renamed: 0, skipped: 0, failed: 0, unchanged: 0, remaining: 0, failures: [] };
  let leased = false;
  try {
    const s = await loadMirrorSettings(db);
    if (!s?.enabled) return { status: "disabled" };
    const conn = await loadConnection(db).catch(() => null);
    const config = deps.config();
    if (conn?.status !== "connected" || !config) return { status: "not_connected" };
    const { data: got, error } = await db.rpc("claim_asset_mirror", { p_hold_seconds: 330 });
    if (error) throw new Error(`Could not start the mirror: ${error.message}`);
    if (got !== true) return { status: "busy" };
    leased = true;
    const started = now();
    const left = () => budget - (now() - started);
    const token = await getAccessToken(db, config).catch(() => null);
    if (!token) return { status: "not_connected" };

    for (let pass = 0; pass < 3; pass++) {
      const passStart = new Date(now()).toISOString();
      const st = await loadState(db);
      const plan = planMirror(st.assets, st.rows, st.labels);
      result.unchanged = plan.unchanged;
      // Cheap moves and renames first, then copies.
      const ordered = [...plan.actions].sort((a, b) => (a.kind === "copy" ? 1 : 0) - (b.kind === "copy" ? 1 : 0));
      let done = 0;
      for (const x of ordered) {
        if (left() < (x.kind === "copy" ? COPY_MIN_MS : 5_000)) break;
        await act(db, token, x, result);
        done++;
      }
      result.remaining = ordered.length - done;
      if (result.remaining > 0) break;
      const fresh = await loadMirrorSettings(db);
      if (!(fresh?.dirty_at && new Date(fresh.dirty_at).getTime() > new Date(passStart).getTime())) break; // nothing changed while syncing
    }
    return { status: "ok", result };
  } catch (e) {
    result.error = safeError(e);
    console.error(`[asset-mirror] ${result.error}`);
    return { status: "error", result };
  } finally {
    if (leased) {
      try {
        await db.from("asset_mirror_settings").update({ last_run_at: new Date(now()).toISOString(), last_result: result }).eq("id", 1);
        await db.rpc("release_asset_mirror");
      } catch {
        // the lease expires on its own
      }
    }
  }
}

/** The admin's go-ahead for the first full copy (after the preview); turns the mirror on. */
export async function startMirror(db: Db, by: string) {
  const { error } = await db.from("asset_mirror_settings").update({ enabled: true, confirmed_at: new Date().toISOString(), confirmed_by: by, updated_at: new Date().toISOString() }).eq("id", 1);
  if (error) throw new Error(`Could not start the mirror: ${error.message}`);
}
export async function setMirrorEnabled(db: Db, enabled: boolean) {
  const { error } = await db.from("asset_mirror_settings").update({ enabled, updated_at: new Date().toISOString() }).eq("id", 1);
  if (error) throw new Error(`Could not save the mirror settings: ${error.message}`);
}
/** Lets failed copies try again (the attempt count starts over). */
export async function retryMirrorFailures(db: Db) {
  await db.from("asset_drive_mirror").update({ attempts: 0 }).eq("status", "failed");
}

let fetcher: typeof fetch = (...a) => fetch(...a);
/** Tests: the continuation call. */
export function setMirrorFetchForTests(f: typeof fetch | null) {
  fetcher = f ?? ((...a) => fetch(...a));
}
/** Asks for the next nightly step in a new call (same secret); waits only for the route to accept it. */
export async function continueMirror(baseUrl: string | null, secret: string | undefined): Promise<boolean> {
  if (!baseUrl || !secret) return false;
  try {
    const res = await fetcher(`${baseUrl.replace(/\/+$/, "")}/api/cron/asset-mirror?continue=1`, { headers: { Authorization: `Bearer ${secret}` } });
    return res.ok;
  } catch {
    return false;
  }
}
