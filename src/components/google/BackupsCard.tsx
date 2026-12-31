"use client";

/**
 * Google Workspace › Backups (admin only): the nightly export of the ERP's
 * data to Google Drive. On/off switch, Run backup now, the last success (New
 * York time) with size, tables and row counts, the last 14 runs, what is
 * left out on purpose, and the weekly compliance documents result. A banner
 * when the last success is more than 36 hours old. Never shows secrets.
 */
import { useCallback, useEffect, useState } from "react";
import { useSupabase } from "@/components/InstantProvider";
import { toast } from "@/components/ui/Toast";
import { formatNyDateTime } from "@/lib/nyTime";
import { loadBackups, runBackupNow, saveBackupsEnabled, type BackupsState } from "@/lib/google/client";

const card = "space-y-3 rounded-md border border-line bg-surface p-4 text-sm text-fg";
const btn = "rounded-md bg-emerald-700 px-3 py-1.5 text-sm font-medium text-white hover:bg-emerald-800 disabled:opacity-70";
const warn = "rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-black";
const STATUS_TEXT = { running: "Running", succeeded: "Succeeded", failed: "Failed", partial: "Partial" } as const;
const STATUS_CLASS = {
  running: "border border-input-border text-fg",
  succeeded: "bg-emerald-700 text-white",
  failed: "border border-red-300 bg-red-50 text-danger-700",
  partial: "border border-amber-300 bg-amber-50 text-black",
} as const;

export function formatBytes(n: number | null | undefined): string {
  if (n == null) return "—";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(1)} GB`;
}

export function BackupsCard({ connected }: { connected: boolean }) {
  const { supabase } = useSupabase();
  const [data, setData] = useState<BackupsState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [showTables, setShowTables] = useState(false);

  const load = useCallback(async () => {
    try {
      setData(await loadBackups(supabase));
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

  const s = data?.settings;
  const lastOk = data?.runs.find((r) => r.status === "succeeded" || r.status === "partial") ?? null;
  const docs = s?.last_documents_result ?? null;
  const running = !!s?.running || data?.runs[0]?.status === "running";

  return (
    <section className={card} aria-labelledby="g-backups" data-testid="backups-card">
      <h2 id="g-backups" className="text-base font-semibold text-fg-1">
        Backups
      </h2>
      <p>
        Every night the ERP&apos;s data is exported to Google Drive (KCG ERP / Backups / year / month) as one zip of CSV files, for recovery after a mistaken delete or a bad migration. Kept 30 days, plus the first backup of each
        month for 12 months. Compliance files (COAs, SOP PDFs) are copied on Sundays. Restoring is done by hand from the zip&apos;s RESTORE.txt.
      </p>
      {error ? (
        <p className="text-sm text-danger-600" role="alert">
          {error}
        </p>
      ) : null}
      {!data && !error ? <p>Loading…</p> : null}
      {data?.stale ? (
        <p className={warn} role="alert" data-testid="backup-stale">
          The nightly backup is stale: no successful backup in over 36 hours{s?.last_success_at ? ` (last success ${formatNyDateTime(s.last_success_at)}, New York)` : ""}. Check the latest run below and run a backup now.
        </p>
      ) : null}
      {data && !data.connected ? <p data-testid="backups-not-connected">Connect Google above to use backups.</p> : null}

      {s ? (
        <>
          <label className="flex items-center gap-2 font-medium text-fg-1">
            <input
              type="checkbox"
              role="switch"
              name="backups_enabled"
              aria-checked={s.enabled}
              checked={s.enabled}
              disabled={busy !== null}
              onChange={(e) =>
                void run("enable", async () => {
                  setData(await saveBackupsEnabled(supabase, e.target.checked));
                })
              }
              className="h-4 w-4 accent-emerald-700"
            />
            Back up the ERP to Google Drive every night
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className={btn}
              disabled={busy !== null || !s.enabled || !data.connected || running}
              onClick={() =>
                void run("run", async () => {
                  await runBackupNow(supabase);
                  toast.success("Backup started. It can take a few minutes; this card updates when you reload it.");
                  await load();
                })
              }
            >
              {running ? "Backup running…" : "Run backup now"}
            </button>
            <button type="button" className="rounded-md border border-line-strong bg-surface px-3 py-1.5 text-sm font-medium text-fg-1 hover:bg-surface-strong disabled:opacity-70" disabled={busy !== null} onClick={() => void run("reload", load)}>
              Refresh
            </button>
          </div>
          <p data-testid="backup-last">
            <span className="font-medium text-fg-1">Last success</span> {s.last_success_at ? `${formatNyDateTime(s.last_success_at)} (New York)` : "never"}
            {lastOk ? ` · ${formatBytes(lastOk.bytes)} · ${lastOk.tables_total} tables · ${lastOk.rows_total.toLocaleString("en-US")} rows` : ""}
          </p>
          {lastOk && lastOk.tables.length ? (
            <div>
              <button type="button" className="font-medium text-success-700 underline" aria-expanded={showTables} onClick={() => setShowTables((v) => !v)}>
                {showTables ? "Hide row counts" : "Show row counts per table"}
              </button>
              {showTables ? (
                <ul className="mt-1 grid grid-cols-1 gap-x-4 text-xs sm:grid-cols-3" data-testid="backup-tables">
                  {lastOk.tables.map((t) => (
                    <li key={t.table}>
                      {t.table}: {t.rows.toLocaleString("en-US")}
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}

          <div>
            <h3 className="font-semibold text-fg-1">Recent runs</h3>
            {data.runs.length === 0 ? (
              <p>No backups yet.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs" data-testid="backup-runs">
                  <thead>
                    <tr className="border-b border-line">
                      <th className="py-1 pr-3 font-semibold">Started (New York)</th>
                      <th className="py-1 pr-3 font-semibold">Status</th>
                      <th className="py-1 pr-3 font-semibold">How</th>
                      <th className="py-1 pr-3 font-semibold">Tables</th>
                      <th className="py-1 pr-3 font-semibold">Rows</th>
                      <th className="py-1 pr-3 font-semibold">Size</th>
                      <th className="py-1 font-semibold">Note</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.runs.map((r) => (
                      <tr key={r.id} className="border-b border-line align-top">
                        <td className="py-1 pr-3">{formatNyDateTime(r.started_at)}</td>
                        <td className="py-1 pr-3">
                          <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${STATUS_CLASS[r.status]}`}>{STATUS_TEXT[r.status]}</span>
                        </td>
                        <td className="py-1 pr-3">{r.trigger === "cron" ? "Nightly" : "Manual"}</td>
                        <td className="py-1 pr-3">
                          {r.tables_done}/{r.tables_total}
                        </td>
                        <td className="py-1 pr-3">{r.rows_total.toLocaleString("en-US")}</td>
                        <td className="py-1 pr-3">{formatBytes(r.bytes)}</td>
                        <td className="py-1">{r.error ?? (r.status === "running" ? `In progress (${r.phase ?? "starting"})` : r.deleted_from_drive_at ? "Moved to the Drive trash (retention)" : "")}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div data-testid="backup-documents">
            <h3 className="font-semibold text-fg-1">Weekly compliance documents</h3>
            {docs ? (
              <>
                <p>
                  {docs.finished_at ? `${formatNyDateTime(docs.finished_at)} (New York): ` : ""}
                  {docs.copied} copied, {docs.updated} updated, {docs.unchanged} unchanged, {docs.skipped.length} skipped (over 50 MB), {docs.failed.length} failed.
                </p>
                {docs.skipped.length || docs.failed.length ? (
                  <ul className="list-disc pl-5 text-xs">
                    {docs.skipped.map((x) => (
                      <li key={`s-${x.path}`}>
                        Skipped {x.path} ({formatBytes(x.size)})
                      </li>
                    ))}
                    {docs.failed.map((x) => (
                      <li key={`f-${x.path}`}>
                        Failed {x.path}: {x.error}
                      </li>
                    ))}
                  </ul>
                ) : null}
              </>
            ) : (
              <p>Not run yet (Sundays).</p>
            )}
          </div>

          <details data-testid="backup-excluded">
            <summary className="cursor-pointer font-semibold text-fg-1">Left out on purpose ({data.excluded.length})</summary>
            <ul className="mt-1 list-disc pl-5 text-xs">
              {data.excluded.map((x) => (
                <li key={`${x.table}.${x.column ?? "*"}`}>
                  {x.column ? `${x.table}.${x.column}` : `${x.table} (whole table)`}: {x.reason}
                </li>
              ))}
            </ul>
          </details>
        </>
      ) : null}
    </section>
  );
}
