/**
 * The backup chain (server): runs one step, then, if there's more to do,
 * calls the backup route again (protected by CRON_SECRET) so the next step
 * runs in a fresh serverless call. Also sends the "backup is stale" team
 * email, at most once a day while stale. Never throws.
 */
import { ALERT_HEADER, type AlertEmail } from "@/lib/teamAlerts/teamAlerts";
import { loadTeamAlertSettings, sendTeamAlertEmail } from "@/lib/teamAlerts/server";
import { formatNyDateTime } from "@/lib/nyTime";
import { nyDateKey, safeError } from "@/lib/google/pure";
import { backupStep, loadBackupSettings, type StepResult } from "./run";
import { isStale, STALE_HOURS } from "./pure";

/* eslint-disable @typescript-eslint/no-explicit-any -- Supabase client */
type Db = any;

export const BACKUP_ROUTE = "/api/cron/backup";
let fetcher: typeof fetch = (...a) => fetch(...a);
/** Tests: the continuation call. */
export function setBackupFetchForTests(f: typeof fetch | null) {
  fetcher = f ?? ((...a) => fetch(...a));
}

/** Asks for the next step in a new call; waits only for the route to accept it. */
export async function continueBackup(baseUrl: string | null, secret: string | undefined): Promise<boolean> {
  if (!baseUrl || !secret) return false; // the next daily run (or Run backup now) picks it up
  try {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 15_000);
    const res = await fetcher(`${baseUrl.replace(/\/+$/, "")}${BACKUP_ROUTE}?continue=1`, { headers: { Authorization: `Bearer ${secret}` }, signal: ctl.signal });
    clearTimeout(timer);
    return res.ok;
  } catch (e) {
    console.error(`[backup] continuation: ${safeError(e)}`);
    return false;
  }
}

export async function runBackupChain(db: Db, opts: { trigger: "cron" | "manual"; baseUrl: string | null; secret?: string; now?: () => number; budgetMs?: number }): Promise<StepResult> {
  const r = await backupStep(db, { trigger: opts.trigger, now: opts.now, budgetMs: opts.budgetMs });
  if (r.status === "continue") await continueBackup(opts.baseUrl, opts.secret ?? process.env.CRON_SECRET);
  return r;
}

export function buildStaleEmail(lastSuccessAt: string | null, baseUrl: string | null): AlertEmail {
  const when = lastSuccessAt ? `${formatNyDateTime(lastSuccessAt)} (New York)` : "never";
  const link = baseUrl ? `${baseUrl.replace(/\/+$/, "")}/google-workspace` : null;
  const text = `The nightly ERP backup to Google Drive hasn't succeeded in over ${STALE_HOURS} hours. Last success: ${when}.\nOpen Admin > Google Workspace > Backups to see the latest run and run a backup now.${link ? `\n\n${link}` : ""}\n`;
  const html = `<p><strong>The nightly ERP backup is stale.</strong> It hasn't succeeded in over ${STALE_HOURS} hours. Last success: ${when}.</p><p>Open Admin &gt; Google Workspace &gt; Backups to see the latest run and run a backup now.</p>${
    link ? `<p><a href="${link}" style="color:#047857">Google Workspace</a></p>` : ""
  }`;
  // The alert log accepts only its existing types; this send is logged as a digest-type email with its own subject key.
  return { subject: "[ERP] Nightly backup is stale", text, html, headers: { [ALERT_HEADER]: "backup-stale" }, type: "digest" };
}

/** One stale email per New York day while stale, through the team alert sender (no customer data). */
export async function notifyStaleBackup(db: Db, opts: { now?: number; baseUrl: string | null }): Promise<"not_stale" | "already_sent" | "disabled" | "sent" | "failed" | "error"> {
  const now = opts.now ?? Date.now();
  try {
    const s = await loadBackupSettings(db);
    if (!s || !isStale(s, now)) return "not_stale";
    const today = nyDateKey(new Date(now));
    if (s.last_stale_email_on && String(s.last_stale_email_on).slice(0, 10) === today) return "already_sent";
    const alerts = await loadTeamAlertSettings(db).catch(() => null);
    if (!alerts?.enabled || !alerts.recipient_email) return "disabled";
    const result = await sendTeamAlertEmail(db, alerts.recipient_email, buildStaleEmail(s.last_success_at, opts.baseUrl), `backup-stale@${today}`);
    if (result === "sent") await db.from("backup_settings").update({ last_stale_email_on: today }).eq("id", 1);
    return result === "sent" ? "sent" : "failed";
  } catch (e) {
    console.error(`[backup] stale email: ${safeError(e)}`);
    return "error";
  }
}
