// Google Calendar sync (pure) and the archive file-name builder: the events
// built per category (all-day and multi-day, exclusive end dates, titles, no
// personal data), done/cancelled removal, the invoice 30-day rule, content
// hashing and the diff; line sheet names without the retailer twice.
// Invented data only.
import { describe, expect, it } from "vitest";
import {
  INVOICE_DUE_KEEP_DAYS,
  MANAGED_NOTE,
  PAST_WINDOW_DAYS,
  REMINDER_MINUTES_BEFORE,
  addDaysKey,
  desiredEvents,
  diffEvents,
  eventBody,
  eventHash,
  hasCalendarScope,
  type Enabled,
  type SourceData,
} from "@/lib/google/calendarPure";
import { archiveFileName, parseArchiveFileName, typeLabelFor } from "@/lib/google/pure";

const TODAY = "2026-12-31";
const BASE = "https://erp.example.test";
const ALL: Enabled = { production_cycles: true, tasks: true, po_deliveries: true, invoice_due: true, grow_schedule: true, marketing_posts: true };
const empty = (): SourceData => ({ cycles: [], launchTasks: [], launches: [], leads: [], pos: [], invoices: [], growEvents: [], posts: [] });
const one = (over: Partial<SourceData>, enabled: Enabled = ALL) => desiredEvents({ ...empty(), ...over }, enabled, TODAY, BASE);

describe("events per category", () => {
  it("production cycles: multi-day, end date exclusive, business tag, link", () => {
    const [e] = one({ cycles: [{ id: "c1", business_type: "BotanIQals", start_date: "2027-01-04T00:00:00.000Z", end_date: "2027-01-08T00:00:00.000Z", harvest_date: null, status: "planned", completed_at: null }] });
    expect(e).toMatchObject({ sourceType: "production_cycle", sourceId: "c1", summary: "[BotanIQals] Production cycle", startDate: "2027-01-04", endDateExclusive: "2027-01-09" });
    expect(e.description).toContain(`${BASE}/cycles/c1/plan`);
    expect(e.description).toContain(MANAGED_NOTE);
    const [ml] = one({ cycles: [{ id: "c2", business_type: "MiniLeaf", start_date: "2027-01-05", end_date: "2027-01-05", harvest_date: "2027-01-05", status: "draft", completed_at: null }] });
    expect(ml).toMatchObject({ summary: "[MiniLeaf] Production cycle (harvest Jan 5, 2027)", startDate: "2027-01-05", endDateExclusive: "2027-01-06" });
  });
  it("tasks and lead follow-ups: single days, store name allowed, nothing personal", () => {
    const ev = one({
      launches: [{ id: "l1", name: "Mint Rinse", status: "active", archived_at: null }],
      launchTasks: [{ id: "t1", launch_id: "l1", title: "Order test batch ingredients", due_date: "2027-01-10", status: "todo", archived_at: null }],
      leads: [{ id: "d1", name: "Corner Market", next_follow_up_date: "2027-01-12", status: "follow_up", archived_at: null }],
    });
    expect(ev.map((e) => [e.summary, e.startDate, e.endDateExclusive])).toEqual([
      ["[BotanIQals] Task due: Order test batch ingredients", "2027-01-10", "2027-01-11"],
      ["[BotanIQals] Follow up: Corner Market", "2027-01-12", "2027-01-13"],
    ]);
    expect(ev[1].description).toContain(`${BASE}/growth/prospecting/leads/d1`);
  });
  it("PO deliveries, invoices, grow schedule and posts", () => {
    const ev = one({
      pos: [{ id: "p1", po_number: "1042", needed_by_date: "2027-01-15", status: "open", deleted_at: null, business: "BotanIQals" }],
      invoices: [{ id: "i1", invoice_number: "INV-1042", due_date: "2027-01-20", deleted_at: null, retailer_name: "Corner Market", business: "BotanIQals" }],
      growEvents: [
        { id: "g1", event_type: "harvest", title: "Harvest Broccoli", start_at: "2027-01-06T05:00:00+00:00", business_type: "MiniLeaf", production_cycle_id: null },
        { id: "g2", event_type: "sow", title: "Sow Broccoli", start_at: "2026-12-30T05:00:00+00:00", business_type: "MiniLeaf", production_cycle_id: null },
        { id: "g3", event_type: "move_to_light", title: "Move to light Broccoli", start_at: "2027-01-02", business_type: "MiniLeaf", production_cycle_id: null },
        { id: "g4", event_type: "harvest", title: "Harvest Pea", start_at: "2027-01-06", business_type: "BotanIQals", production_cycle_id: null },
      ],
      posts: [{ id: "s1", title: "Morning routine reel", business: "botaniqals", platform: "instagram", scheduled_date: "2027-01-07", status: "scheduled", archived_at: null }],
    });
    expect(ev.map((e) => e.summary)).toEqual([
      "[BotanIQals] PO 1042 delivery",
      "[BotanIQals] Invoice INV-1042 due",
      "[MiniLeaf] Harvest: Broccoli",
      "[MiniLeaf] Sow: Broccoli",
      "[BotanIQals] Post: Morning routine reel",
    ]);
    expect(ev[1].description).toContain("to Corner Market");
    expect(ev[0].description).toContain(`${BASE}/inventory/purchase-orders/p1`);
    expect(one({ pos: [{ id: "p2", po_number: "KCG-PO-2026-0012", needed_by_date: "2027-01-15", status: "open", deleted_at: null, business: null }] })[0].summary).toBe("KCG-PO-2026-0012 delivery");
  });
  it("only the turned-on categories", () => {
    const data = { launches: [{ id: "l1", name: "L", status: "active", archived_at: null }], launchTasks: [{ id: "t1", launch_id: "l1", title: "T", due_date: "2027-01-10", status: "todo", archived_at: null }] };
    expect(one(data, { ...ALL, tasks: false })).toEqual([]);
  });
});

describe("done and cancelled items are left out", () => {
  it("per category", () => {
    const ev = one({
      cycles: [
        { id: "c1", business_type: "BotanIQals", start_date: "2027-01-04", end_date: "2027-01-08", harvest_date: null, status: "completed", completed_at: "2027-01-08T12:00:00Z" },
        { id: "c2", business_type: "MiniLeaf", start_date: "2027-01-04", end_date: "2027-01-04", harvest_date: "2027-01-04", status: "planned", completed_at: "2027-01-04T12:00:00Z" },
      ],
      launches: [
        { id: "l1", name: "Live", status: "active", archived_at: null },
        { id: "l2", name: "Dropped", status: "cancelled", archived_at: null },
      ],
      launchTasks: [
        { id: "t1", launch_id: "l1", title: "Done", due_date: "2027-01-10", status: "done", archived_at: null },
        { id: "t2", launch_id: "l1", title: "Archived", due_date: "2027-01-10", status: "todo", archived_at: "2026-12-01T00:00:00Z" },
        { id: "t3", launch_id: "l2", title: "Of a cancelled launch", due_date: "2027-01-10", status: "todo", archived_at: null },
      ],
      leads: [
        { id: "d1", name: "Won", next_follow_up_date: "2027-01-12", status: "won", archived_at: null },
        { id: "d2", name: "Lost", next_follow_up_date: "2027-01-12", status: "lost", archived_at: null },
      ],
      pos: [
        { id: "p1", po_number: "1", needed_by_date: "2027-01-15", status: "received", deleted_at: null, business: null },
        { id: "p2", po_number: "2", needed_by_date: "2027-01-15", status: "cancelled", deleted_at: null, business: null },
        { id: "p3", po_number: "3", needed_by_date: "2027-01-15", status: "open", deleted_at: "2026-12-20T00:00:00Z", business: null },
      ],
      invoices: [{ id: "i1", invoice_number: "INV-1", due_date: "2027-01-20", deleted_at: "2026-12-30T00:00:00Z", retailer_name: null, business: null }],
      growEvents: [{ id: "g1", event_type: "harvest", title: "Harvest Pea", start_at: "2027-01-04", business_type: "MiniLeaf", production_cycle_id: "c2" }],
      posts: [{ id: "s1", title: "Posted", business: "botaniqals", platform: "instagram", scheduled_date: "2027-01-07", status: "posted", archived_at: null }],
    });
    expect(ev).toEqual([]);
  });
  it(`invoices stay ${INVOICE_DUE_KEEP_DAYS} days after the due date, consignment invoices (no due date) never show`, () => {
    const inv = (due: string | null) => ({ id: `i-${due}`, invoice_number: "INV-9", due_date: due, deleted_at: null, retailer_name: "Shop", business: null });
    const keep = addDaysKey(TODAY, -INVOICE_DUE_KEEP_DAYS);
    expect(one({ invoices: [inv(keep), inv(addDaysKey(keep, -1)), inv(null)] }).map((e) => e.startDate)).toEqual([keep]);
  });
  it(`older items stop showing ${PAST_WINDOW_DAYS} days after their last day`, () => {
    const old = addDaysKey(TODAY, -PAST_WINDOW_DAYS - 1);
    expect(one({ pos: [{ id: "p", po_number: "1", needed_by_date: old, status: "open", deleted_at: null, business: null }] })).toEqual([]);
  });
});

describe("no personal data", () => {
  it("never reads or writes contact details, even when they slip into a row", () => {
    const lead = { id: "d1", name: "Corner Market", next_follow_up_date: "2027-01-12", status: "follow_up", archived_at: null, contact_name: "Pat Example", contact_email: "pat@example.test", phone: "(555) 010-0199", address_line1: "12 Example Way" };
    const text = JSON.stringify(one({ leads: [lead as never] }).map(eventBody));
    for (const bad of ["Pat Example", "pat@example.test", "555", "Example Way"]) expect(text).not.toContain(bad);
  });
});

describe("event body, hash and diff", () => {
  const e = one({ pos: [{ id: "p1", po_number: "1042", needed_by_date: "2027-01-15", status: "open", deleted_at: null, business: "BotanIQals" }] })[0];
  it("all-day with one popup the day before and the ERP's private markers", () => {
    expect(eventBody(e)).toMatchObject({
      start: { date: "2027-01-15" },
      end: { date: "2027-01-16" },
      reminders: { useDefault: false, overrides: [{ method: "popup", minutes: REMINDER_MINUTES_BEFORE }] },
      extendedProperties: { private: { erpSource: "po_delivery", erpId: "p1" } },
    });
    expect(REMINDER_MINUTES_BEFORE).toBe(900); // midnight minus 15 hours: 9 AM the day before
    expect(eventBody(e)).not.toHaveProperty("attendees");
  });
  it("the hash changes with what's sent, nothing else", () => {
    expect(eventHash(e)).toMatch(/^[0-9a-f]{64}$/);
    expect(eventHash({ ...e })).toBe(eventHash(e));
    expect(eventHash({ ...e, startDate: "2027-01-16", endDateExclusive: "2027-01-17" })).not.toBe(eventHash(e));
  });
  it("create, update, delete and unchanged", () => {
    const moved = { ...e, sourceId: "p2", startDate: "2027-02-01", endDateExclusive: "2027-02-02" };
    const fresh = { ...e, sourceId: "p3" };
    const links = [
      { source_type: "po_delivery", source_id: "p1", google_event_id: "ev1", content_hash: eventHash(e) },
      { source_type: "po_delivery", source_id: "p2", google_event_id: "ev2", content_hash: eventHash(e) },
      { source_type: "invoice_due", source_id: "gone", google_event_id: "ev3", content_hash: eventHash(e) },
    ];
    const d = diffEvents([e, moved, fresh], links);
    expect(d.unchanged).toBe(1);
    expect(d.create.map((x) => x.sourceId)).toEqual(["p3"]);
    expect(d.update.map((x) => [x.event.sourceId, x.link.google_event_id])).toEqual([["p2", "ev2"]]);
    expect(d.remove.map((x) => x.google_event_id)).toEqual(["ev3"]);
  });
  it("knows when the Calendar permission was granted", () => {
    expect(hasCalendarScope("https://www.googleapis.com/auth/drive.file")).toBe(false);
    expect(hasCalendarScope("https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/calendar.app.created")).toBe(true);
    expect(hasCalendarScope(null)).toBe(false);
  });
});

describe("archive file names", () => {
  const ls = (over: Record<string, unknown> = {}) => archiveFileName({ docNumber: "Good News Natural Foods", counterparty: "Good News Natural Foods", date: "2026-12-29", version: 1, typeLabel: typeLabelFor("line_sheet"), ...over });
  it("line sheets: a type label instead of the name, never the retailer twice", () => {
    expect(ls()).toBe("Line Sheet Good News Natural Foods 2026-12-29.pdf");
    expect(ls({ regeneratedOn: "2026-12-31" })).toBe("Line Sheet Good News Natural Foods 2026-12-29 regenerated 2026-12-31.pdf");
    expect(ls({ version: 2 })).toBe("Line Sheet Good News Natural Foods 2026-12-29 v2.pdf");
    expect(ls({ docNumber: "" })).toBe("Line Sheet Good News Natural Foods 2026-12-29.pdf");
    expect(ls({ counterparty: null })).toBe("Line Sheet 2026-12-29.pdf");
  });
  it("a number that is empty, or equals or contains the counterparty, is left out", () => {
    const n = (docNumber: string, counterparty: string) => archiveFileName({ docNumber, counterparty, date: "2026-12-29", version: 1 });
    expect(n("Good News Natural Foods", "good news, natural-foods")).toBe("good news natural-foods 2026-12-29.pdf");
    expect(n("Good News Natural Foods Winter", "Good News Natural Foods")).toBe("Good News Natural Foods 2026-12-29.pdf");
    expect(n("", "Corner Shop")).toBe("Corner Shop 2026-12-29.pdf");
  });
  it("POs and invoices keep their names", () => {
    expect(archiveFileName({ docNumber: "PO-2026-0012", counterparty: "Neo/Pac Packaging Supplies International", date: "2026-12-30", version: 1 })).toBe("PO-2026-0012 Neo Pac Packaging Supplies Int 2026-12-30.pdf");
    expect(archiveFileName({ docNumber: "INV-1001", counterparty: "Corner Shop", date: "2026-12-30", version: 2, regeneratedOn: "2026-12-31" })).toBe("INV-1001 Corner Shop 2026-12-30 v2 regenerated 2026-12-31.pdf");
    expect(typeLabelFor("purchase_order")).toBeNull();
    expect(typeLabelFor("invoice")).toBeNull();
  });
  it("sanitized and short", () => {
    const name = ls({ counterparty: "Ünïque & Co. / \"Shop\" — Store With A Very Long Name Indeed" });
    expect(name).toMatch(/^[A-Za-z0-9 ._-]+$/);
    expect(name).toBe("Line Sheet Unique Co. Shop Store With A V 2026-12-29.pdf"); // the counterparty stays within its 30 characters
  });
  it("reads the dates back from a stored name", () => {
    expect(parseArchiveFileName("Good News Natural Foods Good News Natural Foods 2026-12-29 regenerated 2026-12-31.pdf")).toEqual({ date: "2026-12-29", regeneratedOn: "2026-12-31" });
    expect(parseArchiveFileName("INV-7 2026-12-30 v2.pdf")).toEqual({ date: "2026-12-30", regeneratedOn: null });
    expect(parseArchiveFileName("not an archive.pdf")).toBeNull();
  });
});
