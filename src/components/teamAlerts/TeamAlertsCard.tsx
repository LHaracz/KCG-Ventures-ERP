"use client";

/**
 * Notification Settings: "Team alert emails" (admins only; the routes and
 * the database also require admin). Enable switch, the shared recipient,
 * which alerts to send, a test email (once a minute), the last digest and
 * the last 10 results. Never shows the email sender's key.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { useAccess } from "@/components/access/AccessProvider";
import { useSupabase } from "@/components/InstantProvider";
import { toast } from "@/components/ui/Toast";
import { useUnsavedChangesGuard } from "@/components/ui/useUnsavedChangesGuard";
import { formatNyDateTime } from "@/lib/nyTime";
import { RECIPIENT_HELP, validateSettings, type SettingsDraft } from "@/lib/teamAlerts/teamAlerts";
import { TeamAlertsError, loadTeamAlerts, saveTeamAlerts, sendTeamAlertTest, type TeamAlertLogRow } from "@/lib/teamAlerts/client";

const EMPTY: SettingsDraft = { recipient_email: "", enabled: false, send_flagged: true, send_reorder: true, send_expiry: true, send_aging: true };
const TYPES: Array<{ key: keyof SettingsDraft; label: string; help: string }> = [
  { key: "send_flagged", label: "Flagged orders", help: "An email when someone flags an order (at most 5 an hour), plus open flags in the digest." },
  { key: "send_reorder", label: "Reorder needed", help: "Raw materials below par with too little on order (daily digest)." },
  { key: "send_expiry", label: "Expired and expiring", help: "Ingredient lots and batches expired or expiring within 90 days (daily digest)." },
  { key: "send_aging", label: "Orders past the on-time target", help: "Open orders not shipped by the end of the next business day (daily digest)." },
];
const RESULT_LABEL: Record<string, string> = { sent: "Sent", skipped_rate_limit: "Skipped (hourly limit)", skipped_disabled: "Skipped (off)", failed: "Failed" };
const TYPE_LABEL: Record<string, string> = { flagged: "Flagged order", digest: "Daily digest", test: "Test" };
const inputCls =
  "w-full rounded-md border border-line-strong bg-surface px-2 py-1.5 text-fg shadow-sm focus:border-emerald-600 focus:outline-none focus:ring-1 focus:ring-emerald-600";

type Stored = Partial<Omit<SettingsDraft, "recipient_email">> & { recipient_email?: string | null };
const draftOf = (s: Stored | null): SettingsDraft => ({
  recipient_email: s?.recipient_email ?? "",
  enabled: s?.enabled ?? EMPTY.enabled,
  send_flagged: s?.send_flagged ?? EMPTY.send_flagged,
  send_reorder: s?.send_reorder ?? EMPTY.send_reorder,
  send_expiry: s?.send_expiry ?? EMPTY.send_expiry,
  send_aging: s?.send_aging ?? EMPTY.send_aging,
});
const sameDraft = (a: SettingsDraft, b: SettingsDraft) => JSON.stringify({ ...a, recipient_email: a.recipient_email.trim() }) === JSON.stringify({ ...b, recipient_email: b.recipient_email.trim() });

export function TeamAlertsCard() {
  const { me } = useAccess();
  if (!me?.isAdmin) return null;
  return <TeamAlertsCardInner />;
}

function TeamAlertsCardInner() {
  const { supabase } = useSupabase();
  const [saved, setSaved] = useState<SettingsDraft>(EMPTY);
  const [draft, setDraft] = useState<SettingsDraft>(EMPTY);
  const [log, setLog] = useState<TeamAlertLogRow[]>([]);
  const [lastDigestAt, setLastDigestAt] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [errors, setErrors] = useState<Partial<Record<keyof SettingsDraft, string>>>({});
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const dirty = !loading && !sameDraft(draft, saved);
  const guard = useUnsavedChangesGuard(dirty);

  const load = useCallback(async () => {
    try {
      const data = await loadTeamAlerts(supabase);
      const d = draftOf(data.settings);
      setSaved(d);
      setDraft(d);
      setLog(data.log);
      setLastDigestAt(data.lastDigestAt);
      setLoadError(null);
    } catch (e) {
      setLoadError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [supabase]);
  useEffect(() => {
    void load();
  }, [load]);

  const save = async () => {
    const errs = validateSettings(draft);
    setErrors(errs);
    if (Object.keys(errs).length) return;
    setSaving(true);
    try {
      const r = await saveTeamAlerts(supabase, draft);
      const d = draftOf(r.settings);
      setSaved(d);
      setDraft(d);
      guard.release();
      toast.success("Team alert settings saved.");
    } catch (e) {
      if (e instanceof TeamAlertsError) setErrors(e.errors);
      toast.error((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const test = async () => {
    setTesting(true);
    try {
      await sendTeamAlertTest(supabase);
      toast.success(`Test email sent to ${saved.recipient_email}.`);
      void load();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setTesting(false);
    }
  };

  const recipientId = "team-alert-recipient";
  const canTest = useMemo(() => !!saved.recipient_email && !dirty, [saved.recipient_email, dirty]);

  return (
    <section className="space-y-4 rounded-md border border-line bg-surface p-4 text-xs text-fg" aria-labelledby="team-alerts-title" data-testid="team-alerts-card">
      {guard.modal}
      <div>
        <h2 id="team-alerts-title" className="text-base font-semibold text-fg-1">
          Team alert emails
        </h2>
        <p className="mt-1 text-fg">
          Instant emails when someone flags an order, and one daily digest (about 7:30 AM New York time in winter, 8:30 AM in summer) of reorders, expiring stock, late orders and open flags. Emails carry order numbers, product names, quantities and dates only, never customer details. Off until you turn it on and set the recipient.
        </p>
      </div>
      {loading ? (
        <p>Loading…</p>
      ) : loadError ? (
        <p className="text-sm text-danger-600" role="alert">
          {loadError}
        </p>
      ) : (
        <form
          className="space-y-4"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <label className="flex items-center gap-2 text-sm font-medium text-fg-1">
            <input
              type="checkbox"
              role="switch"
              aria-checked={draft.enabled}
              checked={draft.enabled}
              onChange={(e) => setDraft((d) => ({ ...d, enabled: e.target.checked }))}
              className="h-4 w-4 accent-emerald-700"
              name="enabled"
            />
            Send team alert emails
          </label>
          <div>
            <label htmlFor={recipientId} className="mb-1 block font-medium text-fg-1">
              Recipient email
            </label>
            <input
              id={recipientId}
              name="recipient_email"
              type="email"
              value={draft.recipient_email}
              onChange={(e) => setDraft((d) => ({ ...d, recipient_email: e.target.value }))}
              aria-invalid={!!errors.recipient_email}
              aria-describedby={`${recipientId}-help`}
              className={`${inputCls} ${errors.recipient_email ? "border-red-500" : ""}`}
            />
            <p id={`${recipientId}-help`} className="mt-1 text-[11px] text-fg">
              {RECIPIENT_HELP}
            </p>
            {errors.recipient_email ? (
              <p className="mt-1 text-[11px] font-medium text-danger-600" role="alert">
                {errors.recipient_email}
              </p>
            ) : null}
          </div>
          <fieldset className="space-y-2">
            <legend className="mb-1 font-medium text-fg-1">Alerts to send</legend>
            {TYPES.map((t) => (
              <label key={t.key} className="flex items-start gap-2">
                <input
                  type="checkbox"
                  name={t.key}
                  checked={draft[t.key] as boolean}
                  onChange={(e) => setDraft((d) => ({ ...d, [t.key]: e.target.checked }))}
                  className="mt-0.5 h-4 w-4 accent-emerald-700"
                />
                <span>
                  <span className="font-medium text-fg-1">{t.label}</span>
                  <span className="block text-[11px] text-fg">{t.help}</span>
                </span>
              </label>
            ))}
          </fieldset>
          <div className="flex flex-wrap items-center gap-2">
            <button type="submit" disabled={saving} className="rounded-md bg-emerald-700 px-3 py-1.5 text-sm font-medium text-white hover:bg-emerald-800 disabled:opacity-70">
              {saving ? "Saving…" : "Save team alerts"}
            </button>
            <button
              type="button"
              onClick={() => void test()}
              disabled={testing || !canTest}
              className="rounded-md border border-line-strong bg-surface px-3 py-1.5 text-sm font-medium text-fg-1 hover:bg-surface-strong disabled:opacity-70"
              title={canTest ? undefined : "Save a recipient first"}
            >
              {testing ? "Sending…" : "Send test email"}
            </button>
            {dirty ? <span className="text-fg">Unsaved changes</span> : null}
          </div>
          <div className="space-y-1 border-t border-line pt-3">
            <p>
              <span className="font-medium text-fg-1">Last digest sent:</span> {lastDigestAt ? `${formatNyDateTime(lastDigestAt)} (New York)` : "Not yet"}
            </p>
            <p className="font-medium text-fg-1">Recent results</p>
            {log.length === 0 ? (
              <p>Nothing sent yet.</p>
            ) : (
              <ul className="space-y-0.5" data-testid="team-alerts-log">
                {log.map((r) => (
                  <li key={r.id}>
                    {formatNyDateTime(r.sent_at)} · {TYPE_LABEL[r.alert_type] ?? r.alert_type} · {r.alert_type === "test" ? "test" : r.subject_key.split("@")[0]} · <span className={r.result === "failed" ? "font-medium text-danger-600" : "font-medium"}>{RESULT_LABEL[r.result] ?? r.result}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </form>
      )}
    </section>
  );
}
