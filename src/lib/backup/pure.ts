/**
 * Nightly backup (pure): CSV encoding for restore (exact values, no formula
 * escaping), dropping excluded columns and JSON keys, the restore order
 * (parents before children), retention selection, the stale check, names
 * and the manifest. No I/O.
 */
import { createHash } from "node:crypto";
import { excludedColumnsOf, jsonKeepOf } from "./tables";

export const BACKUP_FOLDER = ["KCG ERP", "Backups"] as const;
export const DOCUMENTS_FOLDER = ["KCG ERP", "Backups", "Documents"] as const;
/** The buckets that hold compliance records (copied weekly, on Sundays). */
export const COMPLIANCE_BUCKETS = ["log-entry-docs", "sops"] as const;
export const PARTS_BUCKET = "erp-backup-parts";
export const DOCUMENT_MAX_BYTES = 50 * 1024 * 1024;
export const PAGE_ROWS = 1000;
/** Retention (fixed, not editable): every backup for 30 days; the first of each month for 12 months. */
export const KEEP_DAILY_DAYS = 30;
export const KEEP_MONTHLY_MONTHS = 12;
/** The newest migration this code expects (recorded in the manifest). */
export const MIGRATION_VERSION = "nightly_backups.sql";

// --- CSV -----------------------------------------------------------------------------------------
/**
 * One field: null is an empty, unquoted field; everything else that is
 * empty or holds a comma, quote, CR/LF or edge spaces is quoted, with quotes
 * doubled. Objects and arrays are JSON. No formula escaping: values are
 * exact, for restore.
 */
export function csvField(v: unknown): string {
  if (v === null || v === undefined) return "";
  let s: string;
  if (typeof v === "string") s = v;
  else if (typeof v === "number" || typeof v === "bigint" || typeof v === "boolean") s = String(v);
  else if (v instanceof Date) s = v.toISOString();
  else s = JSON.stringify(v);
  return s === "" || /[",\r\n]/.test(s) || /^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
export const csvLine = (values: readonly unknown[]) => `${values.map(csvField).join(",")}\r\n`;

/** Reads a CSV made by csvLine back (to prove round trips in tests and for restore tools). null stays distinct from "". */
export function parseCsv(text: string): Array<Array<string | null>> {
  const rows: Array<Array<string | null>> = [];
  let row: Array<string | null> = [];
  let i = 0;
  while (i < text.length) {
    if (text[i] === '"') {
      let v = "";
      i++;
      for (;;) {
        if (text[i] === '"' && text[i + 1] === '"') {
          v += '"';
          i += 2;
        } else if (text[i] === '"') {
          i++;
          break;
        } else v += text[i++];
      }
      row.push(v);
    } else {
      let j = i;
      while (j < text.length && text[j] !== "," && text[j] !== "\r" && text[j] !== "\n") j++;
      const v = text.slice(i, j);
      row.push(v === "" ? null : v);
      i = j;
    }
    if (text[i] === ",") {
      i++;
      if (i === text.length) {
        row.push(null);
        rows.push(row);
        row = [];
      }
    } else {
      if (text[i] === "\r") i++;
      if (text[i] === "\n") i++;
      rows.push(row);
      row = [];
    }
  }
  return rows;
}

/** The columns exported for a table: its live columns without the excluded ones. */
export const exportColumns = (table: string, columns: readonly string[]) => {
  const ex = excludedColumnsOf(table);
  return columns.filter((c) => !ex.has(c));
};

/** A row ready for CSV: excluded columns dropped (again), JSON columns trimmed to their kept keys. */
export function sanitizeRow(table: string, row: Record<string, unknown>, columns: readonly string[]): unknown[] {
  const ex = excludedColumnsOf(table);
  const keep = jsonKeepOf(table);
  return columns.filter((c) => !ex.has(c)).map((c) => {
    const v = row[c];
    const k = keep.find((j) => j.column === c);
    if (k && v && typeof v === "object" && !Array.isArray(v)) {
      const out: Record<string, unknown> = {};
      for (const key of k.keep) if (key in (v as Record<string, unknown>)) out[key] = (v as Record<string, unknown>)[key];
      return out;
    }
    if (k && typeof v === "string") {
      try {
        const parsed = JSON.parse(v) as Record<string, unknown>;
        const out: Record<string, unknown> = {};
        for (const key of k.keep) if (parsed && key in parsed) out[key] = parsed[key];
        return out;
      } catch {
        return null; // unreadable: never pass it through
      }
    }
    return v;
  });
}

/** One page of a table as CSV (the header only on the first page). */
export function csvPage(table: string, columns: readonly string[], rows: ReadonlyArray<Record<string, unknown>>, withHeader: boolean): string {
  const cols = exportColumns(table, columns);
  let out = withHeader ? csvLine(cols) : "";
  for (const r of rows) out += csvLine(sanitizeRow(table, r, cols));
  return out;
}

// --- Restore order ----------------------------------------------------------------------------------
/** Parents before children (foreign keys); cycles and the rest alphabetically at the end. */
export function restoreOrder(tables: readonly string[], parents: ReadonlyArray<{ child: string; parent: string }>): string[] {
  const set = new Set(tables);
  const deps = new Map<string, Set<string>>(tables.map((t) => [t, new Set<string>()]));
  for (const { child, parent } of parents) if (set.has(child) && set.has(parent) && child !== parent) deps.get(child)!.add(parent);
  const out: string[] = [];
  const done = new Set<string>();
  let progressed = true;
  while (progressed) {
    progressed = false;
    for (const t of [...tables].sort()) {
      if (done.has(t)) continue;
      if ([...deps.get(t)!].every((p) => done.has(p))) {
        out.push(t);
        done.add(t);
        progressed = true;
      }
    }
  }
  for (const t of [...tables].sort()) if (!done.has(t)) out.push(t);
  return out;
}

// --- Retention ----------------------------------------------------------------------------------
export type RetainedBackup = { id: string; date: string };
const monthsBetween = (a: string, b: string) => (Number(b.slice(0, 4)) - Number(a.slice(0, 4))) * 12 + (Number(b.slice(5, 7)) - Number(a.slice(5, 7)));
function addDays(day: string, n: number) {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
/**
 * Which of the app's own backups to move to the trash: older than 30 days,
 * except the first backup of each month, which is kept for 12 months. Only
 * the backups passed in (the app's own records) are ever considered.
 */
export function retentionDeletes(backups: readonly RetainedBackup[], today: string): string[] {
  const firstOfMonth = new Map<string, RetainedBackup>();
  for (const b of [...backups].sort((x, y) => (x.date === y.date ? x.id.localeCompare(y.id) : x.date.localeCompare(y.date)))) {
    const m = b.date.slice(0, 7);
    if (!firstOfMonth.has(m)) firstOfMonth.set(m, b);
  }
  const dailyCutoff = addDays(today, -KEEP_DAILY_DAYS);
  return backups
    .filter((b) => {
      if (b.date > dailyCutoff) return false;
      const isFirst = firstOfMonth.get(b.date.slice(0, 7))?.id === b.id;
      return !(isFirst && monthsBetween(b.date, today) < KEEP_MONTHLY_MONTHS);
    })
    .map((b) => b.id);
}

// --- Stale ----------------------------------------------------------------------------------------
export { isStaleBrowser as isStale, STALE_HOURS } from "./stale";

// --- Names --------------------------------------------------------------------------------------
export const safeName = (s: string, max = 150) =>
  s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^A-Za-z0-9 ._-]/g, " ").replace(/\s+/g, " ").trim().slice(0, max).trim();
export const backupFileName = (day: string) => `erp-backup-${day}.zip`;
export const backupFolder = (day: string) => [...BACKUP_FOLDER, day.slice(0, 4), day.slice(5, 7)];
/** A storage path as one Drive file name: folders joined with " - ", letters, digits, spaces and . _ - only. */
export const documentFileName = (path: string) => safeName(path.split("/").filter(Boolean).join(" - "), 200) || "document";
export const isSunday = (day: string) => new Date(`${day}T12:00:00Z`).getUTCDay() === 0;

export const sha256Hex = (s: string | Uint8Array) => createHash("sha256").update(s).digest("hex");

// --- Manifest and RESTORE.txt --------------------------------------------------------------------------
export type ManifestTable = { table: string; rows: number; sha256: string; columns: string[]; file: string };
export function manifest(m: {
  runId: string;
  day: string;
  startedAt: string;
  finishedAt: string;
  appVersion: string;
  commit: string | null;
  tables: ManifestTable[];
  restoreOrder: string[];
  excluded: Array<{ table: string; column: string | null; reason: string }>;
  unlistedTables: string[];
  storageObjects: number;
}) {
  const ny = (iso: string) => new Date(iso).toLocaleString("en-US", { timeZone: "America/New_York", dateStyle: "medium", timeStyle: "long" });
  return {
    format: "KCG ERP backup v1",
    run_id: m.runId,
    backup_date: m.day,
    started_utc: m.startedAt,
    finished_utc: m.finishedAt,
    started_new_york: ny(m.startedAt),
    finished_new_york: ny(m.finishedAt),
    app_version: m.appVersion,
    app_commit: m.commit,
    migration_version: MIGRATION_VERSION,
    tables: m.tables,
    restore_order: m.restoreOrder,
    excluded: m.excluded,
    unlisted_tables_not_exported: m.unlistedTables,
    storage_manifest: { file: "storage-objects.csv", objects: m.storageObjects },
  };
}

export const RESTORE_TEXT = (order: readonly string[]) => `KCG ERP backup: how it's laid out and how to restore it

tables/<table>.csv   One file per table. UTF-8, comma separated, CRLF line ends,
                     first line is the column names. Values are exact: an empty
                     unquoted field is NULL, "" (two quotes) is an empty string,
                     quotes inside values are doubled. JSON and array columns hold
                     JSON text. Timestamps are ISO 8601 (UTC offsets included).
schema.json          Every exported table's columns, types, nullability and
                     primary key.
manifest.json        Row counts and a SHA-256 checksum of each CSV, what was left
                     out on purpose (secrets and customer personal data), the app
                     and migration versions, and the run's times (UTC and New York).
storage-objects.csv  Every file in storage (bucket, path, size, checksum, updated).
                     Compliance files (COAs, SOP PDFs) are copied weekly to
                     KCG ERP / Backups / Documents in Google Drive.

To restore:
1. Create the schema by running the migrations from the repository (same
   migration version as in manifest.json) on an empty database.
2. Load the CSV files in this order, parents before children, so foreign keys
   are satisfied (for example with psql: \\copy <table> FROM '<table>.csv'
   WITH (FORMAT csv, HEADER true)):
${order.map((t, i) => `   ${String(i + 1).padStart(3, " ")}. ${t}`).join("\n")}
3. Columns left out on purpose (see manifest.json "excluded") come back as
   NULL; Shopify remains the source for customer names and addresses.
4. Check the row counts and checksums against manifest.json.
`;
