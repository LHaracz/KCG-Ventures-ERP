/** Browser calls for the Google Workspace page (admin-only routes, bearer token). */
import type { PublicConnection } from "./connection";
import type { ArchiveSummary } from "./archive";
import type { DocType } from "./pure";
import type { Category } from "./calendarPure";
import type { SyncOutcome, SyncResult } from "./calendarSync";

type SessionSource = { auth: { getSession: () => Promise<{ data: { session: { access_token?: string } | null } }> } };
export type GoogleStatus = { configured: boolean; missing: string[]; redirectUri: string | null; connection: PublicConnection | null; archive: ArchiveSummary; adLibrary?: { count: number; bytes: number; quota: { usage: number; limit: number | null } | null } | null };
export type Toggles = { archive_purchase_orders: boolean; archive_invoices: boolean; archive_line_sheets: boolean };

async function call<T>(sb: SessionSource, path: string, init: RequestInit = {}): Promise<T> {
  const {
    data: { session },
  } = await sb.auth.getSession();
  if (!session?.access_token) throw new Error("Your session has expired. Sign in again.");
  const res = await fetch(path, { ...init, headers: { Authorization: `Bearer ${session.access_token}`, "Content-Type": "application/json", ...(init.headers ?? {}) } });
  const body = (await res.json().catch(() => ({}))) as { error?: string } & T;
  if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status}).`);
  return body;
}

export const loadGoogleStatus = (sb: SessionSource) => call<GoogleStatus>(sb, "/api/google/status");
export const disconnectGoogle = (sb: SessionSource) => call<{ ok: true }>(sb, "/api/google/disconnect", { method: "POST" });
export const saveArchiveToggles = (sb: SessionSource, t: Toggles) => call<Toggles>(sb, "/api/google/archive/settings", { method: "PUT", body: JSON.stringify(t) });
export const retryArchive = (sb: SessionSource, id?: string) => call<{ tried: number; uploaded: number; failed: number }>(sb, "/api/google/archive/retry", { method: "POST", body: JSON.stringify(id ? { id } : {}) });
export const backfillCount = (sb: SessionSource) => call<{ byType: Record<DocType, number>; total: number }>(sb, "/api/google/archive/backfill");
export const backfillNext = (sb: SessionSource) => call<{ processed: number; uploaded: number; failed: number; remaining: number }>(sb, "/api/google/archive/backfill", { method: "POST" });

// --- Calendar ---------------------------------------------------------------------------------
export type CalendarState = {
  settings: ({ enabled: boolean; calendar_name: string; has_calendar: boolean; last_sync_at: string | null; last_result: SyncResult | null } & Record<Category, boolean>) | null;
  connected: boolean;
  permission: boolean;
};
export const loadCalendar = (sb: SessionSource) => call<CalendarState>(sb, "/api/google/calendar");
export const saveCalendar = (sb: SessionSource, patch: Partial<Record<Category | "enabled", boolean>>) => call<CalendarState>(sb, "/api/google/calendar", { method: "PUT", body: JSON.stringify(patch) });
export const syncCalendarNow = (sb: SessionSource) => call<SyncOutcome>(sb, "/api/google/calendar/sync-now", { method: "POST" });

// --- Fix file names ---------------------------------------------------------------------------
export const renamePreview = (sb: SessionSource) => call<{ total: number; examples: Array<{ from: string; to: string }> }>(sb, "/api/google/archive/rename");
export const renameNext = (sb: SessionSource, skip: string[]) =>
  call<{ processed: number; renamed: number; failed: number; remaining: number; failures: Array<{ id: string; name: string; error: string }> }>(sb, "/api/google/archive/rename", { method: "POST", body: JSON.stringify({ skip }) });

// --- Backups ----------------------------------------------------------------------------------
export type BackupRunRow = {
  id: string;
  backup_date: string;
  started_at: string;
  finished_at: string | null;
  status: "running" | "succeeded" | "failed" | "partial";
  trigger: "cron" | "manual";
  tables_total: number;
  tables_done: number;
  rows_total: number;
  bytes: number | null;
  file_name: string | null;
  error: string | null;
  phase: string | null;
  tables: Array<{ table: string; rows: number }>;
  unlisted: string[];
  warnings: string[];
  documents_result: BackupDocuments | null;
  deleted_from_drive_at: string | null;
};
export type BackupDocuments = { copied: number; updated: number; unchanged: number; skipped: Array<{ path: string; size: number }>; failed: Array<{ path: string; error: string }>; finished_at?: string };
export type BackupsState = {
  settings: { enabled: boolean; last_success_at: string | null; running: boolean; last_documents_result: BackupDocuments | null } | null;
  stale: boolean;
  connected: boolean;
  runs: BackupRunRow[];
  excluded: Array<{ table: string; column: string | null; reason: string }>;
};
export const loadBackups = (sb: SessionSource) => call<BackupsState>(sb, "/api/google/backups");
export const saveBackupsEnabled = (sb: SessionSource, enabled: boolean) => call<BackupsState>(sb, "/api/google/backups", { method: "PUT", body: JSON.stringify({ enabled }) });
export const runBackupNow = (sb: SessionSource) => call<{ accepted: true }>(sb, "/api/google/backups/run", { method: "POST" });

// --- Asset mirror -------------------------------------------------------------------------------
export type MirrorResultView = { copied: number; shortcuts: number; moved: number; renamed: number; skipped: number; failed: number; unchanged: number; remaining: number; failures: Array<{ asset_id: string; title: string; error: string }>; error?: string };
export type MirrorState = {
  settings: { enabled: boolean; confirmed_at: string | null; running: boolean; last_run_at: string | null; last_result: MirrorResultView | null } | null;
  counts: { synced: number; failed: number; skipped: number };
  bytes: number;
  failures: Array<{ asset_id: string; title: string; error: string }>;
  skipped: Array<{ asset_id: string; title: string; size_bytes: number; error: string }>;
};
export type MirrorPreview = { files: number; bytes: number; already_in_drive: number; skipped: Array<{ id: string; title: string; size_bytes: number; reason: string }> };
export const loadMirror = (sb: SessionSource) => call<MirrorState>(sb, "/api/google/asset-mirror");
export const setMirrorEnabled = (sb: SessionSource, enabled: boolean) => call<MirrorState>(sb, "/api/google/asset-mirror", { method: "PUT", body: JSON.stringify({ enabled }) });
export const previewMirror = (sb: SessionSource) => call<MirrorPreview>(sb, "/api/google/asset-mirror/preview", { method: "POST" });
export const startMirror = (sb: SessionSource) => call<{ ok: true }>(sb, "/api/google/asset-mirror/start", { method: "POST", body: JSON.stringify({ confirm: true }) });
export const runMirrorStep = (sb: SessionSource) => call<{ status: string; result?: MirrorResultView }>(sb, "/api/google/asset-mirror/run", { method: "POST" });
export const retryMirror = (sb: SessionSource) => call<{ ok: true }>(sb, "/api/google/asset-mirror/retry", { method: "POST" });
