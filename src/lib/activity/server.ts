/**
 * Activity log (server): reads for the Activity Log page and the History
 * drawer, with the service role after the route checked that the caller is
 * an admin. Before reading, parked formula lines older than the grace period
 * are settled into "Ingredients cleared" entries (no scheduled job). Read
 * only: nothing here writes, edits or deletes entries.
 */
import { HISTORY_TABLES, type ActivityRow, type HistoryKind, type PageQuery } from "./pure";

/* eslint-disable @typescript-eslint/no-explicit-any -- Supabase client */
type Db = any;

export type ActivityPage = { rows: ActivityRow[]; total: number; people: Array<{ id: string; name: string }>; all_rows: number; oldest: string | null };

async function settle(db: Db) {
  const { error } = await db.rpc("settle_activity_parks", {});
  if (error) console.warn("activity log: could not settle parked lines");
}

export async function activityPage(db: Db, q: PageQuery): Promise<ActivityPage> {
  await settle(db);
  const { data, error } = await db.rpc("activity_log_page", q);
  if (error) throw new Error(`Couldn't load the activity log (${error.message}).`);
  const d = (Array.isArray(data) ? data[0] : data) ?? {};
  return { rows: d.rows ?? [], total: Number(d.total ?? 0), people: d.people ?? [], all_rows: Number(d.all_rows ?? 0), oldest: d.oldest ?? null };
}

export async function recordHistory(db: Db, kind: HistoryKind, id: string): Promise<ActivityRow[]> {
  await settle(db);
  const { data, error } = await db.rpc("activity_log_for_record", { p_tables: [...HISTORY_TABLES[kind]], p_record_id: id, p_limit: 200 });
  if (error) throw new Error(`Couldn't load the history (${error.message}).`);
  return (Array.isArray(data) ? data : []) as ActivityRow[];
}
