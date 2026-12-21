/**
 * Team alert emails (server, service role): sendTeamAlertEmail (send through
 * the existing email sender, then log), the instant flagged-order email, the
 * daily digest and the test email. Never throws into the caller; one server
 * log line on failure, without personal data. The typed flag reason is never
 * sent, logged or stored here.
 */
import { timingSafeEqual } from "node:crypto";
import { sendNotificationEmail } from "@/lib/sendNotificationEmail";
import { loadReorderInputs } from "@/lib/reorderServer";
import { loadExpiryInputs } from "@/lib/expiryServer";
import { expiryItems } from "@/lib/expiry";
import { onOrderByMaterial, reorderRows } from "@/lib/poTracking";
import { readCachedOrders } from "@/lib/fulfillmentOrdersLoader";
import { isOpenFlagged } from "@/lib/orderQueues";
import { onTimeDeadline } from "@/lib/opsMetrics";
import { nyToday } from "@/lib/nyTime";
import {
  HOUR_MS,
  buildDigest,
  buildFlaggedEmail,
  buildTestEmail,
  flagSubjectKey,
  flagType,
  testEmailAllowed,
  underHourlyCap,
  withinNotifyWindow,
  type AlertEmail,
  type AlertType,
  type DigestReorder,
} from "./teamAlerts";

/* eslint-disable @typescript-eslint/no-explicit-any -- Supabase client */
type Db = any;

export type TeamAlertSettings = {
  recipient_email: string | null;
  enabled: boolean;
  send_flagged: boolean;
  send_reorder: boolean;
  send_expiry: boolean;
  send_aging: boolean;
};
export type LogResult = "sent" | "skipped_rate_limit" | "skipped_disabled" | "failed";

type Sender = typeof sendNotificationEmail;
let sender: Sender = sendNotificationEmail;
/** Tests: replace the email sender. */
export function setTeamAlertSenderForTests(fn: Sender | null) {
  sender = fn ?? sendNotificationEmail;
}

/** "Authorization: Bearer <CRON_SECRET>", compared in constant time. No secret configured: always false. */
export function cronSecretMatches(header: string | null, secret: string | undefined): boolean {
  if (!secret || !header) return false;
  const a = Buffer.from(header);
  const b = Buffer.from(`Bearer ${secret}`);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** An error message safe to log and store: no email addresses, short. */
export function safeError(message: unknown): string {
  return String(message instanceof Error ? message.message : message)
    .replace(/[^\s@]+@[^\s@]+/g, "<address>")
    .replace(/\s+/g, " ")
    .slice(0, 300);
}
const logLine = (where: string, error: unknown) => console.error(`[team-alerts] ${where}: ${safeError(error)}`);

export async function loadTeamAlertSettings(db: Db): Promise<TeamAlertSettings | null> {
  const { data, error } = await db.from("team_alert_settings").select("recipient_email, enabled, send_flagged, send_reorder, send_expiry, send_aging").eq("id", 1).maybeSingle();
  if (error) throw new Error(`Could not read team alert settings: ${error.message}`);
  return (data as TeamAlertSettings | null) ?? null;
}

async function writeLog(db: Db, row: { alert_type: AlertType; subject_key: string; result: LogResult; error?: string | null; item_keys?: string[] | null }) {
  const { error } = await db.from("alert_email_log").insert({ ...row, subject_key: row.subject_key.slice(0, 120) });
  // A duplicate "sent" row means another call already recorded this send: fine.
  if (error && !/duplicate key|alert_email_log_sent_once|23505/.test(`${error.message} ${error.code ?? ""}`)) throw new Error(`Could not write the alert log: ${error.message}`);
}

async function alreadySent(db: Db, type: AlertType, subjectKey: string): Promise<boolean> {
  const { data, error } = await db.from("alert_email_log").select("id").eq("alert_type", type).eq("subject_key", subjectKey.slice(0, 120)).eq("result", "sent").limit(1);
  if (error) throw new Error(`Could not read the alert log: ${error.message}`);
  return (data ?? []).length > 0;
}

/** Records a skip (rate limit, disabled) without sending. */
export async function logSkip(db: Db, type: AlertType, subjectKey: string, result: "skipped_rate_limit" | "skipped_disabled") {
  try {
    await writeLog(db, { alert_type: type, subject_key: subjectKey, result });
  } catch (e) {
    logLine(`log ${type}`, e);
  }
}

/**
 * Sends one team alert to the recipient through the existing sender (from
 * address and key from the environment) and records the result. Returns the
 * result; never throws.
 */
export async function sendTeamAlertEmail(db: Db, to: string, email: AlertEmail, subjectKey: string, itemKeys: string[] | null = null): Promise<LogResult> {
  let result: LogResult = "failed";
  let err: string | null = null;
  try {
    const r = await sender([to], email.subject, email.html, { text: email.text, headers: email.headers });
    if (r.ok) result = "sent";
    else err = safeError(r.error ?? "The email sender refused the message.");
  } catch (e) {
    err = safeError(e);
  }
  if (err) logLine(`send ${email.type}`, err);
  try {
    await writeLog(db, { alert_type: email.type, subject_key: subjectKey, result, error: err, item_keys: itemKeys });
  } catch (e) {
    logLine(`log ${email.type}`, e);
  }
  return result;
}

// --- Instant flagged-order email ---------------------------------------------------------

export type FlagNotifyOutcome = LogResult | "not_flagged" | "stale" | "automatic" | "duplicate" | "disabled" | "rate_limited" | "error";

/**
 * For a manual flag set in the last 10 minutes: one email per flag event, at
 * most 5 an hour. Everything is read from the database (order_status, the
 * orders cache, the employee); nothing comes from the request.
 */
export async function notifyFlag(db: Db, orderId: string, opts: { now?: number; baseUrl: string | null }): Promise<FlagNotifyOutcome> {
  const now = opts.now ?? Date.now();
  try {
    const { data: st, error } = await db
      .from("order_status")
      .select("shopify_order_id, is_flagged, flagged_reason, flagged_at, flagged_by_account_id, status")
      .eq("shopify_order_id", orderId)
      .maybeSingle();
    if (error) throw new Error(`Could not read the order status: ${error.message}`);
    if (!st || !st.is_flagged) return "not_flagged";
    const flaggedAt: string | null = st.flagged_at ? new Date(st.flagged_at).toISOString() : null;
    if (!withinNotifyWindow(flaggedAt, now)) return "stale";
    if (flagType(st.flagged_reason) === "Out of stock") return "automatic"; // the digest covers automatic flags

    const { data: cache } = await db.from("fulfillment_orders_cache").select("payload").eq("shopify_order_id", orderId).maybeSingle();
    const orderNumber = String(cache?.payload?.name ?? orderId);
    const subjectKey = flagSubjectKey(orderNumber, flaggedAt!);
    if (await alreadySent(db, "flagged", subjectKey)) return "duplicate";

    const settings = await loadTeamAlertSettings(db);
    if (!settings?.enabled || !settings.send_flagged || !settings.recipient_email) {
      await logSkip(db, "flagged", subjectKey, "skipped_disabled");
      return "disabled";
    }
    const { data: recent, error: recentErr } = await db
      .from("alert_email_log")
      .select("sent_at")
      .eq("alert_type", "flagged")
      .eq("result", "sent")
      .gte("sent_at", new Date(now - HOUR_MS).toISOString());
    if (recentErr) throw new Error(`Could not read the alert log: ${recentErr.message}`);
    if (!underHourlyCap(((recent ?? []) as Array<{ sent_at: string }>).map((r) => new Date(r.sent_at).getTime()), now)) {
      await logSkip(db, "flagged", subjectKey, "skipped_rate_limit");
      return "rate_limited";
    }

    let firstName: string | null = null;
    if (st.flagged_by_account_id) {
      const { data: acc } = await db.from("employee_accounts").select("first_name").eq("id", st.flagged_by_account_id).maybeSingle();
      firstName = (acc?.first_name as string | null)?.trim() || null;
    }
    const email = buildFlaggedEmail({ orderNumber, orderId, reason: st.flagged_reason, flaggedByFirstName: firstName, flaggedAt: flaggedAt!, baseUrl: opts.baseUrl });
    return await sendTeamAlertEmail(db, settings.recipient_email, email, subjectKey);
  } catch (e) {
    logLine("flag notify", e);
    return "error";
  }
}

// --- Daily digest ----------------------------------------------------------------------------

export type DigestOutcome = { status: "sent" | "failed" | "already_sent" | "empty" | "disabled"; total?: number; dateKey: string };

async function preferredSuppliers(db: Db, materialIds: string[]): Promise<Map<string, string>> {
  if (!materialIds.length) return new Map();
  const { data, error } = await db.from("raw_material_suppliers").select("raw_material_id, supplier_id, archived_at").in("raw_material_id", materialIds).eq("is_preferred", true);
  if (error) throw new Error(`Could not read preferred suppliers: ${error.message}`);
  const links = ((data ?? []) as Array<{ raw_material_id: string; supplier_id: string; archived_at: string | null }>).filter((l) => !l.archived_at);
  if (!links.length) return new Map();
  const { data: sup, error: supErr } = await db.from("suppliers").select("id, name").in("id", [...new Set(links.map((l) => l.supplier_id))]);
  if (supErr) throw new Error(`Could not read suppliers: ${supErr.message}`);
  const names = new Map(((sup ?? []) as Array<{ id: string; name: string }>).map((x) => [x.id, x.name]));
  const out = new Map<string, string>();
  for (const l of links) if (names.get(l.supplier_id)) out.set(l.raw_material_id, names.get(l.supplier_id)!);
  return out;
}

/**
 * One digest per New York day, built with the same rules as the Alerts page
 * and the sidebar badges (reorderRows, expiryItems, the order queues) and the
 * Ops Metrics on-time target. Skips when disabled or there is nothing to report.
 */
export async function runTeamDigest(db: Db, opts: { now?: Date; baseUrl: string | null }): Promise<DigestOutcome> {
  const now = opts.now ?? new Date();
  const dateKey = nyToday(now);
  const settings = await loadTeamAlertSettings(db);
  if (!settings?.enabled || !settings.recipient_email) {
    await logSkip(db, "digest", dateKey, "skipped_disabled");
    return { status: "disabled", dateKey };
  }
  if (await alreadySent(db, "digest", dateKey)) return { status: "already_sent", dateKey };

  const sections = { reorder: settings.send_reorder, expiry: settings.send_expiry, aging: settings.send_aging, flagged: settings.send_flagged };
  let reorder: DigestReorder[] = [];
  if (sections.reorder) {
    const { materials, lines } = await loadReorderInputs(db);
    const rows = reorderRows(materials, onOrderByMaterial(lines, materials));
    const pref = await preferredSuppliers(db, rows.map((r) => r.id));
    reorder = rows.map((r) => ({ ...r, preferredSupplier: pref.get(r.id) ?? null }));
  }
  const expiry = sections.expiry ? (({ lots, batches }) => expiryItems(lots, batches, dateKey))(await loadExpiryInputs(db, dateKey, { lots: true, batches: true })) : [];
  let pastTarget: Array<{ orderId: string; orderNumber: string; placedAt: string }> = [];
  let flagged: Array<{ orderId: string; orderNumber: string; placedAt: string; reason: string | null; flaggedAt: string | null }> = [];
  if (sections.aging || sections.flagged) {
    const orders = await readCachedOrders(db);
    const open = orders.filter((o) => o.status !== "fulfilled");
    if (sections.aging)
      pastTarget = open
        .filter((o) => o.createdAt && now.getTime() > onTimeDeadline(new Date(o.createdAt).getTime()))
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
        .map((o) => ({ orderId: o.orderId, orderNumber: o.name, placedAt: o.createdAt }));
    if (sections.flagged)
      flagged = orders
        .filter((o) => isOpenFlagged(o))
        .sort((a, b) => (a.flaggedAt ?? "").localeCompare(b.flaggedAt ?? ""))
        .map((o) => ({ orderId: o.orderId, orderNumber: o.name, placedAt: o.createdAt, reason: o.flaggedReason, flaggedAt: o.flaggedAt }));
  }

  const { data: prev } = await db.from("alert_email_log").select("item_keys").eq("alert_type", "digest").eq("result", "sent").order("sent_at", { ascending: false }).limit(1);
  const prevRow = ((prev ?? []) as Array<{ item_keys: string[] | null }>)[0];
  const digest = buildDigest({ reorder, expiry, pastTarget, flagged, sections, previousKeys: prevRow ? new Set(prevRow.item_keys ?? []) : null, now, baseUrl: opts.baseUrl });
  if (!digest) return { status: "empty", dateKey };
  const result = await sendTeamAlertEmail(db, settings.recipient_email, digest, dateKey, digest.itemKeys);
  return { status: result === "sent" ? "sent" : "failed", total: digest.total, dateKey };
}

// --- Test email ----------------------------------------------------------------------------

export type TestOutcome = { status: "sent" | "failed" | "throttled" | "no_recipient"; retryAfterSeconds?: number };

export async function sendTestEmail(db: Db, opts: { now?: Date; baseUrl: string | null }): Promise<TestOutcome> {
  const now = opts.now ?? new Date();
  const settings = await loadTeamAlertSettings(db);
  if (!settings?.recipient_email) return { status: "no_recipient" };
  const { data, error } = await db.from("alert_email_log").select("sent_at").eq("alert_type", "test").order("sent_at", { ascending: false }).limit(1);
  if (error) throw new Error(`Could not read the alert log: ${error.message}`);
  const last = ((data ?? []) as Array<{ sent_at: string }>)[0];
  const lastMs = last ? new Date(last.sent_at).getTime() : null;
  if (!testEmailAllowed(lastMs, now.getTime())) return { status: "throttled", retryAfterSeconds: Math.ceil((60_000 - (now.getTime() - lastMs!)) / 1000) };
  const result = await sendTeamAlertEmail(db, settings.recipient_email, buildTestEmail(opts.baseUrl, now), `test@${now.toISOString()}`);
  return { status: result === "sent" ? "sent" : "failed" };
}
