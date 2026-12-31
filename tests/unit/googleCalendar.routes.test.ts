// @vitest-environment node
// Google Calendar sync and "Fix file names" against the real migrations in
// PGlite, with Google mocked (a fake Calendar and Drive; invented data,
// example.test addresses, a random key made at test time). Permission
// needed, calendar creation and re-creation, 404/410 recovery, rate-limit
// backoff, only linked events deleted, one sync at a time, disabled means no
// calls, the cron's secret, the save hook route; renaming touches only the
// name, skips matching rows, fails per row, admin only.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomBytes } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";

const h = vi.hoisted(() => ({ db: null as unknown, tokens: new Map<string, string>() }));
vi.mock("@/lib/supabaseAdmin", () => ({
  get supabaseAdmin() {
    const db = h.db as Record<string, unknown>;
    return { ...db, from: (db as { from: (t: string) => unknown }).from, rpc: (db as { rpc: (...a: unknown[]) => unknown }).rpc, auth: { getUser: async (token: string) => ({ data: { user: h.tokens.has(token) ? { id: h.tokens.get(token) } : null }, error: h.tokens.has(token) ? null : { message: "bad token" } }) } };
  },
}));

import { GET as cronRoute } from "@/app/api/cron/calendar-sync/route";
import { POST as requestRoute } from "@/app/api/google/calendar/sync/route";
import { POST as syncNowRoute } from "@/app/api/google/calendar/sync-now/route";
import { GET as calendarGet, PUT as calendarPut } from "@/app/api/google/calendar/route";
import { GET as renameGet, POST as renamePost } from "@/app/api/google/archive/rename/route";
import { setGoogleFetchForTests } from "@/lib/google/api";
import { setCalendarSleepForTests } from "@/lib/google/calendarApi";
import { runCalendarSync, setCalendarConfigForTests, MAX_OPS_PER_RUN } from "@/lib/google/calendarSync";
import { setRenameConfigForTests } from "@/lib/google/archiveRename";
import { setDriveSleepForTests } from "@/lib/google/drive";
import { clearAccessTokenCache } from "@/lib/google/connection";
import { CALENDAR_SCOPE } from "@/lib/google/calendarPure";
import { encryptToken, googleConfigFrom, type GoogleConfig } from "@/lib/google/pure";
import { addEmployee, applyPolicies, asOwner, createAccessDb, migration } from "./helpers/accessDb";
import { pgliteSupabase } from "./helpers/pgliteSupabase";

const KEY = randomBytes(32);
const ENV = { GOOGLE_CLIENT_ID: "client-id.example.test", GOOGLE_CLIENT_SECRET: "client-secret-test", GOOGLE_TOKEN_ENCRYPTION_KEY: KEY.toString("base64"), ERP_BASE_URL: "https://erp.example.test", CRON_SECRET: "cron-secret-test-value" };
const CFG = (googleConfigFrom(ENV, ENV.ERP_BASE_URL) as { ok: true; config: GoogleConfig }).config;
const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";

let pg: PGlite;
const q = async <T = Record<string, unknown>>(sql: string, p: unknown[] = []) => (await pg.query<T>(sql, p)).rows;

// --- Fake Google ------------------------------------------------------------------------------
type Ev = { id: string; body: { summary?: string; start?: { date: string } } & Record<string, unknown> };
const g = {
  calendars: new Map<string, { id: string; summary: string; events: Map<string, Ev> }>(),
  calls: [] as string[],
  failNext: [] as Array<{ match: RegExp; status: number; reason?: string }>,
  renames: [] as Array<{ id: string; name: string; keys: string[] }>,
  renameFail: new Set<string>(),
  n: 0,
};
const json = (body: unknown, status = 200) => new Response(body === null ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
async function fakeGoogle(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(String(input));
  const method = init?.method ?? "GET";
  const call = `${method} ${url.pathname}`;
  g.calls.push(call);
  const f = g.failNext.findIndex((x) => x.match.test(call));
  if (f >= 0) {
    const [x] = g.failNext.splice(f, 1);
    return json({ error: { code: x.status, errors: x.reason ? [{ reason: x.reason }] : [] } }, x.status);
  }
  if (url.href.startsWith("https://oauth2.googleapis.com/token")) return json({ access_token: `access-${++g.n}`, expires_in: 3600 });
  const body = init?.body ? JSON.parse(String(init.body)) : undefined;
  let m: RegExpExecArray | null;
  if (url.pathname === "/calendar/v3/users/me/calendarList") return json({ items: [...g.calendars.values()].map((c) => ({ id: c.id, summary: c.summary, accessRole: "owner" })) });
  if (url.pathname === "/calendar/v3/calendars" && method === "POST") {
    const c = { id: `cal-${++g.n}@group.calendar.example.test`, summary: body.summary, events: new Map<string, Ev>() };
    g.calendars.set(c.id, c);
    return json({ id: c.id, summary: c.summary, timeZone: body.timeZone });
  }
  if ((m = /^\/calendar\/v3\/calendars\/([^/]+)$/.exec(url.pathname))) {
    const c = g.calendars.get(decodeURIComponent(m[1]));
    return c ? json({ id: c.id, summary: c.summary }) : json({ error: { code: 404 } }, 404);
  }
  if ((m = /^\/calendar\/v3\/calendars\/([^/]+)\/events(?:\/([^/]+))?$/.exec(url.pathname))) {
    const c = g.calendars.get(decodeURIComponent(m[1]));
    if (!c) return json({ error: { code: 404 } }, 404);
    const id = m[2] ? decodeURIComponent(m[2]) : null;
    if (method === "POST") {
      const ev = { id: `ev-${++g.n}`, body };
      c.events.set(ev.id, ev);
      return json({ id: ev.id });
    }
    if (!id || !c.events.has(id)) return json({ error: { code: 410 } }, method === "DELETE" ? 410 : 404);
    if (method === "PUT") {
      c.events.set(id, { id, body });
      return json({ id });
    }
    if (method === "DELETE") {
      c.events.delete(id);
      return new Response(null, { status: 204 });
    }
  }
  if ((m = /^\/drive\/v3\/files\/([^/]+)$/.exec(url.pathname)) && method === "PATCH") {
    const id = decodeURIComponent(m[1]);
    if (g.renameFail.has(id)) return json({ error: { code: 404 } }, 404);
    g.renames.push({ id, name: body.name, keys: Object.keys(body) });
    return json({ id, name: body.name });
  }
  return json({ error: "unexpected" }, 404);
}
const allEvents = () => [...g.calendars.values()].flatMap((c) => [...c.events.values()]);
const req = (path: string, opts: { token?: string; method?: string; body?: unknown; auth?: string } = {}) =>
  new Request(`https://erp.example.test${path}`, {
    method: opts.method ?? "GET",
    headers: { ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}), ...(opts.auth ? { authorization: opts.auth } : {}), "content-type": "application/json" },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });

async function connect(scopes = `${DRIVE_SCOPE} ${CALENDAR_SCOPE}`) {
  const enc = encryptToken("refresh-token-test", KEY);
  await q(`update google_connection set encrypted_refresh_token = $1, token_iv = $2, status = 'connected', granted_scopes = $3`, [enc.ciphertext, enc.iv, scopes]);
}
const enable = (on = true) => q(`update google_calendar_settings set enabled = $1`, [on]);
const run = () => runCalendarSync(h.db, { today: "2026-12-31", baseUrl: ENV.ERP_BASE_URL });
const allowNextRun = () => q(`update google_calendar_settings set last_sync_started_at = now() - interval '2 minutes', sync_running_until = null`);

beforeAll(async () => {
  for (const [k, v] of Object.entries(ENV)) vi.stubEnv(k, v);
  ({ pg } = await createAccessDb());
  const admin = (await addEmployee(pg, { roles: ["Admin"] })).userId;
  await applyPolicies(pg);
  await asOwner(pg);
  const staff = (await addEmployee(pg, { roles: [] })).userId;
  const acc = await addEmployee(pg, { roles: [] });
  const role = (await q<{ id: string }>(`insert into roles (name) values ('Planner') returning id`))[0].id;
  await q(`insert into role_features (role_id, feature_key) values ($1, 'production.planner')`, [role]);
  await q(`insert into employee_roles (employee_id, role_id) values ($1, $2)`, [acc.accountId, role]);
  // Minimal stand-ins with only the columns the sync and the rename read.
  await pg.exec(`drop table if exists production_cycles, launches, launch_tasks, leads, purchase_orders, invoices, schedule_events, content_posts, retailers, line_sheets cascade;`);
  await pg.exec(`
    create table if not exists production_cycles (id text primary key, business_type text, start_date timestamptz, end_date timestamptz, harvest_date date, status text, completed_at timestamptz);
    create table if not exists launches (id text primary key, name text, status text, archived_at timestamptz);
    create table if not exists launch_tasks (id text primary key, launch_id text, title text, due_date date, status text, archived_at timestamptz);
    create table if not exists leads (id text primary key, name text, next_follow_up_date date, status text, archived_at timestamptz, contact_name text, contact_email text);
    create table if not exists purchase_orders (id text primary key, po_number text, needed_by_date date, status text, deleted_at timestamptz, company_profile_id text, vendor_name text);
    create table if not exists invoices (id text primary key, invoice_number text, due_date date, deleted_at timestamptz, company_profile_id text, retailer_snapshot jsonb);
    create table if not exists schedule_events (id text primary key, event_type text, title text, start_at timestamptz, business_type text, production_cycle_id text);
    create table if not exists content_posts (id text primary key, title text, business text, platform text, scheduled_date date, status text, archived_at timestamptz);
    create table if not exists retailers (id text primary key, name text);
    create table if not exists line_sheets (id text primary key, retailer_id text, prepared_for text);
  `);
  await pg.exec(`grant all on all tables in schema public to service_role;`);
  await pg.exec(migration("google_workspace_archive.sql"));
  await pg.exec(migration("google_calendar_sync.sql"));
  await pg.exec(migration("google_calendar_sync.sql")); // safe to run again
  h.db = pgliteSupabase(pg);
  h.tokens.set("t-admin", admin).set("t-staff", staff).set("t-planner", acc.userId);
  setGoogleFetchForTests(fakeGoogle as typeof fetch);
  setCalendarSleepForTests(async () => {});
  setDriveSleepForTests(async () => {});
  setCalendarConfigForTests(() => CFG);
  setRenameConfigForTests(() => CFG);
}, 120_000);
afterAll(() => {
  setGoogleFetchForTests(null);
  setCalendarSleepForTests(null);
  setDriveSleepForTests(null);
  setCalendarConfigForTests(null);
  setRenameConfigForTests(null);
  vi.unstubAllEnvs();
});
beforeEach(async () => {
  await pg.exec(`
    delete from calendar_event_links; delete from document_archives;
    delete from production_cycles; delete from launches; delete from launch_tasks; delete from leads; delete from purchase_orders; delete from invoices; delete from schedule_events; delete from content_posts; delete from retailers; delete from line_sheets;
    update google_calendar_settings set enabled = false, calendar_id = null, last_sync_started_at = null, last_sync_at = null, last_result = null, sync_running_until = null,
      production_cycles = true, tasks = true, po_deliveries = true, invoice_due = true, grow_schedule = true, marketing_posts = false;
    update google_connection set encrypted_refresh_token = null, token_iv = null, status = 'disconnected', granted_scopes = null;
  `);
  clearAccessTokenCache();
  Object.assign(g, { calls: [], failNext: [], renames: [], n: 0 });
  g.calendars.clear();
  g.renameFail.clear();
  await q(`insert into purchase_orders (id, po_number, needed_by_date, status, vendor_name) values ('p1', '1042', '2027-01-15', 'open', 'Example Supply Co')`);
  await q(`insert into leads (id, name, next_follow_up_date, status, contact_name, contact_email) values ('d1', 'Corner Market', '2027-01-12', 'follow_up', 'Pat Example', 'pat@example.test')`);
});

describe("before the sync can run", () => {
  it("disabled means no Google calls at all", async () => {
    await connect();
    expect((await run()).status).toBe("disabled");
    expect(g.calls).toEqual([]);
  });
  it("needs the Calendar permission (shown on the card)", async () => {
    await connect(DRIVE_SCOPE);
    await enable();
    expect((await run()).status).toBe("needs_permission");
    expect(g.calls).toEqual([]);
    expect(await (await calendarGet(req("/api/google/calendar", { token: "t-admin" }))).json()).toMatchObject({ connected: true, permission: false });
  });
});

describe("syncing", () => {
  it("creates the calendar, then one event per item, with only safe text", async () => {
    await connect();
    await enable();
    const r = await run();
    expect(r).toMatchObject({ status: "ok", result: { created: 2, updated: 0, deleted: 0, failed: 0 } });
    const [cal] = [...g.calendars.values()];
    expect(cal.summary).toBe("KCG ERP Operations");
    expect((await q(`select calendar_id from google_calendar_settings`))[0].calendar_id).toBe(cal.id);
    const text = JSON.stringify(allEvents());
    expect(text).toContain("[BotanIQals] Follow up: Corner Market");
    expect(text).not.toMatch(/Pat Example|pat@example\.test|Example Supply Co/);
    expect((await q(`select source_type, source_id from calendar_event_links order by source_type`)).map((x) => `${x.source_type}:${x.source_id}`)).toEqual(["lead_follow_up:d1", "po_delivery:p1"]);
    const last = (await q<{ last_sync_at: string; last_result: Record<string, number> }>(`select last_sync_at, last_result from google_calendar_settings`))[0];
    expect(last.last_sync_at).not.toBeNull();
    expect(last.last_result).toMatchObject({ created: 2, failed: 0 });
  });

  it("unchanged items make no calls; changes update; done items are deleted", async () => {
    await connect();
    await enable();
    await run();
    await allowNextRun();
    g.calls = [];
    expect((await run()).result).toMatchObject({ created: 0, updated: 0, deleted: 0, unchanged: 2 });
    expect(g.calls.filter((c) => c.includes("/events"))).toEqual([]);
    await allowNextRun();
    await q(`update purchase_orders set needed_by_date = '2027-01-20' where id = 'p1'`);
    await q(`update leads set status = 'won' where id = 'd1'`);
    expect((await run()).result).toMatchObject({ updated: 1, deleted: 1 });
    expect(allEvents().map((e) => e.body.start?.date)).toEqual(["2027-01-20"]);
  });

  it("recreates an event deleted in Google (404/410) and a deleted calendar", async () => {
    await connect();
    await enable();
    await run();
    const cal = [...g.calendars.values()][0];
    const poLink = (await q<{ google_event_id: string }>(`select google_event_id from calendar_event_links where source_id = 'p1'`))[0].google_event_id;
    cal.events.delete(poLink);
    await q(`update purchase_orders set needed_by_date = '2027-01-21' where id = 'p1'`);
    await allowNextRun();
    expect((await run()).result).toMatchObject({ updated: 1, failed: 0 });
    expect((await q<{ google_event_id: string }>(`select google_event_id from calendar_event_links where source_id = 'p1'`))[0].google_event_id).not.toBe(poLink);
    g.calendars.clear(); // the user deleted the calendar
    await allowNextRun();
    expect((await run()).result).toMatchObject({ created: 2, failed: 0 });
    expect(g.calendars.size).toBe(1);
    expect((await q(`select calendar_id from google_calendar_settings`))[0].calendar_id).toBe([...g.calendars.keys()][0]);
  });

  it("deletes only events it created", async () => {
    await connect();
    await enable();
    await run();
    const cal = [...g.calendars.values()][0];
    cal.events.set("someone-elses", { id: "someone-elses", body: { summary: "Team lunch" } });
    await pg.exec(`delete from purchase_orders; delete from leads`);
    await allowNextRun();
    expect((await run()).result).toMatchObject({ deleted: 2 });
    expect([...cal.events.keys()]).toEqual(["someone-elses"]);
    expect(g.calls.filter((c) => c.startsWith("DELETE")).every((c) => !c.includes("someone-elses"))).toBe(true);
  });

  it("backs off on rate limits (429 and 403 rateLimitExceeded) and fails per item after the retries", async () => {
    await connect();
    await enable();
    g.failNext = [
      { match: /^POST .*\/events$/, status: 429 },
      { match: /^POST .*\/events$/, status: 403, reason: "rateLimitExceeded" },
    ];
    expect((await run()).result).toMatchObject({ created: 2, failed: 0 });
    await allowNextRun();
    await q(`update purchase_orders set needed_by_date = '2027-02-01'`);
    g.failNext = Array.from({ length: 4 }, () => ({ match: /^PUT /, status: 503 }));
    const r = await run();
    expect(r.result).toMatchObject({ updated: 0, failed: 1 });
    expect(r.result!.failures[0]).toMatchObject({ source_type: "po_delivery", source_id: "p1" });
    await allowNextRun();
    g.failNext = [{ match: /^PUT /, status: 403, reason: "forbidden" }]; // not a rate limit: no retry
    const before = g.calls.length;
    expect((await run()).result).toMatchObject({ failed: 1 });
    expect(g.calls.slice(before).filter((c) => c.startsWith("PUT")).length).toBe(1);
  });

  it(`caps the changes in one run (${MAX_OPS_PER_RUN}) and continues next time`, async () => {
    await connect();
    await enable();
    const values = Array.from({ length: MAX_OPS_PER_RUN + 5 }, (_, i) => `('px${i}', '${i}', '2027-01-15', 'open')`).join(",");
    await q(`insert into purchase_orders (id, po_number, needed_by_date, status) values ${values}`);
    const r = await run();
    expect(r.result).toMatchObject({ created: MAX_OPS_PER_RUN, remaining: 7 });
    await allowNextRun();
    expect((await run()).result).toMatchObject({ created: 7, remaining: 0 });
  });

  it("one sync at a time and at most one start per minute", async () => {
    await connect();
    await enable();
    const [a, b] = await Promise.all([run(), run()]);
    expect([a.status, b.status].sort()).toEqual(["busy", "ok"]);
    expect((await run()).status).toBe("busy"); // within the minute
    await allowNextRun();
    expect((await run()).status).toBe("ok");
  });

  it("never throws into callers", async () => {
    await expect(runCalendarSync({ from: () => { throw new Error("db down"); } })).resolves.toMatchObject({ status: "error" });
  });
});

describe("routes", () => {
  it("cron: CRON_SECRET bearer only", async () => {
    expect((await cronRoute(req("/api/cron/calendar-sync"))).status).toBe(401);
    expect((await cronRoute(req("/api/cron/calendar-sync", { auth: "Bearer wrong" }))).status).toBe(401);
    expect((await cronRoute(req("/api/cron/calendar-sync", { token: "t-admin" }))).status).toBe(401);
    const res = await cronRoute(req("/api/cron/calendar-sync", { auth: `Bearer ${ENV.CRON_SECRET}` }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: "disabled" });
  });
  it("the save hook: signed in with a synced feature, no body, 204, syncs only when on", async () => {
    expect((await requestRoute(req("/api/google/calendar/sync", { method: "POST" }))).status).toBe(401);
    expect((await requestRoute(req("/api/google/calendar/sync", { token: "t-staff", method: "POST" }))).status).toBe(403);
    const off = await requestRoute(req("/api/google/calendar/sync", { token: "t-planner", method: "POST" }));
    expect(off.status).toBe(204);
    expect(await off.text()).toBe("");
    await new Promise((r) => setTimeout(r, 20));
    expect(g.calls).toEqual([]);
    await connect();
    await enable();
    expect((await requestRoute(req("/api/google/calendar/sync", { token: "t-planner", method: "POST" }))).status).toBe(204);
    for (let i = 0; i < 50 && !(await q(`select last_sync_at from google_calendar_settings`))[0].last_sync_at; i++) await new Promise((r) => setTimeout(r, 20));
    expect(allEvents().length).toBe(2);
  });
  it("settings and Sync now: admins only; the switches save", async () => {
    expect((await calendarGet(req("/api/google/calendar", { token: "t-planner" }))).status).toBe(403);
    expect((await syncNowRoute(req("/api/google/calendar/sync-now", { token: "t-planner", method: "POST" }))).status).toBe(403);
    expect((await calendarPut(req("/api/google/calendar", { token: "t-staff", method: "PUT", body: { enabled: true } }))).status).toBe(403);
    const r = await (await calendarPut(req("/api/google/calendar", { token: "t-admin", method: "PUT", body: { enabled: true, marketing_posts: true, calendar_id: "x" } }))).json();
    expect(r.settings).toMatchObject({ enabled: true, marketing_posts: true, has_calendar: false });
    expect(JSON.stringify(r)).not.toMatch(/token|secret/i);
    await connect();
    expect(await (await syncNowRoute(req("/api/google/calendar/sync-now", { token: "t-admin", method: "POST" }))).json()).toMatchObject({ status: "ok", result: { created: 2 } });
  });
});

describe("Fix file names", () => {
  async function archived() {
    await q(`insert into retailers (id, name) values ('r1', 'Good News Natural Foods')`);
    await q(`insert into line_sheets (id, retailer_id) values ('ls1', 'r1'), ('ls2', 'r1')`);
    await q(`insert into invoices (id, invoice_number, retailer_snapshot) values ('i1', 'INV-1001', '{"name":"Corner Shop"}')`);
    const row = (id: string, type: string, docId: string, number: string, version: number, name: string, fileId: string) =>
      q(`insert into document_archives (doc_type, doc_id, doc_number, version, content_sha256, file_name, folder_path, status, drive_file_id, drive_web_link, uploaded_at)
         values ($1, $2, $3, $4, $5, $6, 'KCG ERP/Other/Line Sheets/2026', 'uploaded', $7, 'https://drive.example.test/' || $7, now())`, [type, docId, number, version, id.repeat(64).slice(0, 64), name, fileId]);
    await row("a", "line_sheet", "ls1", "Good News Natural Foods", 1, "Good News Natural Foods Good News Natural Foods 2026-12-29 regenerated 2026-12-31.pdf", "f1");
    await row("b", "line_sheet", "ls1", "Good News Natural Foods", 2, "Good News Natural Foods Good News Natural Foods 2026-12-30 v2.pdf", "f2");
    await row("c", "line_sheet", "ls2", "Good News Natural Foods", 1, "Line Sheet Good News Natural Foods 2026-12-29.pdf", "f3"); // already right
    await row("d", "invoice", "i1", "INV-1001", 1, "INV-1001 Corner Shop 2026-12-30.pdf", "f4"); // unchanged rules
  }
  it("previews, renames only the name, skips matching rows, and is safe twice", async () => {
    await connect();
    await archived();
    const prev = await (await renameGet(req("/api/google/archive/rename", { token: "t-admin" }))).json();
    expect(prev.total).toBe(2);
    expect(prev.examples[0]).toEqual({ from: "Good News Natural Foods Good News Natural Foods 2026-12-29 regenerated 2026-12-31.pdf", to: "Line Sheet Good News Natural Foods 2026-12-29 regenerated 2026-12-31.pdf" });
    const before = await q(`select drive_file_id, drive_web_link, folder_path, content_sha256 from document_archives order by drive_file_id`);
    const r = await (await renamePost(req("/api/google/archive/rename", { token: "t-admin", method: "POST", body: {} }))).json();
    expect(r).toMatchObject({ processed: 2, renamed: 2, failed: 0, remaining: 0 });
    expect(g.renames).toEqual([
      { id: "f1", name: "Line Sheet Good News Natural Foods 2026-12-29 regenerated 2026-12-31.pdf", keys: ["name"] },
      { id: "f2", name: "Line Sheet Good News Natural Foods 2026-12-30 v2.pdf", keys: ["name"] },
    ]);
    expect(g.calls.every((c) => c.startsWith("PATCH /drive/v3/files/") || c.startsWith("POST /token"))).toBe(true);
    expect(await q(`select drive_file_id, drive_web_link, folder_path, content_sha256 from document_archives order by drive_file_id`)).toEqual(before);
    expect((await (await renameGet(req("/api/google/archive/rename", { token: "t-admin" }))).json()).total).toBe(0);
    expect((await (await renamePost(req("/api/google/archive/rename", { token: "t-admin", method: "POST", body: {} }))).json()).processed).toBe(0);
  });
  it("a failing file fails alone; skipped ids aren't retried in the same run", async () => {
    await connect();
    await archived();
    g.renameFail.add("f1");
    const r = await (await renamePost(req("/api/google/archive/rename", { token: "t-admin", method: "POST", body: {} }))).json();
    expect(r).toMatchObject({ renamed: 1, failed: 1 });
    expect((await q(`select file_name from document_archives where drive_file_id = 'f1'`))[0].file_name).toMatch(/^Good News Natural Foods Good News/);
    const again = await (await renamePost(req("/api/google/archive/rename", { token: "t-admin", method: "POST", body: { skip: [r.failures[0].id] } }))).json();
    expect(again).toMatchObject({ processed: 0, remaining: 0 });
  });
  it("admins only", async () => {
    expect((await renameGet(req("/api/google/archive/rename", { token: "t-planner" }))).status).toBe(403);
    expect((await renamePost(req("/api/google/archive/rename", { token: "t-staff", method: "POST", body: {} }))).status).toBe(403);
    expect(g.renames).toEqual([]);
  });
});
