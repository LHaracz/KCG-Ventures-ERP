// team_alert_emails.sql against the real migrations in PGlite (invented data,
// example.test addresses): exactly one settings row, admin-only access, the
// email format check, an append-only log only the server writes, and the
// unique index that stops a second "sent" for the same flag event or day.
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { addEmployee, applyPolicies, asAnon, asOwner, asService, asUser, createAccessDb, migration } from "./helpers/accessDb";

let pg: PGlite;
let admin: string;
let staff: string;
const q = async <T = Record<string, unknown>>(sql: string, p: unknown[] = []) => (await pg.query<T>(sql, p)).rows;
const errorOf = async (sql: string, p: unknown[] = []) => {
  try {
    await pg.query(sql, p);
  } catch (e) {
    return (e as Error).message;
  }
  return "no error";
};

beforeAll(async () => {
  ({ pg } = await createAccessDb());
  admin = (await addEmployee(pg, { roles: ["Admin"] })).userId;
  await applyPolicies(pg);
  staff = (await addEmployee(pg, { roles: [] })).userId;
  await asOwner(pg);
  await pg.exec(migration("team_alert_emails.sql"));
  await pg.exec(migration("team_alert_emails.sql")); // safe to run again
}, 120_000);

describe("settings", () => {
  it("exactly one row, disabled by default", async () => {
    expect(await q(`select id, enabled, recipient_email, send_flagged, send_reorder, send_expiry, send_aging from team_alert_settings`)).toEqual([
      { id: 1, enabled: false, recipient_email: null, send_flagged: true, send_reorder: true, send_expiry: true, send_aging: true },
    ]);
    expect(await errorOf(`insert into team_alert_settings (id) values (2)`)).toMatch(/team_alert_settings_one_row/);
    expect(await errorOf(`insert into team_alert_settings (id) values (1)`)).toMatch(/duplicate key|unique/);
  });

  it("format check on the recipient; turning it on needs a recipient", async () => {
    expect(await errorOf(`update team_alert_settings set recipient_email = 'team@'`)).toMatch(/team_alert_settings_email_format/);
    expect(await errorOf(`update team_alert_settings set enabled = true`)).toMatch(/team_alert_settings_enabled_needs_recipient/);
    expect(await errorOf(`update team_alert_settings set recipient_email = 'team@example.test', enabled = true`)).toBe("no error");
    expect(await errorOf(`update team_alert_settings set recipient_email = null, enabled = false`)).toBe("no error");
  });

  it("admins read, insert and update (recording who); nobody else can", async () => {
    await asUser(pg, admin);
    expect(await errorOf(`update team_alert_settings set recipient_email = 'team@example.test', send_aging = false`)).toBe("no error");
    expect((await q(`select recipient_email, updated_by from team_alert_settings`))[0]).toEqual({ recipient_email: "team@example.test", updated_by: admin });
    expect(await errorOf(`delete from team_alert_settings`)).toMatch(/permission denied/);
    await asUser(pg, staff);
    expect(await q(`select id from team_alert_settings`)).toEqual([]);
    await q(`update team_alert_settings set recipient_email = 'other@example.test'`); // no visible rows: nothing changes
    expect(await errorOf(`insert into team_alert_settings (id) values (1)`)).toMatch(/row-level security|permission denied|duplicate/);
    await asAnon(pg);
    expect(await errorOf(`select id from team_alert_settings`)).toMatch(/permission denied/);
    await asOwner(pg);
    expect((await q(`select recipient_email from team_alert_settings`))[0].recipient_email).toBe("team@example.test");
  });
});

describe("alert_email_log", () => {
  it("only the server writes it; admins read it", async () => {
    await asService(pg);
    expect(await errorOf(`insert into alert_email_log (alert_type, subject_key, result) values ('flagged', '#2663@2026-12-21T12:00:00.000Z', 'sent')`)).toBe("no error");
    for (const u of [admin, staff]) {
      await asUser(pg, u);
      expect(await errorOf(`insert into alert_email_log (alert_type, subject_key, result) values ('digest', '2026-12-21', 'sent')`)).toMatch(/permission denied/);
    }
    await asUser(pg, admin);
    expect((await q(`select subject_key from alert_email_log`)).length).toBe(1);
    await asUser(pg, staff);
    expect(await q(`select id from alert_email_log`)).toEqual([]);
    await asOwner(pg);
  });

  it("a flag event or a digest date is \"sent\" at most once; skips and failures can repeat", async () => {
    await asService(pg);
    expect(await errorOf(`insert into alert_email_log (alert_type, subject_key, result) values ('flagged', '#2663@2026-12-21T12:00:00.000Z', 'sent')`)).toMatch(/alert_email_log_sent_once|duplicate key/);
    expect(await errorOf(`insert into alert_email_log (alert_type, subject_key, result) values ('flagged', '#2663@2026-12-21T13:00:00.000Z', 'sent')`)).toBe("no error"); // a re-flag
    for (let i = 0; i < 2; i++) {
      expect(await errorOf(`insert into alert_email_log (alert_type, subject_key, result, error) values ('digest', '2026-12-21', 'failed', 'Sender refused')`)).toBe("no error");
      expect(await errorOf(`insert into alert_email_log (alert_type, subject_key, result) values ('flagged', '#2670@x', 'skipped_rate_limit')`)).toBe("no error");
    }
    expect(await errorOf(`insert into alert_email_log (alert_type, subject_key, result, item_keys) values ('digest', '2026-12-21', 'sent', array['reorder:m1'])`)).toBe("no error");
    expect(await errorOf(`insert into alert_email_log (alert_type, subject_key, result) values ('digest', '2026-12-21', 'sent')`)).toMatch(/alert_email_log_sent_once|duplicate key/);
    expect(await errorOf(`insert into alert_email_log (alert_type, subject_key, result) values ('sms', 'x', 'sent')`)).toMatch(/alert_email_log_type_ok/);
    expect(await errorOf(`insert into alert_email_log (alert_type, subject_key, result) values ('digest', 'x', 'queued')`)).toMatch(/alert_email_log_result_ok/);
    await asOwner(pg);
  });

  it("is append-only, even for the owner and the server", async () => {
    await asOwner(pg);
    expect(await errorOf(`update alert_email_log set result = 'failed'`)).toMatch(/append-only/);
    expect(await errorOf(`delete from alert_email_log`)).toMatch(/append-only/);
    await asService(pg); // the server may only read and insert
    expect(await errorOf(`update alert_email_log set result = 'failed'`)).toMatch(/append-only|permission denied/);
    expect(await errorOf(`delete from alert_email_log`)).toMatch(/append-only|permission denied/);
    await asOwner(pg);
  });
});
