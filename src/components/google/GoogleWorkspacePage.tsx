"use client";

/**
 * Google Workspace (Admin only). Cards: Connection (status, account,
 * Connect / Reconnect / Disconnect, scopes) and Drive archive (switch per
 * document type, counts, last upload, failures with Retry, and Archive
 * existing documents). Built as cards so later updates can add more. Never
 * shows tokens or secrets.
 */
import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useSupabase } from "@/components/InstantProvider";
import { toast } from "@/components/ui/Toast";
import { formatNyDateTime } from "@/lib/nyTime";
import { DOC_LABEL, DOC_TYPES, GOOGLE_SCOPES, type DocType } from "@/lib/google/pure";
import { backfillCount, backfillNext, disconnectGoogle, loadGoogleStatus, renameNext, renamePreview, retryArchive, saveArchiveToggles, type GoogleStatus, type Toggles } from "@/lib/google/client";
import { CalendarCard } from "./CalendarCard";
import { BackupsCard, formatBytes } from "./BackupsCard";
import { AssetMirrorCard } from "./AssetMirrorCard";

const card = "space-y-3 rounded-md border border-line bg-surface p-4 text-sm text-fg";
const btn = "rounded-md bg-emerald-700 px-3 py-1.5 text-sm font-medium text-white hover:bg-emerald-800 disabled:opacity-70";
const btnSecondary = "rounded-md border border-line-strong bg-surface px-3 py-1.5 text-sm font-medium text-fg-1 hover:bg-surface-strong disabled:opacity-70";
const warn = "rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-black";
const TOGGLE_KEY: Record<DocType, keyof Toggles> = { purchase_order: "archive_purchase_orders", invoice: "archive_invoices", line_sheet: "archive_line_sheets" };
const RESULT: Record<string, { text: string; tone: "ok" | "warn" }> = {
  connected: { text: "Google is connected.", tone: "ok" },
  not_configured: { text: "Google isn't set up on the server yet (see below).", tone: "warn" },
  bad_state: { text: "That sign-in couldn't be verified (it expired or came from another session). Try Connect again.", tone: "warn" },
  denied: { text: "Google access wasn't granted.", tone: "warn" },
  no_refresh_token: { text: "Google didn't grant offline access. Try Connect again.", tone: "warn" },
  scope_missing: { text: "The Drive permission wasn't granted. Try Connect again and allow it.", tone: "warn" },
  failed: { text: "Connecting Google failed. Try again.", tone: "warn" },
};
const STATUS_TEXT = { connected: "Connected", needs_reconnect: "Needs reconnect", disconnected: "Not connected" } as const;

export function GoogleWorkspacePage() {
  const { supabase } = useSupabase();
  const params = useSearchParams();
  const result = params.get("google");
  const [data, setData] = useState<GoogleStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [toggles, setToggles] = useState<Toggles>({ archive_purchase_orders: false, archive_invoices: false, archive_line_sheets: false });
  const [backfill, setBackfill] = useState<{ total: number; byType: Record<DocType, number> } | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number; failed: number } | null>(null);
  const [rename, setRename] = useState<{ total: number; examples: Array<{ from: string; to: string }> } | null>(null);
  const [renameProgress, setRenameProgress] = useState<{ renamed: number; failed: number; total: number; errors: string[] } | null>(null);

  const load = useCallback(async () => {
    try {
      const s = await loadGoogleStatus(supabase);
      setData(s);
      if (s.connection) setToggles({ archive_purchase_orders: s.connection.archive_purchase_orders, archive_invoices: s.connection.archive_invoices, archive_line_sheets: s.connection.archive_line_sheets });
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [supabase]);
  useEffect(() => {
    void load();
  }, [load]);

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

  const status = data?.connection?.status ?? "disconnected";
  const connected = status === "connected";

  const onToggle = (t: DocType, on: boolean) =>
    run(`toggle-${t}`, async () => {
      const next = { ...toggles, [TOGGLE_KEY[t]]: on };
      await saveArchiveToggles(supabase, next);
      setToggles(next);
      setBackfill(null);
      toast.success(`${DOC_LABEL[t]} ${on ? "will be" : "won't be"} archived.`);
    });

  const startBackfill = () =>
    run("backfill-count", async () => {
      setBackfill(await backfillCount(supabase));
    });
  const confirmBackfill = () =>
    run("backfill", async () => {
      const total = backfill?.total ?? 0;
      let done = 0;
      let failed = 0;
      let remaining = total;
      setProgress({ done, total, failed });
      for (;;) {
        const r = await backfillNext(supabase);
        done += r.uploaded;
        failed += r.failed;
        setProgress({ done, total, failed });
        // Stop when finished, or when a batch made no progress (the rest can't be regenerated).
        if (r.remaining === 0 || r.processed === 0 || r.remaining >= remaining) break;
        remaining = r.remaining;
      }
      setBackfill(null);
      toast.success(`Archived ${done} document${done === 1 ? "" : "s"}${failed ? `, ${failed} failed (see below)` : ""}.`);
      await load();
    });

  const startRename = () =>
    run("rename-count", async () => {
      setRename(await renamePreview(supabase));
    });
  const confirmRename = () =>
    run("rename", async () => {
      const total = rename?.total ?? 0;
      const failedIds: string[] = [];
      const errors: string[] = [];
      let renamed = 0;
      setRenameProgress({ renamed, failed: 0, total, errors });
      for (;;) {
        const r = await renameNext(supabase, failedIds);
        renamed += r.renamed;
        for (const f of r.failures) {
          failedIds.push(f.id);
          if (errors.length < 10) errors.push(`${f.name}: ${f.error}`);
        }
        setRenameProgress({ renamed, failed: failedIds.length, total, errors: [...errors] });
        if (r.remaining === 0 || r.processed === 0) break;
      }
      setRename(null);
      toast.success(`Renamed ${renamed} file${renamed === 1 ? "" : "s"}${failedIds.length ? `, ${failedIds.length} failed` : ""}.`);
      await load();
    });

  return (
    <div className="mx-auto max-w-5xl space-y-4 text-fg">
      <div>
        <h1 className="text-2xl font-semibold text-fg-1">Google Workspace</h1>
        <p className="text-sm">Connect the business&apos;s Google account and keep a copy of every issued purchase order, invoice and line sheet in Google Drive.</p>
      </div>
      {result && RESULT[result] ? (
        <p className={RESULT[result].tone === "ok" ? "rounded-md border border-line-strong bg-surface px-3 py-2 text-sm text-fg" : warn} role="status" data-testid="google-result">
          {RESULT[result].text}
        </p>
      ) : null}
      {error ? (
        <p className="text-sm text-danger-600" role="alert">
          {error}
        </p>
      ) : null}
      {!data && !error ? <p className="text-sm">Loading…</p> : null}

      {data ? (
        <>
          <section className={card} aria-labelledby="g-connection" data-testid="connection-card">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 id="g-connection" className="text-base font-semibold text-fg-1">
                Connection
              </h2>
              <span data-testid="connection-status" className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${connected ? "bg-emerald-700 text-white" : status === "needs_reconnect" ? "border border-red-300 bg-red-50 text-danger-700" : "border border-input-border text-fg"}`}>
                {STATUS_TEXT[status]}
              </span>
            </div>
            {!data.configured ? (
              <p className={warn} data-testid="not-configured">
                Not configured: set {data.missing.join(", ")} in Vercel, then redeploy.
              </p>
            ) : null}
            {status === "needs_reconnect" ? (
              <p className={warn} data-testid="needs-reconnect">
                Google stopped accepting the saved access{data.connection?.last_error ? ` (${data.connection.last_error})` : ""}. Reconnect to resume archiving.
              </p>
            ) : null}
            <dl className="grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-[160px_1fr]">
              <dt className="font-medium text-fg-1">Account</dt>
              <dd data-testid="account-email">{data.connection?.account_email ?? "—"}</dd>
              <dt className="font-medium text-fg-1">Permissions</dt>
              <dd>{data.connection?.granted_scopes ? data.connection.granted_scopes.split(/\s+/).join(", ") : `Will ask for: ${GOOGLE_SCOPES.join(", ")} (only files the ERP creates)`}</dd>
              {data.connection?.connected_at ? (
                <>
                  <dt className="font-medium text-fg-1">Connected</dt>
                  <dd>{formatNyDateTime(data.connection.connected_at)} (New York)</dd>
                </>
              ) : null}
              {data.redirectUri ? (
                <>
                  <dt className="font-medium text-fg-1">Redirect URI</dt>
                  <dd className="break-all">{data.redirectUri}</dd>
                </>
              ) : null}
            </dl>
            <div className="flex flex-wrap gap-2">
              {data.configured && !connected ? (
                <a href="/api/google/connect" className={btn} data-testid="connect">
                  {status === "needs_reconnect" ? "Reconnect" : "Connect Google"}
                </a>
              ) : null}
              {data.configured && connected ? (
                <a href="/api/google/connect" className={btnSecondary}>
                  Reconnect
                </a>
              ) : null}
              {status !== "disconnected" ? (
                <button
                  type="button"
                  className={btnSecondary}
                  disabled={busy !== null}
                  onClick={() => {
                    if (!window.confirm("Disconnect Google? Archiving stops. Files already in Drive stay there.")) return;
                    void run("disconnect", async () => {
                      await disconnectGoogle(supabase);
                      toast.success("Google disconnected.");
                      await load();
                    });
                  }}
                >
                  Disconnect
                </button>
              ) : null}
            </div>
          </section>

          <section className={card} aria-labelledby="g-archive" data-testid="archive-card">
            <h2 id="g-archive" className="text-base font-semibold text-fg-1">
              Drive archive
            </h2>
            <p>
              When a document is downloaded as a file (issued), a copy goes to Drive: KCG ERP / business / type / year. A changed document is saved again as v2, v3. Off by default.
            </p>
            <fieldset className="space-y-1">
              <legend className="font-medium text-fg-1">Archive these documents</legend>
              {DOC_TYPES.map((t) => (
                <label key={t} className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    role="switch"
                    aria-checked={toggles[TOGGLE_KEY[t]]}
                    checked={toggles[TOGGLE_KEY[t]]}
                    disabled={busy !== null}
                    onChange={(e) => void onToggle(t, e.target.checked)}
                    className="h-4 w-4 accent-emerald-700"
                    name={TOGGLE_KEY[t]}
                  />
                  {DOC_LABEL[t]}
                </label>
              ))}
            </fieldset>
            <p data-testid="archive-counts">
              <span className="font-medium text-fg-1">Uploaded</span> {data.archive.counts.uploaded} · <span className="font-medium text-fg-1">Pending</span> {data.archive.counts.pending} ·{" "}
              <span className="font-medium text-fg-1">Failed</span> {data.archive.counts.failed} · <span className="font-medium text-fg-1">Last upload</span>{" "}
              {data.archive.lastUploadAt ? `${formatNyDateTime(data.archive.lastUploadAt)} (New York)` : "none yet"}
            </p>

            {data.adLibrary ? (
              <p data-testid="ad-library-drive">
                <span className="font-medium text-fg-1">Ad Library files in Drive</span> {data.adLibrary.count} asset{data.adLibrary.count === 1 ? "" : "s"}, {formatBytes(data.adLibrary.bytes)}
                {data.adLibrary.quota ? ` · Drive storage used ${formatBytes(data.adLibrary.quota.usage)}${data.adLibrary.quota.limit ? ` of ${formatBytes(data.adLibrary.quota.limit)}` : ""}` : ""}. Drive storage is shared with Gmail on
                your Google plan.
              </p>
            ) : null}
            {data.archive.failures.length > 0 ? (
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <h3 className="font-semibold text-fg-1">Failures</h3>
                  <button type="button" className={btnSecondary} disabled={busy !== null || !connected} onClick={() => void run("retry-all", async () => { const r = await retryArchive(supabase); toast.success(`Retried ${r.tried}: ${r.uploaded} uploaded.`); await load(); })}>
                    Retry all
                  </button>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs" data-testid="failures">
                    <thead>
                      <tr className="border-b border-line">
                        <th className="py-1 pr-3 font-semibold">Document</th>
                        <th className="py-1 pr-3 font-semibold">Version</th>
                        <th className="py-1 pr-3 font-semibold">Attempts</th>
                        <th className="py-1 pr-3 font-semibold">Error</th>
                        <th className="py-1 font-semibold">
                          <span className="sr-only">Retry</span>
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.archive.failures.map((f) => (
                        <tr key={f.id} className="border-b border-line align-top">
                          <td className="py-1 pr-3">
                            {DOC_LABEL[f.doc_type as DocType]}: {f.doc_number}
                          </td>
                          <td className="py-1 pr-3">v{f.version}</td>
                          <td className="py-1 pr-3">{f.attempts}</td>
                          <td className="py-1 pr-3">{f.last_error ?? "—"}</td>
                          <td className="py-1">
                            <button type="button" className="font-medium text-success-700 underline disabled:opacity-70" disabled={busy !== null || !connected} onClick={() => void run(`retry-${f.id}`, async () => { await retryArchive(supabase, f.id); await load(); })}>
                              Retry
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : null}

            <div className="space-y-2 border-t border-line pt-3">
              <h3 className="font-semibold text-fg-1">Archive existing documents</h3>
              <p>Saves past documents of the types turned on above that were never archived, about 10 at a time.</p>
              {!backfill && !progress ? (
                <button type="button" className={btnSecondary} disabled={busy !== null || !connected} onClick={() => void startBackfill()} data-testid="backfill-start">
                  Archive existing documents…
                </button>
              ) : null}
              {backfill && !progress ? (
                <div className={warn} data-testid="backfill-confirm">
                  <p>
                    {backfill.total === 0
                      ? "Everything turned on is already archived."
                      : `${backfill.total} document${backfill.total === 1 ? "" : "s"} to archive (${DOC_TYPES.filter((t) => backfill.byType[t] > 0).map((t) => `${DOC_LABEL[t]}: ${backfill.byType[t]}`).join(", ")}).`}
                  </p>
                  {backfill.total > 0 ? (
                    <p className="mt-1">
                      Their PDFs are made again now and named with &quot;regenerated&quot; and today&apos;s date. Purchase orders and invoices print from the details saved with them; line sheets use today&apos;s product content and business profile.
                    </p>
                  ) : null}
                  <div className="mt-2 flex gap-2">
                    {backfill.total > 0 ? (
                      <button type="button" className={btn} disabled={busy !== null} onClick={() => void confirmBackfill()}>
                        Archive {backfill.total}
                      </button>
                    ) : null}
                    <button type="button" className={btnSecondary} disabled={busy !== null} onClick={() => setBackfill(null)}>
                      {backfill.total > 0 ? "Cancel" : "Close"}
                    </button>
                  </div>
                </div>
              ) : null}
              {progress ? (
                <div data-testid="backfill-progress" aria-live="polite">
                  <progress className="w-full accent-emerald-700" max={Math.max(1, progress.total)} value={progress.done + progress.failed} />
                  <p>
                    {progress.done} of {progress.total} archived{progress.failed ? `, ${progress.failed} failed` : ""}
                    {busy === "backfill" ? "…" : "."}
                  </p>
                  {busy !== "backfill" ? (
                    <button type="button" className={btnSecondary} onClick={() => setProgress(null)}>
                      Done
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>
            <div className="space-y-2 border-t border-line pt-3">
              <h3 className="font-semibold text-fg-1">Fix file names</h3>
              <p>Renames archived files in Drive to the current naming (line sheets: &quot;Line Sheet {"{retailer}"} {"{date}"}&quot;). Only the name changes; contents, folders and links stay. Safe to run again.</p>
              {!rename && !renameProgress ? (
                <button type="button" className={btnSecondary} disabled={busy !== null || !connected} onClick={() => void startRename()} data-testid="rename-start">
                  Fix file names…
                </button>
              ) : null}
              {rename && !renameProgress ? (
                <div className={warn} data-testid="rename-confirm">
                  <p>{rename.total === 0 ? "Every archived file already has the right name." : `${rename.total} file${rename.total === 1 ? "" : "s"} will be renamed in Drive, for example:`}</p>
                  {rename.examples.length ? (
                    <ul className="mt-1 list-disc pl-5">
                      {rename.examples.map((x) => (
                        <li key={x.from}>
                          {x.from} → {x.to}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  <div className="mt-2 flex gap-2">
                    {rename.total > 0 ? (
                      <button type="button" className={btn} disabled={busy !== null} onClick={() => void confirmRename()}>
                        Rename {rename.total}
                      </button>
                    ) : null}
                    <button type="button" className={btnSecondary} disabled={busy !== null} onClick={() => setRename(null)}>
                      {rename.total > 0 ? "Cancel" : "Close"}
                    </button>
                  </div>
                </div>
              ) : null}
              {renameProgress ? (
                <div data-testid="rename-progress" aria-live="polite">
                  <progress className="w-full accent-emerald-700" max={Math.max(1, renameProgress.total)} value={renameProgress.renamed + renameProgress.failed} />
                  <p>
                    {renameProgress.renamed} of {renameProgress.total} renamed{renameProgress.failed ? `, ${renameProgress.failed} failed` : ""}
                    {busy === "rename" ? "…" : "."}
                  </p>
                  {renameProgress.errors.length ? (
                    <ul className="list-disc pl-5 text-xs">
                      {renameProgress.errors.map((e) => (
                        <li key={e}>{e}</li>
                      ))}
                    </ul>
                  ) : null}
                  {busy !== "rename" ? (
                    <button type="button" className={btnSecondary} onClick={() => setRenameProgress(null)}>
                      Done
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>
          </section>

          <CalendarCard connected={connected} />

          <BackupsCard connected={connected} />

          <AssetMirrorCard connected={connected} />
        </>
      ) : null}
    </div>
  );
}
