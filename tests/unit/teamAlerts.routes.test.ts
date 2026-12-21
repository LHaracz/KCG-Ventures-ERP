// @vitest-environment node
// Team alert routes against the real migrations in PGlite, with the email
// sender mocked (invented data: order numbers like #2663, example.test
// addresses). The flag-notify route (401/403, manual flags only, recent
// flags only, one email per flag event, a re-flag emails again, the hourly
// cap, nothing taken from the client, fail soft, no personal data); the
// daily digest cron route (secret, once per New York day, skipped when off
// or empty); the admin settings and test-email routes (admins only, the
// once-a-minute throttle).
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";

const h = vi.hoisted(() => ({
  db: null as unknown,
  tokens: new Map<string, string>(),
  sent: [] as Array<{ to: string[]; subject: string; html: string; extras: { text?: string; headers?: Record<string, string> } }>,
  senderMode: "ok" as "ok" | "fail" | "throw",
  reorder: { materials: [] as unknown[], lines: [] as unknown[] },
  expiry: { lots: [] as unknown[], batches: [] as unknown[] },
  orders: [] as unknown[],
}));
vi.mock("@/lib/supabaseAdmin", () => ({
  get supabaseAdmin() {
    const db = h.db as Record<string, unknown>;
    return { ...db, from: (db as { from: (t: string) => unknown }).from, rpc: (db as { rpc: (...a: unknown[]) => unknown }).rpc, auth: { getUser: async (token: string) => ({ data: { user: h.tokens.has(token) ? { id: h.tokens.get(token) } : null }, error: h.tokens.has(token) ? null : { message: "bad token" } }) } };
  },
}));
vi.mock("@/lib/reorderServer", async (orig) => ({ ...(await orig<typeof import("@/lib/reorderServer")>()), loadReorderInputs: async () => h.reorder }));
vi.mock("@/lib/expiryServer", async (orig) => ({ ...(await orig<typeof import("@/lib/expiryServer")>()), loadExpiryInputs: async () => h.expiry }));
vi.mock("@/lib/fulfillmentOrdersLoader", async (orig) => ({ ...(await orig<typeof import("@/lib/fulfillmentOrdersLoader")>()), readCachedOrders: async () => h.orders }));

import { POST as flagNotify } from "@/app/api/fulfillments/[orderId]/flag-notify/route";
import { GET as digestRoute } from "@/app/api/cron/team-digest/route";
import { GET as settingsGet, PUT as settingsPut } from "@/app/api/team-alerts/route";
import { POST as testRoute } from "@/app/api/team-alerts/test/route";
import { setTeamAlertSenderForTests } from "@/lib/teamAlerts/server";
import { setCallerDbForTests } from "@/lib/teamAlerts/callerDb";
import { AUTO_OUT_OF_STOCK_REASON } from "@/lib/flagReasons";
import { addEmployee, applyPolicies, asOwner, asUser, createAccessDb, migration } from "./helpers/accessDb";
import { pgliteSupabase } from "./helpers/pgliteSupabase";

let pg: PGlite;
let adminUser: string;
let packer: string;
let packerAccount: string;
let viewer: string;
const PERSONAL = "Customer Jane Q. Sample, (555) 010-4477, 12 Elm Way 19700, jane@example.test";
const q = async <T = Record<string, unknown>>(sql: string, p: unknown[] = []) => (await pg.query<T>(sql, p)).rows;
const log = () => q<{ alert_type: string; subject_key: string; result: string; error: string | null }>(`select alert_type, subject_key, result, error from alert_email_log order by sent_at, id`);

const req = (path: string, opts: { token?: string; method?: string; body?: unknown; auth?: string } = {}) =>
  new Request(`http://erp.example.test${path}`, {
    method: opts.method ?? "POST",
    headers: { ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}), ...(opts.auth ? { authorization: opts.auth } : {}), "content-type": "application/json" },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
const notify = (orderId: string, token = "t-packer", body?: unknown) => flagNotify(req(`/api/fulfillments/${encodeURIComponent(orderId)}/flag-notify`, { token, body }), { params: Promise.resolve({ orderId }) });

/** Flags an order the way the order page does: an upsert as the signed-in employee. */
async function flagAs(userId: string, orderId: string, reason: string, at: Date = new Date()) {
  await asUser(pg, userId);
  try {
    await pg.query(
      `insert into order_status (shopify_order_id, is_flagged, flagged_reason, flagged_at, flagged_by, updated_at) values ($1, true, $2, $3, 'Pat Packer', $3)
       on conflict (shopify_order_id) do update set is_flagged = true, flagged_reason = excluded.flagged_reason, flagged_at = excluded.flagged_at, flagged_by = excluded.flagged_by, updated_at = excluded.updated_at`,
      [orderId, reason, at.toISOString()],
    );
  } finally {
    await asOwner(pg);
  }
}
const unflag = (orderId: string) => q(`update order_status set is_flagged = false, flagged_reason = null, flagged_at = null, flagged_by = null where shopify_order_id = $1`, [orderId]);
const cacheOrder = (orderId: string, name: string) =>
  q(`insert into fulfillment_orders_cache (shopify_order_id, payload, source) values ($1, $2::jsonb, 'live') on conflict (shopify_order_id) do update set payload = excluded.payload`, [
    orderId,
    JSON.stringify({ orderId, name, createdAt: "2026-12-20T15:00:00Z", customerName: "Jane Q. Sample", itemCount: 1, totalProductWeightOz: 1, totalPrice: 10, currencyCode: "USD", lineItems: [] }),
  ]);
const enable = (over: Record<string, unknown> = {}) =>
  q(`update team_alert_settings set enabled = $1, recipient_email = $2, send_flagged = $3, send_reorder = true, send_expiry = true, send_aging = true`, [
    over.enabled ?? true,
    over.recipient_email ?? "team@example.test",
    over.send_flagged ?? true,
  ]);

beforeAll(async () => {
  ({ pg } = await createAccessDb());
  adminUser = (await addEmployee(pg, { roles: ["Admin"] })).userId;
  await applyPolicies(pg);
  await asOwner(pg);
  const mk = async (features: string[], first: string) => {
    const acc = await addEmployee(pg, { roles: [], first, last: "Example" });
    const role = (await q<{ id: string }>(`insert into roles (name) values ($1) returning id`, [`Role ${first}`]))[0].id;
    for (const f of features) await q(`insert into role_features (role_id, feature_key) values ($1, $2)`, [role, f]);
    await q(`insert into employee_roles (employee_id, role_id) values ($1, $2)`, [acc.accountId, role]);
    return acc;
  };
  const p = await mk(["fulfillment.orders"], "Pat");
  packer = p.userId;
  packerAccount = p.accountId;
  viewer = (await mk(["compliance.logs"], "Vic")).userId;
  await pg.exec(`create table if not exists fulfillment_orders_cache (shopify_order_id text primary key, payload jsonb not null, source text not null default 'live', updated_at timestamptz default now())`);
  for (const f of ["formulation.sql", "procurement_suppliers.sql"]) await pg.exec(migration(f));
  await pg.exec(`grant select, insert, update, delete on all tables in schema public to authenticated; grant all on all tables in schema public to service_role;`);
  await pg.exec(migration("team_alert_emails.sql"));
  h.db = pgliteSupabase(pg);
  h.tokens.set("t-admin", adminUser).set("t-packer", packer).set("t-viewer", viewer);
  setTeamAlertSenderForTests(async (to, subject, html, extras = {}) => {
    if (h.senderMode === "throw") throw new Error("Network down for team@example.test");
    if (h.senderMode === "fail") return { ok: false, error: "Rejected team@example.test" };
    h.sent.push({ to, subject, html, extras });
    return { ok: true };
  });
  // Acting as the caller for the settings routes.
  setCallerDbForTests(async (request) => {
    const token = (request.headers.get("authorization") ?? "").replace("Bearer ", "");
    const userId = h.tokens.get(token)!;
    const client = pgliteSupabase(pg) as unknown as { from: (t: string) => unknown };
    // Every query runs as the signed-in user.
    return {
      from: (t: string) => {
        const real = client.from(t) as Record<string, unknown>;
        return new Proxy(real, {
          get(target, prop) {
            const v = target[prop as string];
            if (prop === "then" && typeof v === "function")
              return (res: (x: unknown) => unknown, rej: (e: unknown) => unknown) =>
                asUser(pg, userId)
                  .then(() => (v as (a: unknown, b: unknown) => Promise<unknown>).call(target, (x: unknown) => x, (e: unknown) => Promise.reject(e)))
                  .finally(() => asOwner(pg))
                  .then(res, rej);
            if (typeof v === "function") return (...a: unknown[]) => {
              const r = (v as (...x: unknown[]) => unknown).apply(target, a);
              return r === target ? this_proxy(target) : r && typeof r === "object" && "then" in (r as object) ? wrap(r as Record<string, unknown>) : r;
            };
            return v;
          },
        });
        function this_proxy(t2: Record<string, unknown>) {
          return wrap(t2);
        }
        function wrap(t2: Record<string, unknown>): unknown {
          return new Proxy(t2, {
            get(target, prop) {
              const v = target[prop as string];
              if (prop === "then" && typeof v === "function")
                return (res: (x: unknown) => unknown, rej: (e: unknown) => unknown) =>
                  asUser(pg, userId)
                    .then(() => new Promise((ok, bad) => (v as (a: unknown, b: unknown) => void).call(target, ok, bad)))
                    .finally(() => asOwner(pg))
                    .then(res, rej);
              if (typeof v === "function") return (...a: unknown[]) => {
                const r = (v as (...x: unknown[]) => unknown).apply(target, a);
                return r && typeof r === "object" ? wrap(r as Record<string, unknown>) : r;
              };
              return v;
            },
          });
        }
      },
    };
  });
}, 120_000);
afterAll(() => {
  setTeamAlertSenderForTests(null);
  setCallerDbForTests(null);
});
beforeEach(async () => {
  h.sent = [];
  h.senderMode = "ok";
  await enable();
});

describe("flag-notify", () => {
  it("401 without a session, 403 without the fulfillment feature", async () => {
    expect((await notify("o-auth", "")).status).toBe(401);
    expect((await notify("o-auth", "t-unknown")).status).toBe(401);
    expect((await notify("o-auth", "t-viewer")).status).toBe(403);
  });

  it("a manual flag sends one email with what the database says, nothing from the client or the typed reason", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await cacheOrder("o-1", "#2663");
    await flagAs(packer, "o-1", PERSONAL);
    const res = await notify("o-1", "t-packer", { reason: "Client text", order_number: "#9999", flagged_by: "Mallory" });
    expect(res.status).toBe(204);
    expect(h.sent).toHaveLength(1);
    const m = h.sent[0];
    expect(m.to).toEqual(["team@example.test"]);
    expect(m.subject).toBe("[ERP] Flagged order #2663");
    expect(m.extras.headers).toEqual({ "X-ERP-Alert": "flagged" });
    expect(m.extras.text).toContain("Flag: Manual flag");
    expect(m.extras.text).toContain("Flagged by: Pat");
    expect(m.extras.text).toContain("http://erp.example.test/fulfillments/o-1");
    for (const part of [m.subject, m.html, m.extras.text!]) {
      for (const bit of ["Jane", "555", "Elm Way", "jane@example.test", "Client text", "#9999", "Mallory", "Example"]) expect(part).not.toContain(bit);
    }
    const rows = await log();
    expect(rows.at(-1)).toMatchObject({ alert_type: "flagged", result: "sent" });
    expect(rows.at(-1)!.subject_key).toMatch(/^#2663@/);
    expect(JSON.stringify(await q(`select * from alert_email_log`))).not.toMatch(/Jane|Elm Way|555|jane@/);
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
    expect((await q<{ flagged_by_account_id: string }>(`select flagged_by_account_id from order_status where shopify_order_id = 'o-1'`))[0].flagged_by_account_id).toBe(packerAccount);
  });

  it("repeated calls send once; a re-flag after an unflag sends again", async () => {
    await notify("o-1");
    await notify("o-1");
    expect(h.sent).toHaveLength(0);
    await unflag("o-1");
    expect((await notify("o-1")).status).toBe(204);
    expect(h.sent).toHaveLength(0); // not flagged
    await flagAs(packer, "o-1", "Box damaged", new Date(Date.now() + 1000));
    await notify("o-1");
    expect(h.sent).toHaveLength(1);
    expect((await log()).filter((r) => r.result === "sent" && r.subject_key.startsWith("#2663@"))).toHaveLength(2);
  });

  it("no email for an order that isn't flagged, an old flag, or an automatic out-of-stock flag (and no cap used)", async () => {
    const before = (await log()).length;
    expect((await notify("o-none")).status).toBe(204);
    await cacheOrder("o-old", "#2600");
    await flagAs(packer, "o-old", "Old one", new Date(Date.now() - 11 * 60_000));
    await notify("o-old");
    await cacheOrder("o-auto", "#2601");
    await q(`insert into order_status (shopify_order_id, is_flagged, flagged_reason, flagged_at, flagged_by, flag_source) values ('o-auto', true, $1, now(), 'System', 'auto_out_of_stock')`, [AUTO_OUT_OF_STOCK_REASON]);
    await notify("o-auto");
    expect(h.sent).toHaveLength(0);
    expect((await log()).length).toBe(before); // nothing logged, nothing counted
  });

  it("skips (and logs) when team alerts or flagged emails are off", async () => {
    await enable({ enabled: false, recipient_email: null });
    await cacheOrder("o-off", "#2610");
    await flagAs(packer, "o-off", "Check address");
    await notify("o-off");
    await enable({ send_flagged: false });
    await cacheOrder("o-off2", "#2611");
    await flagAs(packer, "o-off2", "Check address");
    await notify("o-off2");
    expect(h.sent).toHaveLength(0);
    expect((await log()).slice(-2).map((r) => [r.subject_key.split("@")[0], r.result])).toEqual([
      ["#2610", "skipped_disabled"],
      ["#2611", "skipped_disabled"],
    ]);
  });

  it("at most 5 an hour; the rest are logged as skipped_rate_limit", async () => {
    const sentInHour = (await log()).filter((r) => r.alert_type === "flagged" && r.result === "sent").length; // 2 so far
    for (let i = 0; i < 6 - sentInHour + 1; i++) {
      await cacheOrder(`o-cap-${i}`, `#27${i}`);
      await flagAs(packer, `o-cap-${i}`, "Needs a look");
      await notify(`o-cap-${i}`);
    }
    expect(h.sent).toHaveLength(5 - sentInHour);
    const rows = await log();
    expect(rows.filter((r) => r.alert_type === "flagged" && r.result === "sent")).toHaveLength(5);
    expect(rows.filter((r) => r.result === "skipped_rate_limit").length).toBe(2);
  });

  it("fails soft: a failing sender still answers 204, logs failed with no address, never throws", async () => {
    // Make room under the hourly cap: move the earlier sends out of the last hour (test-only, trigger paused).
    await pg.exec(`alter table alert_email_log disable trigger alert_email_log_no_change; update alert_email_log set sent_at = now() - interval '2 hours' where alert_type = 'flagged'; alter table alert_email_log enable trigger alert_email_log_no_change;`);
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    h.senderMode = "throw";
    await cacheOrder("o-fail", "#2800");
    await flagAs(packer, "o-fail", PERSONAL);
    expect((await notify("o-fail")).status).toBe(204);
    h.senderMode = "fail";
    await cacheOrder("o-fail2", "#2801");
    await flagAs(packer, "o-fail2", PERSONAL);
    expect((await notify("o-fail2")).status).toBe(204);
    const failed = (await log()).filter((r) => r.result === "failed");
    expect(failed.map((r) => r.error)).toEqual(["Network down for <address>", "Rejected <address>"]);
    const lines = errors.mock.calls.map((c) => String(c[0])).join("\n");
    expect(lines).toContain("[team-alerts]");
    expect(lines).not.toMatch(/team@example\.test|Jane|Elm Way|555/);
    // A database failure: still 204.
    await pg.exec(`alter table order_status rename to order_status_x`);
    try {
      expect((await notify("o-fail")).status).toBe(204);
    } finally {
      await pg.exec(`alter table order_status_x rename to order_status`);
    }
    errors.mockRestore();
  });
});

describe("daily digest (cron)", () => {
  const run = (auth?: string) => digestRoute(req("/api/cron/team-digest", { method: "GET", auth }));
  beforeEach(() => {
    vi.stubEnv("CRON_SECRET", "test-cron-secret");
    h.reorder = { materials: [], lines: [] };
    h.expiry = { lots: [], batches: [] };
    h.orders = [];
  });

  it("rejects a missing or wrong secret, or when no secret is configured", async () => {
    expect((await run()).status).toBe(401);
    expect((await run("Bearer nope")).status).toBe(401);
    expect((await run("test-cron-secret")).status).toBe(401);
    vi.stubEnv("CRON_SECRET", "");
    expect((await run("Bearer ")).status).toBe(401);
    expect(h.sent).toHaveLength(0);
  });

  it("skips when off, and when there is nothing to report", async () => {
    await enable({ enabled: false, recipient_email: null });
    expect(await (await run("Bearer test-cron-secret")).json()).toMatchObject({ ok: true, status: "disabled" });
    await enable();
    expect(await (await run("Bearer test-cron-secret")).json()).toMatchObject({ ok: true, status: "empty" });
    expect(h.sent).toHaveLength(0);
  });

  it("sends one digest a day, with the same rules as the Alerts page", async () => {
    const mat = (await q<{ id: string }>(`insert into inventory_items (name, unit, par_level, quantity_on_hand) values ('Ingredient A', 'kg', 10, 1) returning id`))[0].id;
    const sup = (await q<{ id: string }>(`insert into suppliers (name) values ('Supplier A') returning id`))[0].id;
    await q(`insert into raw_material_suppliers (raw_material_id, supplier_id, is_preferred) values ($1, $2, true)`, [mat, sup]);
    h.reorder = { materials: [{ id: mat, name: "Ingredient A", unit: "kg", quantity_on_hand: 1, par_level: 10 }], lines: [] };
    h.expiry = { lots: [{ lot_id: "l1", internal_lot_id: "LOT-1", supplier_lot_number: null, material_name: "Ingredient B", expiration_date: "2020-01-01", status: "active" }], batches: [] };
    h.orders = [
      { orderId: "o-late", name: "#2500", createdAt: "2020-01-01T15:00:00Z", status: "picked", isFlagged: false, flaggedReason: null, flaggedAt: null, customerName: "Jane Q. Sample" },
      { orderId: "o-flag", name: "#2501", createdAt: new Date().toISOString(), status: "preparing_shipment", isFlagged: true, flaggedReason: PERSONAL, flaggedAt: new Date().toISOString(), customerName: "Jane Q. Sample" },
      { orderId: "o-done", name: "#2502", createdAt: "2020-01-01T15:00:00Z", status: "fulfilled", isFlagged: true, flaggedReason: "x", flaggedAt: "2020-01-01T15:00:00Z", customerName: "Jane Q. Sample" },
    ];
    const first = await (await run("Bearer test-cron-secret")).json();
    expect(first).toMatchObject({ ok: true, status: "sent", total: 4 });
    expect(h.sent).toHaveLength(1);
    const m = h.sent[0];
    expect(m.subject).toBe("[ERP] Daily digest, 4 items");
    expect(m.extras.headers).toEqual({ "X-ERP-Alert": "digest" });
    expect(m.extras.text).toContain("Ingredient A | 1 kg | 10 | 0 | 9 kg | Supplier A");
    expect(m.extras.text).toContain("Expired: 1");
    expect(m.extras.text).toContain("#2500 |");
    expect(m.extras.text).toContain("#2501 | Manual flag");
    expect(m.extras.text).not.toContain("#2502");
    for (const part of [m.subject, m.html, m.extras.text!]) expect(part).not.toMatch(/Jane|Elm Way|555|jane@/);
    expect(await (await run("Bearer test-cron-secret")).json()).toMatchObject({ ok: true, status: "already_sent" });
    expect(h.sent).toHaveLength(1);
    expect((await log()).filter((r) => r.alert_type === "digest" && r.result === "sent")).toHaveLength(1);
  });
});

describe("admin settings and test email", () => {
  it("only admins can read or save the settings or send a test", async () => {
    for (const t of ["t-packer", "t-viewer"]) {
      expect((await settingsGet(req("/api/team-alerts", { method: "GET", token: t }))).status).toBe(403);
      expect((await settingsPut(req("/api/team-alerts", { method: "PUT", token: t, body: { enabled: false } }))).status).toBe(403);
      expect((await testRoute(req("/api/team-alerts/test", { token: t }))).status).toBe(403);
    }
    expect((await settingsGet(req("/api/team-alerts", { method: "GET" }))).status).toBe(401);
  });

  it("admins save with validation; the change is recorded as theirs", async () => {
    const bad = await settingsPut(req("/api/team-alerts", { method: "PUT", token: "t-admin", body: { enabled: true, recipient_email: "team@" } }));
    expect(bad.status).toBe(400);
    expect((await bad.json()).errors).toEqual({ recipient_email: "Enter a valid email address." });
    const ok = await settingsPut(req("/api/team-alerts", { method: "PUT", token: "t-admin", body: { enabled: true, recipient_email: " group@example.test ", send_flagged: true, send_reorder: false, send_expiry: true, send_aging: true } }));
    expect(ok.status).toBe(200);
    expect((await ok.json()).settings).toMatchObject({ enabled: true, recipient_email: "group@example.test", send_reorder: false });
    expect((await q(`select updated_by from team_alert_settings`))[0].updated_by).toBe(adminUser);
    const got = await (await settingsGet(req("/api/team-alerts", { method: "GET", token: "t-admin" }))).json();
    expect(got.settings.recipient_email).toBe("group@example.test");
    expect(got.log.length).toBeLessThanOrEqual(10);
    expect(got.lastDigestAt).not.toBeNull();
    expect(JSON.stringify(got)).not.toMatch(/RESEND|api[_-]?key/i);
  });

  it("the test email goes to the recipient at most once a minute", async () => {
    await enable({ recipient_email: "group@example.test" });
    const first = await testRoute(req("/api/team-alerts/test", { token: "t-admin" }));
    expect(first.status).toBe(200);
    expect(h.sent.map((m) => [m.to[0], m.subject, m.extras.headers?.["X-ERP-Alert"]])).toEqual([["group@example.test", "[ERP] Test email", "test"]]);
    const again = await testRoute(req("/api/team-alerts/test", { token: "t-admin" }));
    expect(again.status).toBe(429);
    expect((await again.json()).error).toMatch(/One test a minute/);
    expect(h.sent).toHaveLength(1);
  });
});
