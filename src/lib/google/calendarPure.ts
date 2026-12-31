/**
 * Google Calendar sync (pure): the calendar events the ERP wants, built from
 * plain database rows, their content hash, and the diff against what was
 * synced before. One-way: the ERP is the source; events are all-day; done,
 * cancelled, received, deleted or archived items are left out (so the sync
 * removes them). No customer names, emails, phone numbers or addresses go
 * into an event; retailer and store business names are allowed.
 */
import { createHash } from "node:crypto";

export const CALENDAR_SCOPE = "https://www.googleapis.com/auth/calendar.app.created";
export const CALENDAR_NAME = "KCG ERP Operations";
export const CALENDAR_TIME_ZONE = "America/New_York";
/** One popup the day before, at about 9 AM New York time (all-day events start at midnight: 15 hours earlier). */
export const REMINDER_MINUTES_BEFORE = 15 * 60;
/** Invoices have no paid status, so a due-date event stays this many days after the due date, then goes. */
export const INVOICE_DUE_KEEP_DAYS = 30;
/** Older items (that never got marked done) stop showing this many days after their last day. */
export const PAST_WINDOW_DAYS = 60;
export const MANAGED_NOTE = "Managed by KCG ERP. Edit in the ERP; changes made here are overwritten.";

export { CATEGORIES, CATEGORY_LABEL, CATEGORY_OF, type Category, type SourceType } from "./calendarCategories";
import type { Category, SourceType } from "./calendarCategories";

export type DesiredEvent = {
  sourceType: SourceType;
  sourceId: string;
  summary: string;
  description: string;
  /** All-day: first day, and the day after the last day (Google's end date is exclusive). */
  startDate: string;
  endDateExclusive: string;
};

// --- Dates (YYYY-MM-DD strings; no clocks or time zones involved) ------------------------------
const DATE_RE = /^\d{4}-\d{2}-\d{2}/;
/** The day the ERP shows for a stored date or timestamp: its first 10 characters (as the ERP's own date helpers do). */
export function dayOf(v: string | Date | null | undefined): string | null {
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.toISOString().slice(0, 10);
  return v && DATE_RE.test(v) ? v.slice(0, 10) : null;
}
export function addDaysKey(day: string, n: number): string {
  const [y, m, d] = day.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return t.toISOString().slice(0, 10);
}
const shortDate = (day: string) => {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" });
};

// --- Text ---------------------------------------------------------------------------------------
const clean = (s: string | null | undefined, max = 80) =>
  String(s ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max)
    .trim();
const tag = (business: string | null | undefined) => {
  const b = clean(business, 40);
  return b ? `[${b}] ` : "";
};
export function businessLabel(v: string | null | undefined): string | null {
  const s = String(v ?? "").toLowerCase();
  if (s === "botaniqals") return "BotanIQals";
  if (s === "minileaf") return "MiniLeaf";
  return v ? clean(v, 40) : null;
}
function describe(line: string, link: string): string {
  return `${clean(line, 200)}\n${link}\n\n${MANAGED_NOTE}`;
}

// --- Source rows (only the columns the sync reads; no personal fields) ------------------------
export type CycleRow = { id: string; business_type: string | null; start_date: string | null; end_date: string | null; harvest_date: string | null; status: string | null; completed_at: string | null };
export type LaunchTaskRow = { id: string; launch_id: string; title: string; due_date: string | null; status: string; archived_at: string | null };
export type LaunchRow = { id: string; name: string; status: string; archived_at: string | null };
export type LeadRow = { id: string; name: string; next_follow_up_date: string | null; status: string; archived_at: string | null };
export type PoRow = { id: string; po_number: string; needed_by_date: string | null; status: string | null; deleted_at: string | null; business: string | null };
export type InvoiceRow = { id: string; invoice_number: string; due_date: string | null; deleted_at: string | null; retailer_name: string | null; business: string | null };
export type GrowEventRow = { id: string; event_type: string; title: string; start_at: string | null; business_type: string | null; production_cycle_id: string | null };
export type PostRow = { id: string; title: string; business: string | null; platform: string | null; scheduled_date: string | null; status: string; archived_at: string | null };

export type SourceData = {
  cycles: CycleRow[];
  launchTasks: LaunchTaskRow[];
  launches: LaunchRow[];
  leads: LeadRow[];
  pos: PoRow[];
  invoices: InvoiceRow[];
  growEvents: GrowEventRow[];
  posts: PostRow[];
};
export type Enabled = Record<Category, boolean>;

const DONE_CYCLE = new Set(["completed", "cancelled"]);
const DONE_TASK = new Set(["done"]);
const DONE_LAUNCH = new Set(["cancelled"]);
const DONE_LEAD = new Set(["won", "lost"]);
const DONE_PO = new Set(["received", "cancelled", "legacy"]);
const DONE_POST = new Set(["posted"]);

/** Every event the ERP wants on the calendar today, for the turned-on categories. */
export function desiredEvents(data: SourceData, enabled: Enabled, today: string, baseUrl: string): DesiredEvent[] {
  const out: DesiredEvent[] = [];
  const minLastDay = addDaysKey(today, -PAST_WINDOW_DAYS);
  const link = (path: string) => `${baseUrl.replace(/\/+$/, "")}${path}`;
  const push = (e: DesiredEvent, lastDay: string) => {
    if (lastDay < minLastDay) return;
    out.push(e);
  };
  const single = (sourceType: SourceType, sourceId: string, day: string, summary: string, description: string) =>
    push({ sourceType, sourceId, summary: clean(summary, 200), description, startDate: day, endDateExclusive: addDaysKey(day, 1) }, day);

  if (enabled.production_cycles) {
    for (const c of data.cycles) {
      if (DONE_CYCLE.has(String(c.status)) || c.completed_at) continue;
      const harvest = dayOf(c.harvest_date);
      let start = dayOf(c.start_date) ?? harvest;
      let end = dayOf(c.end_date) ?? start;
      if (!start || !end) continue;
      if (end < start) [start, end] = [end, start];
      const biz = businessLabel(c.business_type);
      const range = start === end ? shortDate(start) : `${shortDate(start)} to ${shortDate(end)}`;
      push(
        {
          sourceType: "production_cycle",
          sourceId: c.id,
          summary: clean(`${tag(biz)}Production cycle${harvest ? ` (harvest ${shortDate(harvest)})` : ""}`, 200),
          description: describe(`${biz ?? "Production"} cycle, ${range}, status ${clean(c.status, 20) || "planned"}.`, link(`/cycles/${encodeURIComponent(c.id)}/plan`)),
          startDate: start,
          endDateExclusive: addDaysKey(end, 1),
        },
        end,
      );
    }
  }

  if (enabled.tasks) {
    const launches = new Map(data.launches.map((l) => [l.id, l]));
    for (const t of data.launchTasks) {
      const day = dayOf(t.due_date);
      const l = launches.get(t.launch_id);
      if (!day || DONE_TASK.has(t.status) || t.archived_at || !l || l.archived_at || DONE_LAUNCH.has(l.status)) continue;
      single("launch_task", t.id, day, `[BotanIQals] Task due: ${clean(t.title, 120)}`, describe(`Launch task for ${clean(l.name, 120)}.`, link(`/growth/launches/${encodeURIComponent(l.id)}`)));
    }
    for (const lead of data.leads) {
      const day = dayOf(lead.next_follow_up_date);
      if (!day || DONE_LEAD.has(lead.status) || lead.archived_at) continue;
      single("lead_follow_up", lead.id, day, `[BotanIQals] Follow up: ${clean(lead.name, 120)}`, describe("Retail prospecting follow-up.", link(`/growth/prospecting/leads/${encodeURIComponent(lead.id)}`)));
    }
  }

  if (enabled.po_deliveries) {
    for (const po of data.pos) {
      const day = dayOf(po.needed_by_date);
      if (!day || po.deleted_at || DONE_PO.has(String(po.status))) continue;
      const num = clean(po.po_number, 40);
      single("po_delivery", po.id, day, `${tag(po.business)}${/\bPO\b/i.test(num) ? num : `PO ${num}`} delivery`, describe(`Purchase order ${clean(po.po_number, 40)} is needed by this date.`, link(`/inventory/purchase-orders/${encodeURIComponent(po.id)}`)));
    }
  }

  if (enabled.invoice_due) {
    for (const inv of data.invoices) {
      const day = dayOf(inv.due_date);
      // No paid status exists: keep the event until INVOICE_DUE_KEEP_DAYS after the due date; a deleted invoice goes now.
      if (!day || inv.deleted_at || addDaysKey(day, INVOICE_DUE_KEEP_DAYS) < today) continue;
      const retailer = clean(inv.retailer_name, 80);
      single(
        "invoice_due",
        inv.id,
        day,
        `${tag(inv.business)}Invoice ${clean(inv.invoice_number, 40)} due`,
        describe(`Invoice ${clean(inv.invoice_number, 40)}${retailer ? ` to ${retailer}` : ""} is due. The calendar can't tell when it's paid.`, link(`/fulfillment/retail/invoices/${encodeURIComponent(inv.id)}`)),
      );
    }
  }

  if (enabled.grow_schedule) {
    const cycles = new Map(data.cycles.map((c) => [c.id, c]));
    for (const e of data.growEvents) {
      if (e.event_type !== "sow" && e.event_type !== "harvest") continue;
      if (String(e.business_type).toLowerCase() !== "minileaf") continue;
      const c = e.production_cycle_id ? cycles.get(e.production_cycle_id) : undefined;
      if (c && (DONE_CYCLE.has(String(c.status)) || c.completed_at)) continue;
      const day = dayOf(e.start_at);
      if (!day) continue;
      const crop = clean(e.title.replace(/^(sow|harvest)\s*:?\s*/i, ""), 80) || "Microgreens";
      const what = e.event_type === "sow" ? "Sow" : "Harvest";
      single(e.event_type === "sow" ? "grow_sow" : "grow_harvest", e.id, day, `[MiniLeaf] ${what}: ${crop}`, describe(`${what} ${crop}.`, link("/schedule")));
    }
  }

  if (enabled.marketing_posts) {
    for (const p of data.posts) {
      const day = dayOf(p.scheduled_date);
      if (!day || DONE_POST.has(p.status) || p.archived_at) continue;
      const biz = p.business === "brand" ? "KCG" : businessLabel(p.business);
      single("marketing_post", p.id, day, `${tag(biz)}Post: ${clean(p.title, 120)}`, describe(`${clean(p.platform, 20) || "Social"} post, status ${clean(p.status, 20)}.`, link("/growth/marketing")));
    }
  }
  return out;
}

// --- The Google event body, hash and diff ------------------------------------------------------
export function eventBody(e: DesiredEvent) {
  return {
    summary: e.summary,
    description: e.description,
    start: { date: e.startDate },
    end: { date: e.endDateExclusive },
    transparency: "transparent",
    reminders: { useDefault: false, overrides: [{ method: "popup", minutes: REMINDER_MINUTES_BEFORE }] },
    extendedProperties: { private: { erpSource: e.sourceType, erpId: e.sourceId } },
  };
}
/** Changes whenever anything sent to Google changes (so an unchanged item makes no call). */
export const eventHash = (e: DesiredEvent) => createHash("sha256").update(JSON.stringify(eventBody(e))).digest("hex");

export type LinkRow = { source_type: string; source_id: string; google_event_id: string; content_hash: string };
export type Diff = {
  create: DesiredEvent[];
  update: Array<{ event: DesiredEvent; link: LinkRow }>;
  remove: LinkRow[];
  unchanged: number;
};
export const linkKey = (sourceType: string, sourceId: string) => `${sourceType}:${sourceId}`;

export function diffEvents(desired: readonly DesiredEvent[], links: readonly LinkRow[]): Diff {
  const byKey = new Map(links.map((l) => [linkKey(l.source_type, l.source_id), l]));
  const wanted = new Set<string>();
  const d: Diff = { create: [], update: [], remove: [], unchanged: 0 };
  for (const e of desired) {
    const key = linkKey(e.sourceType, e.sourceId);
    if (wanted.has(key)) continue;
    wanted.add(key);
    const link = byKey.get(key);
    if (!link) d.create.push(e);
    else if (link.content_hash !== eventHash(e)) d.update.push({ event: e, link });
    else d.unchanged++;
  }
  for (const l of links) if (!wanted.has(linkKey(l.source_type, l.source_id))) d.remove.push(l);
  return d;
}

export const hasCalendarScope = (granted: string | null | undefined) => String(granted ?? "").split(/\s+/).includes(CALENDAR_SCOPE);
