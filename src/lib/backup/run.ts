/**
 * Nightly backup runner (server, service role). Reads only.
 *
 * One run moves through phases, saving its progress in backup_runs.progress
 * after every page, so any call (or a crash) continues where it stopped:
 *   export     each allowlisted table in pages of PAGE_ROWS rows, written as
 *              CSV pages to the private erp-backup-parts bucket (never a
 *              whole table in memory);
 *   package    one zip streamed to a temp file (tables, schema.json,
 *              storage-objects.csv, manifest.json, RESTORE.txt), uploaded to
 *              KCG ERP / Backups / YYYY / MM in 8 MB chunks, and marked a
 *              success only when Drive's md5 matches (3 attempts);
 *   retention  the app's own older backups to the Drive trash (30 days, the
 *              first of each month for 12 months);
 *   documents  Sundays only: new or changed compliance files (COAs, SOP PDFs)
 *              copied to KCG ERP / Backups / Documents by checksum.
 * Each call works within a time budget and returns "continue" when there is
 * more to do; the route then calls itself. One call at a time (a lease in
 * backup_settings). Never throws.
 */
import { createReadStream, createWriteStream, promises as fsp } from "node:fs";
import { once } from "node:events";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getAccessToken, loadConnection } from "@/lib/google/connection";
import { ensureFolderPath, replaceContent, trashFile, uploadLargeFile, uploadPdf } from "@/lib/google/drive";
import { nyDateKey, safeError, tokenConfigFrom, type GoogleConfig } from "@/lib/google/pure";
import { EXCLUDED_TABLES, exclusionList, excludedTableSet, includedTableSet } from "./tables";
import {
  COMPLIANCE_BUCKETS,
  DOCUMENTS_FOLDER,
  DOCUMENT_MAX_BYTES,
  PAGE_ROWS,
  PARTS_BUCKET,
  RESTORE_TEXT,
  backupFileName,
  backupFolder,
  csvLine,
  csvPage,
  documentFileName,
  exportColumns,
  isSunday,
  manifest,
  restoreOrder,
  retentionDeletes,
  type ManifestTable,
} from "./pure";
import { ZipWriter } from "./zip";

/* eslint-disable @typescript-eslint/no-explicit-any -- Supabase client */
type Db = any;

export const BUDGET_MS = 240_000;
/** Packaging and uploading start only with at least this much time left (else the next call does it). */
export const PACKAGE_MIN_MS = 90_000;
export const UPLOAD_ATTEMPTS = 3;
const DOC_PAGE = 200;

// --- Dependencies (replaceable in tests) ------------------------------------------------------
export type ColumnInfo = { table_name: string; column_name: string; data_type: string; is_nullable: boolean; ordinal: number; is_primary_key: boolean };
export type StorageObject = { bucket_id: string; name: string; size: number; etag: string | null; updated_at: string | null };
export type Catalog = {
  publicTables(): Promise<string[]>;
  columns(tables: string[]): Promise<ColumnInfo[]>;
  parents(): Promise<Array<{ child: string; parent: string }>>;
  storageObjects(buckets: readonly string[] | null, afterBucket: string, afterName: string, limit: number): Promise<StorageObject[]>;
};
export type PartStore = { put(path: string, text: string): Promise<void>; get(path: string): Promise<string | null>; remove(paths: string[]): Promise<void> };
export type Deps = {
  catalog: (db: Db) => Catalog;
  parts: (db: Db) => PartStore;
  downloadDocument: (db: Db, bucket: string, path: string) => Promise<Uint8Array | null>;
  config: () => GoogleConfig | null;
  sleep: (ms: number) => Promise<void>;
  tmpDir: () => string;
  now: () => number;
  budgetMs: number;
};

const rpcRows = async <T>(db: Db, fn: string, args: Record<string, unknown> = {}): Promise<T[]> => {
  const { data, error } = await db.rpc(fn, args);
  if (error) throw new Error(`${fn}: ${error.message}`);
  return (Array.isArray(data) ? data : data ? [data] : []) as T[];
};
const defaultDeps: Deps = {
  catalog: (db) => ({
    publicTables: async () => (await rpcRows<{ table_name: string }>(db, "backup_public_tables")).map((r) => r.table_name),
    columns: (tables) => rpcRows<ColumnInfo>(db, "backup_table_columns", { p_tables: tables }),
    parents: () => rpcRows(db, "backup_table_parents"),
    storageObjects: (buckets, afterBucket, afterName, limit) =>
      rpcRows<StorageObject>(db, "backup_storage_objects", { p_buckets: buckets, p_after_bucket: afterBucket, p_after_name: afterName, p_limit: limit }),
  }),
  parts: (db) => ({
    async put(path, text) {
      const { error } = await db.storage.from(PARTS_BUCKET).upload(path, Buffer.from(text, "utf8"), { contentType: "text/csv", upsert: true });
      if (error) throw new Error(`Could not save a CSV page: ${error.message}`);
    },
    async get(path) {
      const { data, error } = await db.storage.from(PARTS_BUCKET).download(path);
      if (error || !data) return null;
      return Buffer.from(await (data as Blob).arrayBuffer()).toString("utf8");
    },
    async remove(paths) {
      for (let i = 0; i < paths.length; i += 100) await db.storage.from(PARTS_BUCKET).remove(paths.slice(i, i + 100));
    },
  }),
  async downloadDocument(db, bucket, path) {
    const { data, error } = await db.storage.from(bucket).download(path);
    if (error || !data) return null;
    return new Uint8Array(await (data as Blob).arrayBuffer());
  },
  config: () => tokenConfigFrom(process.env),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  tmpDir: () => tmpdir(),
  now: () => Date.now(),
  budgetMs: BUDGET_MS,
};
let deps: Deps = defaultDeps;
/** Tests: replace any dependency. */
export function setBackupDepsForTests(over: Partial<Deps> | null) {
  deps = over ? { ...defaultDeps, ...over } : defaultDeps;
}

// --- State ------------------------------------------------------------------------------------
export type TableProgress = { table: string; columns: string[]; order: string[]; offset: number; rows: number; parts: number; done: boolean };
export type DocumentsProgress = { afterBucket: string; afterName: string; copied: number; updated: number; unchanged: number; skipped: Array<{ path: string; size: number }>; failed: Array<{ path: string; error: string }> };
export type Progress = {
  phase: "export" | "package" | "retention" | "documents" | "done";
  idx: number;
  tables: TableProgress[];
  schema: Record<string, Array<{ column: string; type: string; nullable: boolean; primary_key: boolean }>>;
  unlisted: string[];
  uploadAttempts: number;
  documents: DocumentsProgress | null;
  warnings: string[];
};
export type BackupRun = {
  id: string;
  backup_date: string;
  started_at: string;
  status: "running" | "succeeded" | "failed" | "partial";
  trigger: "cron" | "manual";
  tables_total: number;
  tables_done: number;
  rows_total: number;
  bytes: number | null;
  drive_file_id: string | null;
  md5: string | null;
  error: string | null;
  progress: Progress;
  documents_result: DocumentsProgress | null;
};
export type BackupSettings = { enabled: boolean; enabled_at: string | null; last_success_at: string | null; lease_until: string | null; last_stale_email_on: string | null; last_documents_result: DocumentsProgress | null };
export type StepResult = { status: "disabled" | "not_connected" | "not_configured" | "busy" | "idle" | "continue" | "done" | "failed"; runId?: string; error?: string };

export async function loadBackupSettings(db: Db): Promise<BackupSettings | null> {
  const { data, error } = await db.from("backup_settings").select("enabled, enabled_at, last_success_at, lease_until, last_stale_email_on, last_documents_result").eq("id", 1).maybeSingle();
  if (error) throw new Error(`Could not read the backup settings: ${error.message}`);
  return (data as BackupSettings | null) ?? null;
}
export async function setBackupsEnabled(db: Db, enabled: boolean) {
  const { error } = await db
    .from("backup_settings")
    .update({ enabled, enabled_at: enabled ? new Date().toISOString() : null, updated_at: new Date().toISOString() })
    .eq("id", 1);
  if (error) throw new Error(`Could not save the backup settings: ${error.message}`);
}

/** "YYYY-MM-DD" for a date column (a string from the API; a Date from some drivers). */
const dayKey = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10));
const partPath = (runId: string, t: number, table: string, part: number) => `${runId}/${String(t).padStart(3, "0")}-${table}/${String(part).padStart(6, "0")}.csv`;
const mimeOf = (path: string) => (/\.pdf$/i.test(path) ? "application/pdf" : /\.png$/i.test(path) ? "image/png" : /\.jpe?g$/i.test(path) ? "image/jpeg" : "application/octet-stream");

async function saveRun(db: Db, id: string, patch: Record<string, unknown>) {
  const { error } = await db.from("backup_runs").update(patch).eq("id", id);
  if (error) throw new Error(`Could not save the backup progress: ${error.message}`);
}

/** Starts a run: the live allowlisted tables, their columns and primary keys. */
async function newProgress(db: Db): Promise<Progress> {
  const cat = deps.catalog(db);
  const live = await cat.publicTables();
  const tables = live.filter((t) => includedTableSet.has(t)).sort();
  const unlisted = live.filter((t) => !includedTableSet.has(t) && !excludedTableSet.has(t)).sort();
  const cols = await cat.columns(tables);
  const schema: Progress["schema"] = {};
  const byTable = new Map<string, ColumnInfo[]>();
  for (const c of cols) byTable.set(c.table_name, [...(byTable.get(c.table_name) ?? []), c]);
  const progressTables: TableProgress[] = [];
  for (const t of tables) {
    const list = (byTable.get(t) ?? []).sort((a, b) => a.ordinal - b.ordinal);
    if (!list.length) continue;
    const exported = exportColumns(
      t,
      list.map((c) => c.column_name),
    );
    schema[t] = list.filter((c) => exported.includes(c.column_name)).map((c) => ({ column: c.column_name, type: c.data_type, nullable: c.is_nullable, primary_key: c.is_primary_key }));
    const pk = list.filter((c) => c.is_primary_key).map((c) => c.column_name);
    progressTables.push({ table: t, columns: exported, order: pk.length ? pk : exported.slice(0, 1), offset: 0, rows: 0, parts: 0, done: false });
  }
  return { phase: "export", idx: 0, tables: progressTables, schema, unlisted, uploadAttempts: 0, documents: null, warnings: [] };
}

// --- Phases -------------------------------------------------------------------------------------
async function exportStep(db: Db, run: BackupRun, timeLeft: () => number): Promise<void> {
  const p = run.progress;
  const store = deps.parts(db);
  while (p.idx < p.tables.length && timeLeft() > 5_000) {
    const t = p.tables[p.idx];
    let q = db.from(t.table).select(t.columns.join(","));
    for (const o of t.order) q = q.order(o, { ascending: true });
    const { data, error } = await q.range(t.offset, t.offset + PAGE_ROWS - 1);
    if (error) throw new Error(`Could not read ${t.table}: ${error.message}`);
    const rows = (data ?? []) as Array<Record<string, unknown>>;
    if (rows.length || t.parts === 0) {
      await store.put(partPath(run.id, p.idx, t.table, t.parts), csvPage(t.table, t.columns, rows, t.parts === 0));
      t.parts++;
    }
    t.offset += rows.length;
    t.rows += rows.length;
    run.rows_total += rows.length;
    if (rows.length < PAGE_ROWS) {
      t.done = true;
      p.idx++;
      run.tables_done = p.idx;
    }
    await saveRun(db, run.id, { progress: p, rows_total: run.rows_total, tables_done: run.tables_done });
  }
  if (p.idx >= p.tables.length) {
    p.phase = "package";
    await saveRun(db, run.id, { progress: p });
  }
}

async function* partsOf(store: PartStore, runId: string, idx: number, t: TableProgress, hash: ReturnType<typeof createHash>) {
  for (let i = 0; i < t.parts; i++) {
    const text = await store.get(partPath(runId, idx, t.table, i));
    if (text === null) throw new Error(`A saved page of ${t.table} is missing; the backup restarts that table next time.`);
    hash.update(text, "utf8");
    yield text;
  }
}

async function* storageManifest(db: Db, counter: { n: number }) {
  yield csvLine(["bucket", "path", "size_bytes", "etag", "updated_at"]);
  const cat = deps.catalog(db);
  let after = { b: "", n: "" };
  for (;;) {
    const page = await cat.storageObjects(null, after.b, after.n, 1000);
    if (!page.length) return;
    let out = "";
    for (const o of page) out += csvLine([o.bucket_id, o.name, o.size, o.etag, o.updated_at]);
    counter.n += page.length;
    yield out;
    after = { b: page[page.length - 1].bucket_id, n: page[page.length - 1].name };
    if (page.length < 1000) return;
  }
}

async function fileMd5(path: string): Promise<string> {
  const h = createHash("md5");
  for await (const c of createReadStream(path)) h.update(c as Buffer);
  return h.digest("hex");
}

/** Builds the zip, uploads it and verifies the checksum. Returns false when out of time or attempts remain. */
async function packageStep(db: Db, run: BackupRun, token: string, now: () => number): Promise<"uploaded" | "retry" | "failed"> {
  const p = run.progress;
  const store = deps.parts(db);
  const file = join(deps.tmpDir(), `${run.id}.zip`);
  const ws = createWriteStream(file);
  const startedAt = run.started_at;
  try {
    const zip = new ZipWriter({
      write: async (b) => {
        if (!ws.write(b)) await once(ws, "drain");
      },
    });
    const tables: ManifestTable[] = [];
    for (let i = 0; i < p.tables.length; i++) {
      const t = p.tables[i];
      const hash = createHash("sha256");
      await zip.addEntry(`tables/${t.table}.csv`, partsOf(store, run.id, i, t, hash));
      tables.push({ table: t.table, rows: t.rows, sha256: hash.digest("hex"), columns: t.columns, file: `tables/${t.table}.csv` });
    }
    const order = restoreOrder(
      p.tables.map((t) => t.table),
      await deps.catalog(db).parents(),
    );
    await zip.addEntry("schema.json", [JSON.stringify({ format: "KCG ERP backup v1", tables: p.schema }, null, 2)]);
    const counter = { n: 0 };
    await zip.addEntry("storage-objects.csv", storageManifest(db, counter));
    const m = manifest({
      runId: run.id,
      day: run.backup_date,
      startedAt,
      finishedAt: new Date(now()).toISOString(),
      appVersion: process.env.npm_package_version ?? "0.1.0",
      commit: process.env.VERCEL_GIT_COMMIT_SHA ?? null,
      tables,
      restoreOrder: order,
      excluded: exclusionList(),
      unlistedTables: p.unlisted,
      storageObjects: counter.n,
    });
    await zip.addEntry("manifest.json", [JSON.stringify(m, null, 2)]);
    await zip.addEntry("RESTORE.txt", [RESTORE_TEXT(order)]);
    const size = await zip.finish();
    ws.end();
    await once(ws, "finish");

    const md5 = await fileMd5(file);
    const parent = await ensureFolderPath(db, token, backupFolder(run.backup_date));
    const fh = await fsp.open(file, "r");
    try {
      for (;;) {
        p.uploadAttempts++;
        try {
          const up = await uploadLargeFile(token, {
            name: backupFileName(run.backup_date),
            parentId: parent,
            mimeType: "application/zip",
            appProperties: { erpBackup: "1", runId: run.id, backupDate: run.backup_date },
            size,
            read: async (start, length) => {
              const buf = Buffer.alloc(length);
              await fh.read(buf, 0, length, start);
              return buf;
            },
          });
          if (up.md5Checksum && up.md5Checksum.toLowerCase() === md5) {
            await saveRun(db, run.id, { drive_file_id: up.id, md5, bytes: size, file_name: backupFileName(run.backup_date), progress: p, error: null });
            run.drive_file_id = up.id;
            return "uploaded";
          }
          // A file whose checksum doesn't match is never kept: to the trash, then try again.
          try {
            await trashFile(token, up.id);
          } catch {
            // best effort
          }
          throw new Error("Drive's checksum didn't match the backup file.");
        } catch (e) {
          const err = safeError(e);
          if (p.uploadAttempts >= UPLOAD_ATTEMPTS) {
            await saveRun(db, run.id, { progress: p, error: `Upload failed after ${UPLOAD_ATTEMPTS} attempts: ${err}`.slice(0, 300) });
            return "failed";
          }
          await saveRun(db, run.id, { progress: p, error: err });
          await deps.sleep(1000 * 2 ** (p.uploadAttempts - 1));
        }
      }
    } finally {
      await fh.close();
    }
  } finally {
    ws.destroy();
    await fsp.rm(file, { force: true }).catch(() => undefined);
  }
}

async function retentionStep(db: Db, run: BackupRun, token: string) {
  const { data, error } = await db.from("backup_runs").select("id, backup_date, drive_file_id, status, deleted_from_drive_at");
  if (error) throw new Error(`Could not read past backups: ${error.message}`);
  // Only the app's own verified backups (recorded here with a Drive id) are ever considered.
  const own = ((data ?? []) as Array<{ id: string; backup_date: string; drive_file_id: string | null; status: string; deleted_from_drive_at: string | null }>).filter(
    (r) => r.drive_file_id && !r.deleted_from_drive_at && (r.status === "succeeded" || r.status === "partial" || r.id === run.id),
  );
  const toDelete = new Set(retentionDeletes(own.map((r) => ({ id: r.id, date: dayKey(r.backup_date) })), run.backup_date));
  for (const r of own) {
    if (!toDelete.has(r.id) || r.id === run.id) continue;
    try {
      await trashFile(token, r.drive_file_id!);
      await db.from("backup_runs").update({ deleted_from_drive_at: new Date().toISOString() }).eq("id", r.id);
    } catch (e) {
      run.progress.warnings.push(`Retention: couldn't move the ${r.backup_date} backup to the trash (${safeError(e)}).`.slice(0, 300));
    }
  }
}

async function documentsStep(db: Db, run: BackupRun, token: string, timeLeft: () => number): Promise<boolean> {
  const p = run.progress;
  const d = (p.documents ??= { afterBucket: "", afterName: "", copied: 0, updated: 0, unchanged: 0, skipped: [], failed: [] });
  const cat = deps.catalog(db);
  while (timeLeft() > 15_000) {
    const page = await cat.storageObjects(COMPLIANCE_BUCKETS, d.afterBucket, d.afterName, DOC_PAGE);
    if (!page.length) return true;
    for (const o of page) {
      if (timeLeft() < 10_000) return false;
      const label = `${o.bucket_id}/${o.name}`;
      try {
        if (o.size > DOCUMENT_MAX_BYTES) {
          d.skipped.push({ path: label, size: o.size });
        } else {
          const { data: have } = await db.from("backup_document_copies").select("id, etag, size, drive_file_id").eq("bucket", o.bucket_id).eq("path", o.name).maybeSingle();
          if (have && have.etag === o.etag && Number(have.size) === Number(o.size)) {
            d.unchanged++;
          } else {
            const bytes = await deps.downloadDocument(db, o.bucket_id, o.name);
            if (!bytes) throw new Error("The file couldn't be read from storage.");
            if (have) {
              await replaceContent(token, have.drive_file_id, bytes, mimeOf(o.name));
              await db.from("backup_document_copies").update({ etag: o.etag, size: o.size, copied_at: new Date().toISOString() }).eq("id", have.id);
              d.updated++;
            } else {
              const parent = await ensureFolderPath(db, token, [...DOCUMENTS_FOLDER, o.bucket_id]);
              const up = await uploadPdf(token, { name: documentFileName(o.name), parentId: parent, bytes, mimeType: mimeOf(o.name), appProperties: { erpDocument: "1", bucket: o.bucket_id } });
              const { error } = await db.from("backup_document_copies").insert({ bucket: o.bucket_id, path: o.name, etag: o.etag, size: o.size, drive_file_id: up.id });
              if (error) throw new Error(`Copied, but not recorded: ${error.message}`);
              d.copied++;
            }
          }
        }
      } catch (e) {
        if (d.failed.length < 50) d.failed.push({ path: label, error: safeError(e) });
      }
      d.afterBucket = o.bucket_id;
      d.afterName = o.name;
    }
    await saveRun(db, run.id, { progress: p });
    if (page.length < DOC_PAGE) return true;
  }
  return false;
}

// --- One call ----------------------------------------------------------------------------------
export async function backupStep(db: Db, opts: { trigger: "cron" | "manual"; now?: () => number; budgetMs?: number }): Promise<StepResult> {
  const now = opts.now ?? deps.now;
  const started = now();
  const timeLeft = () => (opts.budgetMs ?? deps.budgetMs) - (now() - started);
  let leased = false;
  let run: BackupRun | null = null;
  try {
    const s = await loadBackupSettings(db);
    if (!s?.enabled) return { status: "disabled" };
    const conn = await loadConnection(db);
    if (conn?.status !== "connected") return { status: "not_connected" };
    const config = deps.config();
    if (!config) return { status: "not_configured" };
    const { data: got, error: leaseErr } = await db.rpc("claim_backup_lease", { p_hold_seconds: 330 });
    if (leaseErr) throw new Error(`Could not start the backup: ${leaseErr.message}`);
    if (got !== true) return { status: "busy" };
    leased = true;

    const today = nyDateKey(new Date(now()));
    const { data: running } = await db.from("backup_runs").select("*").eq("status", "running").limit(1);
    run = ((running ?? []) as BackupRun[])[0] ?? null;
    if (!run) {
      if (opts.trigger === "cron") {
        const { data: doneToday } = await db.from("backup_runs").select("id, status").eq("backup_date", today);
        if (((doneToday ?? []) as Array<{ status: string }>).some((r) => r.status === "succeeded" || r.status === "partial")) return { status: "idle" };
      }
      const progress = await newProgress(db);
      const { data: created, error } = await db
        .from("backup_runs")
        .insert({ backup_date: today, trigger: opts.trigger, status: "running", tables_total: progress.tables.length, progress })
        .select("*")
        .single();
      if (error) throw new Error(`Could not start the backup: ${error.message}`);
      run = created as BackupRun;
    }
    run.backup_date = dayKey(run.backup_date);
    const token = await getAccessToken(db, config);
    if (!token) return { status: "not_connected", runId: run.id };
    const p = run.progress;

    if (p.phase === "export") await exportStep(db, run, timeLeft);
    if (p.phase === "package") {
      if (timeLeft() < PACKAGE_MIN_MS) return { status: "continue", runId: run.id };
      const r = await packageStep(db, run, token, now);
      if (r === "failed") {
        await saveRun(db, run.id, { status: "failed", finished_at: new Date(now()).toISOString() });
        return { status: "failed", runId: run.id, error: "upload" };
      }
      if (r === "uploaded") {
        await db.from("backup_settings").update({ last_success_at: new Date(now()).toISOString() }).eq("id", 1);
        const store = deps.parts(db);
        const paths: string[] = [];
        p.tables.forEach((t, i) => {
          for (let k = 0; k < t.parts; k++) paths.push(partPath(run!.id, i, t.table, k));
        });
        await store.remove(paths).catch(() => undefined);
        p.phase = "retention";
        await saveRun(db, run.id, { progress: p });
      }
    }
    if (p.phase === "retention") {
      await retentionStep(db, run, token);
      p.phase = isSunday(run.backup_date) ? "documents" : "done";
      await saveRun(db, run.id, { progress: p });
    }
    if (p.phase === "documents") {
      const finished = await documentsStep(db, run, token, timeLeft);
      if (!finished) return { status: "continue", runId: run.id };
      p.phase = "done";
      await saveRun(db, run.id, { progress: p, documents_result: p.documents });
      await db.from("backup_settings").update({ last_documents_result: { ...p.documents, run_id: run.id, finished_at: new Date(now()).toISOString() } }).eq("id", 1);
    }
    if (p.phase === "done") {
      const partial = (p.documents?.failed.length ?? 0) > 0;
      await saveRun(db, run.id, { status: partial ? "partial" : "succeeded", finished_at: new Date(now()).toISOString(), error: partial ? "Some compliance documents couldn't be copied." : null });
      return { status: "done", runId: run.id };
    }
    return { status: "continue", runId: run.id };
  } catch (e) {
    const err = safeError(e);
    console.error(`[backup] ${err}`);
    if (run) await saveRun(db, run.id, { status: "failed", finished_at: new Date(now()).toISOString(), error: err }).catch(() => undefined);
    return { status: "failed", runId: run?.id, error: err };
  } finally {
    if (leased) {
      try {
        await db.rpc("release_backup_lease");
      } catch {
        // the lease expires on its own
      }
    }
  }
}

/** The tables never exported (for the card). */
export const excludedSummary = () => ({ tables: EXCLUDED_TABLES, items: exclusionList() });
