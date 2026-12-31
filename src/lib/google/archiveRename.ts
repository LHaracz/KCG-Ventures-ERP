/**
 * "Fix file names" (server): renames archived Drive files whose stored name
 * differs from the name the current rules build (line sheets: "Line Sheet
 * {retailer} {date}" instead of the retailer's name twice). Name only: the
 * content, folders and links never change. Rows that already match are
 * skipped, so it's safe to run twice. Never throws per row.
 */
import { getAccessToken } from "./connection";
import { renameFile } from "./drive";
import { archiveFileName, parseArchiveFileName, safeError, tokenConfigFrom, typeLabelFor, type DocType, type GoogleConfig } from "./pure";

/* eslint-disable @typescript-eslint/no-explicit-any -- Supabase client */
type Db = any;

export const RENAME_CHUNK = 20;
export type RenameCandidate = { id: string; docType: DocType; from: string; to: string; fileId: string };

let configFor: () => GoogleConfig | null = () => tokenConfigFrom(process.env);
/** Tests: the Google client settings. */
export function setRenameConfigForTests(fn: (() => GoogleConfig | null) | null) {
  configFor = fn ?? (() => tokenConfigFrom(process.env));
}

async function all(db: Db, table: string, cols: string): Promise<any[]> {
  const { data, error } = await db.from(table).select(cols);
  if (error) throw new Error(`Could not read ${table}: ${error.message}`);
  return data ?? [];
}

/** Uploaded archives whose stored name differs from the name built now. */
export async function renameCandidates(db: Db): Promise<RenameCandidate[]> {
  const rows = (await all(db, "document_archives", "id, doc_type, doc_id, doc_number, version, file_name, drive_file_id, status")).filter((r) => r.status === "uploaded" && r.drive_file_id);
  if (!rows.length) return [];
  const types = new Set(rows.map((r) => r.doc_type));
  const counterparty = new Map<string, string | null>();
  if (types.has("purchase_order")) for (const p of await all(db, "purchase_orders", "id, vendor_name")) counterparty.set(`purchase_order:${p.id}`, p.vendor_name ?? null);
  if (types.has("invoice")) for (const i of await all(db, "invoices", "id, retailer_snapshot")) counterparty.set(`invoice:${i.id}`, i.retailer_snapshot?.name ?? null);
  if (types.has("line_sheet")) {
    const retailers = new Map((await all(db, "retailers", "id, name")).map((r) => [String(r.id), r.name as string]));
    for (const s of await all(db, "line_sheets", "id, retailer_id, prepared_for")) counterparty.set(`line_sheet:${s.id}`, (s.retailer_id ? retailers.get(String(s.retailer_id)) : null) ?? s.prepared_for ?? null);
  }
  const out: RenameCandidate[] = [];
  for (const r of rows) {
    const key = `${r.doc_type}:${r.doc_id}`;
    const parsed = parseArchiveFileName(String(r.file_name));
    if (!parsed || !counterparty.has(key)) continue; // can't rebuild it: leave it as it is
    const to = archiveFileName({ docNumber: String(r.doc_number), counterparty: counterparty.get(key) ?? null, date: parsed.date, version: Number(r.version), regeneratedOn: parsed.regeneratedOn, typeLabel: typeLabelFor(r.doc_type) });
    if (to !== r.file_name) out.push({ id: r.id, docType: r.doc_type, from: r.file_name, to, fileId: r.drive_file_id });
  }
  return out;
}

export type RenameChunkResult = { processed: number; renamed: number; failed: number; remaining: number; failures: Array<{ id: string; name: string; error: string }> };

/** Renames the next chunk (skipping ids that already failed in this run). */
export async function renameChunk(db: Db, opts: { skip?: readonly string[]; size?: number } = {}): Promise<RenameChunkResult> {
  const skip = new Set(opts.skip ?? []);
  const config = configFor();
  if (!config) throw new Error("Google isn't set up on the server.");
  const token = await getAccessToken(db, config);
  if (!token) throw new Error("Google isn't connected.");
  const todo = (await renameCandidates(db)).filter((c) => !skip.has(c.id));
  const chunk = todo.slice(0, opts.size ?? RENAME_CHUNK);
  const r: RenameChunkResult = { processed: chunk.length, renamed: 0, failed: 0, remaining: todo.length - chunk.length, failures: [] };
  for (const c of chunk) {
    try {
      await renameFile(token, c.fileId, c.to);
      const { error } = await db.from("document_archives").update({ file_name: c.to }).eq("id", c.id);
      if (error) throw new Error(`Renamed in Drive, but the record wasn't updated: ${error.message}`);
      r.renamed++;
    } catch (e) {
      r.failed++;
      r.failures.push({ id: c.id, name: c.from, error: safeError(e) });
    }
  }
  return r;
}
