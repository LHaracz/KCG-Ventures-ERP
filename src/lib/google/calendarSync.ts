/**
 * Google Calendar sync (server). One-way: builds the events the ERP wants
 * from the database, diffs them against calendar_event_links by content
 * hash, then creates, updates and deletes events on the app-created
 * "KCG ERP Operations" calendar. It only ever changes events it created
 * (listed in calendar_event_links, tagged with erpSource/erpId). One run
 * does at most MAX_OPS_PER_RUN changes within RUN_BUDGET_MS (well under
 * Vercel's 300 seconds); the rest continue on the next run. Never throws.
 */
import { BUSINESS_LABEL, isBusinessKey } from "@/lib/businessProfiles/profile";
import { baseUrlFrom } from "@/lib/teamAlerts/teamAlerts";
import { getAccessToken, loadConnection } from "./connection";
import { createCalendar, deleteEvent, findCalendarByName, getCalendar, insertEvent, isGone, updateEvent } from "./calendarApi";
import {
  CALENDAR_NAME,
  CALENDAR_TIME_ZONE,
  CATEGORIES,
  diffEvents,
  desiredEvents,
  eventBody,
  eventHash,
  hasCalendarScope,
  type Category,
  type DesiredEvent,
  type Enabled,
  type LinkRow,
  type SourceData,
} from "./calendarPure";
import { nyDateKey, safeError, tokenConfigFrom, type GoogleConfig } from "./pure";

/* eslint-disable @typescript-eslint/no-explicit-any -- Supabase client */
type Db = any;

export const MAX_OPS_PER_RUN = 200;
export const RUN_BUDGET_MS = 120_000;
const MAX_FAILURES_KEPT = 20;

export type CalendarSettings = {
  id: number;
  calendar_id: string | null;
  calendar_name: string;
  enabled: boolean;
  last_sync_started_at: string | null;
  last_sync_at: string | null;
  last_result: SyncResult | null;
} & Record<Category, boolean>;
export type SyncFailure = { source_type: string; source_id: string; title: string; error: string };
export type SyncResult = { created: number; updated: number; deleted: number; failed: number; unchanged: number; remaining: number; failures: SyncFailure[]; error?: string };
export type SyncStatus = "ok" | "disabled" | "not_connected" | "needs_permission" | "not_configured" | "busy" | "error";
export type SyncOutcome = { status: SyncStatus; result?: SyncResult };

let configFor: () => GoogleConfig | null = () => tokenConfigFrom(process.env);
/** Tests: the Google client settings. */
export function setCalendarConfigForTests(fn: (() => GoogleConfig | null) | null) {
  configFor = fn ?? (() => tokenConfigFrom(process.env));
}

export async function loadCalendarSettings(db: Db): Promise<CalendarSettings | null> {
  const { data, error } = await db.from("google_calendar_settings").select("*").eq("id", 1).maybeSingle();
  if (error) throw new Error(`Could not read the calendar settings: ${error.message}`);
  return (data as CalendarSettings | null) ?? null;
}
export async function saveCalendarSettings(db: Db, patch: Partial<Record<Category | "enabled", boolean>>) {
  const allowed: Record<string, boolean> = {};
  for (const k of ["enabled", ...CATEGORIES] as const) if (typeof patch[k] === "boolean") allowed[k] = patch[k] as boolean;
  const { error } = await db.from("google_calendar_settings").update({ ...allowed, updated_at: new Date().toISOString() }).eq("id", 1);
  if (error) throw new Error(`Could not save the calendar settings: ${error.message}`);
}

/** The rows the sync reads (no personal columns). */
async function loadSources(db: Db): Promise<SourceData> {
  const rows = async (table: string, cols: string) => {
    const { data, error } = await db.from(table).select(cols);
    if (error) throw new Error(`Could not read ${table}: ${error.message}`);
    return (data ?? []) as any[];
  };
  const [cycles, launchTasks, launches, leads, pos, invoices, growEvents, posts, bps, cps] = await Promise.all([
    rows("production_cycles", "id, business_type, start_date, end_date, harvest_date, status, completed_at"),
    rows("launch_tasks", "id, launch_id, title, due_date, status, archived_at"),
    rows("launches", "id, name, status, archived_at"),
    rows("leads", "id, name, next_follow_up_date, status, archived_at"),
    rows("purchase_orders", "id, po_number, needed_by_date, status, deleted_at, company_profile_id"),
    rows("invoices", "id, invoice_number, due_date, deleted_at, company_profile_id, retailer_snapshot"),
    rows("schedule_events", "id, event_type, title, start_at, business_type, production_cycle_id"),
    rows("content_posts", "id, title, business, platform, scheduled_date, status, archived_at"),
    rows("business_profiles", "business_key, company_profile_id").catch(() => []),
    rows("company_profiles", "id, display_name").catch(() => []),
  ]);
  const businessOf = new Map<string, string>();
  for (const c of cps) if (c.display_name) businessOf.set(String(c.id), String(c.display_name));
  for (const b of bps) if (b.company_profile_id && isBusinessKey(b.business_key)) businessOf.set(String(b.company_profile_id), BUSINESS_LABEL[b.business_key as keyof typeof BUSINESS_LABEL]);
  const biz = (id: unknown) => (id ? (businessOf.get(String(id)) ?? null) : null);
  return {
    cycles,
    launchTasks,
    launches,
    leads,
    pos: pos.map((p) => ({ id: p.id, po_number: p.po_number, needed_by_date: p.needed_by_date, status: p.status, deleted_at: p.deleted_at, business: biz(p.company_profile_id) })),
    // Only the retailer's business name leaves the invoice; bill-to and ship-to details are never read.
    invoices: invoices.map((i) => ({ id: i.id, invoice_number: i.invoice_number, due_date: i.due_date, deleted_at: i.deleted_at, retailer_name: i.retailer_snapshot?.name ?? null, business: biz(i.company_profile_id) })),
    growEvents,
    posts,
  };
}

async function finish(db: Db, result: SyncResult) {
  try {
    await db.from("google_calendar_settings").update({ last_sync_at: new Date().toISOString(), last_result: result }).eq("id", 1);
  } finally {
    await db.rpc("release_calendar_sync");
  }
}

/** Finds, or creates (again, if the user deleted it), the app's calendar. Returns its id and whether old links are stale. */
async function ensureCalendar(db: Db, token: string, s: CalendarSettings): Promise<{ id: string; fresh: boolean }> {
  if (s.calendar_id) {
    const have = await getCalendar(token, s.calendar_id);
    if (have) return { id: have.id, fresh: false };
  }
  const found = s.calendar_id ? null : await findCalendarByName(token, s.calendar_name || CALENDAR_NAME);
  const cal = found ?? (await createCalendar(token, s.calendar_name || CALENDAR_NAME, CALENDAR_TIME_ZONE));
  await db.from("google_calendar_settings").update({ calendar_id: cal.id }).eq("id", 1);
  return { id: cal.id, fresh: !found };
}

export async function runCalendarSync(db: Db, opts: { today?: string; baseUrl?: string | null; now?: () => number } = {}): Promise<SyncOutcome> {
  const now = opts.now ?? Date.now;
  let claimed = false;
  const result: SyncResult = { created: 0, updated: 0, deleted: 0, failed: 0, unchanged: 0, remaining: 0, failures: [] };
  try {
    const s = await loadCalendarSettings(db);
    if (!s?.enabled) return { status: "disabled" };
    const conn = await loadConnection(db);
    if (conn?.status !== "connected") return { status: "not_connected" };
    if (!hasCalendarScope(conn.granted_scopes)) return { status: "needs_permission" };
    const config = configFor();
    if (!config) return { status: "not_configured" };

    const { data: got, error: claimErr } = await db.rpc("claim_calendar_sync", { p_hold_seconds: 300 });
    if (claimErr) throw new Error(`Could not start the sync: ${claimErr.message}`);
    if (got !== true) return { status: "busy" };
    claimed = true;
    const started = now();

    const token = await getAccessToken(db, config);
    if (!token) {
      result.error = "Google isn't connected.";
      return { status: "not_connected", result };
    }
    const cal = await ensureCalendar(db, token, s);
    if (cal.fresh) await db.from("calendar_event_links").delete().gte("last_synced_at", "1970-01-01T00:00:00Z"); // the old calendar's events are gone

    const enabled = Object.fromEntries(CATEGORIES.map((c) => [c, !!s[c]])) as Enabled;
    const desired = desiredEvents(await loadSources(db), enabled, opts.today ?? nyDateKey(new Date()), opts.baseUrl ?? baseUrlFrom(process.env) ?? "");
    const { data: linkRows, error: linkErr } = await db.from("calendar_event_links").select("source_type, source_id, google_event_id, content_hash");
    if (linkErr) throw new Error(`Could not read the calendar links: ${linkErr.message}`);
    const diff = diffEvents(desired, (linkRows ?? []) as LinkRow[]);
    result.unchanged = diff.unchanged;

    type Op = () => Promise<void>;
    const fail = (sourceType: string, sourceId: string, title: string, e: unknown) => {
      result.failed++;
      if (result.failures.length < MAX_FAILURES_KEPT) result.failures.push({ source_type: sourceType, source_id: sourceId, title: title.slice(0, 200), error: safeError(e) });
    };
    const saveLink = async (e: DesiredEvent, eventId: string) => {
      const { error } = await db
        .from("calendar_event_links")
        .upsert({ source_type: e.sourceType, source_id: e.sourceId, google_event_id: eventId, content_hash: eventHash(e), last_synced_at: new Date().toISOString() }, { onConflict: "source_type,source_id" });
      if (error) throw new Error(`Could not record the event: ${error.message}`);
    };
    const ops: Op[] = [
      ...diff.create.map((e) => async () => {
        try {
          await saveLink(e, await insertEvent(token, cal.id, eventBody(e)));
          result.created++;
        } catch (err) {
          fail(e.sourceType, e.sourceId, e.summary, err);
        }
      }),
      ...diff.update.map(({ event: e, link }) => async () => {
        try {
          try {
            await updateEvent(token, cal.id, link.google_event_id, eventBody(e));
            await saveLink(e, link.google_event_id);
          } catch (err) {
            if (!isGone(err)) throw err;
            await saveLink(e, await insertEvent(token, cal.id, eventBody(e))); // deleted in Google: make it again
          }
          result.updated++;
        } catch (err) {
          fail(e.sourceType, e.sourceId, e.summary, err);
        }
      }),
      ...diff.remove.map((link) => async () => {
        try {
          await deleteEvent(token, cal.id, link.google_event_id);
          await db.from("calendar_event_links").delete().eq("source_type", link.source_type).eq("source_id", link.source_id);
          result.deleted++;
        } catch (err) {
          fail(link.source_type, link.source_id, "Remove event", err);
        }
      }),
    ];
    let done = 0;
    for (const op of ops) {
      if (done >= MAX_OPS_PER_RUN || now() - started > RUN_BUDGET_MS) break;
      await op();
      done++;
    }
    result.remaining = ops.length - done;
    return { status: "ok", result };
  } catch (e) {
    result.error = safeError(e);
    console.error(`[calendar-sync] ${result.error}`);
    return { status: "error", result };
  } finally {
    if (claimed) {
      try {
        await finish(db, result);
      } catch (e) {
        console.error(`[calendar-sync] finish: ${safeError(e)}`);
      }
    }
  }
}
