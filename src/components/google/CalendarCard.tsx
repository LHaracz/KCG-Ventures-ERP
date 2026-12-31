"use client";

/**
 * Google Workspace › Calendar (admin only): the one-way sync of ERP dates to
 * the shared "KCG ERP Operations" calendar. An on/off switch, a switch per
 * category, Sync now, the last run (New York time) with its counts and
 * latest failures, and how to share the calendar. Never shows tokens.
 */
import { useCallback, useEffect, useState } from "react";
import { useSupabase } from "@/components/InstantProvider";
import { toast } from "@/components/ui/Toast";
import { formatNyDateTime } from "@/lib/nyTime";
import { CATEGORIES, CATEGORY_LABEL, type Category } from "@/lib/google/calendarCategories";
import { loadCalendar, saveCalendar, syncCalendarNow, type CalendarState } from "@/lib/google/client";
import type { SyncStatus } from "@/lib/google/calendarSync";

const card = "space-y-3 rounded-md border border-line bg-surface p-4 text-sm text-fg";
const btn = "rounded-md bg-emerald-700 px-3 py-1.5 text-sm font-medium text-white hover:bg-emerald-800 disabled:opacity-70";
const warn = "rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-black";

const OUTCOME_TEXT: Record<SyncStatus, string> = {
  ok: "Calendar synced.",
  disabled: "The calendar sync is off.",
  not_connected: "Google isn't connected.",
  needs_permission: "Calendar needs permission. Reconnect.",
  not_configured: "Google isn't set up on the server yet.",
  busy: "A sync is running or ran less than a minute ago. Try again in a minute.",
  error: "The sync couldn't finish. See the failures below.",
};

export function CalendarCard({ connected }: { connected: boolean }) {
  const { supabase } = useSupabase();
  const [data, setData] = useState<CalendarState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await loadCalendar(supabase));
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [supabase]);
  useEffect(() => {
    void load();
  }, [load, connected]);

  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    try {
      await fn();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const save = (patch: Partial<Record<Category | "enabled", boolean>>) =>
    run(`save-${Object.keys(patch)[0]}`, async () => {
      setData(await saveCalendar(supabase, patch));
    });
  const syncNow = () =>
    run("sync", async () => {
      const r = await syncCalendarNow(supabase);
      const text = OUTCOME_TEXT[r.status] ?? "Done.";
      if (r.status === "ok") toast.success(r.result?.remaining ? `${text} ${r.result.remaining} changes continue on the next run.` : text);
      else toast.error(text);
      await load();
    });

  const s = data?.settings;
  const r = s?.last_result ?? null;
  const ready = !!data && data.connected && data.permission;

  return (
    <section className={card} aria-labelledby="g-calendar" data-testid="calendar-card">
      <h2 id="g-calendar" className="text-base font-semibold text-fg-1">
        Calendar
      </h2>
      <p>
        Puts key ERP dates on a shared Google Calendar, &quot;{s?.calendar_name ?? "KCG ERP Operations"}&quot;, as all-day events with a reminder the day before. The sync is one-way: edit dates in the ERP; changes made in
        Google Calendar are overwritten. Done, cancelled, received and deleted items are removed.
      </p>
      {error ? (
        <p className="text-sm text-danger-600" role="alert">
          {error}
        </p>
      ) : null}
      {!data && !error ? <p>Loading…</p> : null}
      {data && data.connected && !data.permission ? (
        <p className={warn} data-testid="calendar-permission">
          Calendar needs permission.{" "}
          <a href="/api/google/connect" className="font-medium text-emerald-800 underline">
            Reconnect
          </a>
        </p>
      ) : null}
      {data && !data.connected ? <p data-testid="calendar-not-connected">Connect Google above to use the calendar.</p> : null}

      {s ? (
        <>
          <label className="flex items-center gap-2 font-medium text-fg-1">
            <input type="checkbox" role="switch" name="enabled" aria-checked={s.enabled} checked={s.enabled} disabled={busy !== null} onChange={(e) => void save({ enabled: e.target.checked })} className="h-4 w-4 accent-emerald-700" />
            Sync ERP dates to Google Calendar
          </label>
          <fieldset className="space-y-1">
            <legend className="font-medium text-fg-1">Include</legend>
            {CATEGORIES.map((c) => (
              <label key={c} className="flex items-center gap-2">
                <input type="checkbox" role="switch" name={c} aria-checked={s[c]} checked={s[c]} disabled={busy !== null} onChange={(e) => void save({ [c]: e.target.checked })} className="h-4 w-4 accent-emerald-700" />
                {CATEGORY_LABEL[c]}
              </label>
            ))}
          </fieldset>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className={btn} disabled={busy !== null || !ready || !s.enabled} onClick={() => void syncNow()}>
              {busy === "sync" ? "Syncing…" : "Sync now"}
            </button>
          </div>
          <p data-testid="calendar-last">
            <span className="font-medium text-fg-1">Last sync</span> {s.last_sync_at ? `${formatNyDateTime(s.last_sync_at)} (New York)` : "never"}
            {r ? ` · Created ${r.created} · Updated ${r.updated} · Deleted ${r.deleted} · Failed ${r.failed}${r.remaining ? ` · ${r.remaining} to go on the next run` : ""}` : ""}
          </p>
          {r?.error ? <p className="text-danger-600">{r.error}</p> : null}
          {r && r.failures.length > 0 ? (
            <div>
              <h3 className="font-semibold text-fg-1">Latest failures</h3>
              <ul className="list-disc pl-5" data-testid="calendar-failures">
                {r.failures.map((f) => (
                  <li key={`${f.source_type}:${f.source_id}`}>
                    {f.title}: {f.error}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          <p>
            {s.has_calendar ? "Share this calendar from Google Calendar with your team (Settings and sharing)." : "The calendar is created on the first sync. Then share it from Google Calendar with your team (Settings and sharing)."}
          </p>
        </>
      ) : null}
    </section>
  );
}
