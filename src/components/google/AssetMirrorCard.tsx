"use client";

/**
 * Google Workspace › Asset mirror (admin only): an organized copy of every
 * uploaded Marketing Hub asset in Google Drive, by category. The ERP keeps
 * serving assets from its own storage. The first full copy starts only
 * after a preview (count, total size, what's skipped) and a confirmation,
 * then runs in steps with visible progress; afterwards saves keep it in
 * sync, and a nightly run catches up. Never shows tokens.
 */
import { useCallback, useEffect, useState } from "react";
import { useSupabase } from "@/components/InstantProvider";
import { toast } from "@/components/ui/Toast";
import { formatNyDateTime } from "@/lib/nyTime";
import { loadMirror, previewMirror, retryMirror, runMirrorStep, setMirrorEnabled, startMirror, type MirrorPreview, type MirrorState } from "@/lib/google/client";
import { formatBytes } from "./BackupsCard";

const card = "space-y-3 rounded-md border border-line bg-surface p-4 text-sm text-fg";
const btn = "rounded-md bg-emerald-700 px-3 py-1.5 text-sm font-medium text-white hover:bg-emerald-800 disabled:opacity-70";
const btnSecondary = "rounded-md border border-line-strong bg-surface px-3 py-1.5 text-sm font-medium text-fg-1 hover:bg-surface-strong disabled:opacity-70";
const warn = "rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-black";

export function AssetMirrorCard({ connected }: { connected: boolean }) {
  const { supabase } = useSupabase();
  const [data, setData] = useState<MirrorState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [preview, setPreview] = useState<MirrorPreview | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number; failed: number } | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await loadMirror(supabase));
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

  /** Runs sync steps until nothing is left (or a step makes no progress), showing progress. */
  const syncLoop = async (total: number) => {
    let done = 0;
    let failed = 0;
    let lastRemaining = Infinity;
    setProgress({ done, total, failed });
    for (let i = 0; i < 500; i++) {
      const r = await runMirrorStep(supabase);
      if (r.status === "busy") {
        await new Promise((res) => setTimeout(res, 3000));
        continue;
      }
      if (r.status !== "ok" || !r.result) {
        toast.error(r.status === "not_connected" ? "Google isn't connected. The mirror catches up after you reconnect." : (r.result?.error ?? "The sync couldn't finish."));
        break;
      }
      done += r.result.copied + r.result.shortcuts + r.result.moved + r.result.renamed + r.result.skipped;
      failed += r.result.failed;
      setProgress({ done, total: Math.max(total, done + r.result.remaining), failed });
      if (r.result.remaining === 0 || r.result.remaining >= lastRemaining) break;
      lastRemaining = r.result.remaining;
    }
    await load();
  };

  const s = data?.settings;
  const confirmed = !!s?.confirmed_at;

  return (
    <section className={card} aria-labelledby="g-mirror" data-testid="mirror-card">
      <h2 id="g-mirror" className="text-base font-semibold text-fg-1">
        Asset mirror
      </h2>
      <p>
        Keeps an organized copy of every uploaded Marketing Hub asset (photos, HEIC, PDFs, GIFs and videos) in Google Drive: KCG ERP / Marketing / Assets / category, with archived assets in an Archived folder.
        Renames, category changes, archiving and restoring follow automatically. The ERP keeps serving assets from its own storage, so nothing slows down or depends on Google; links aren&apos;t copied.
      </p>
      {error ? (
        <p className="text-sm text-danger-600" role="alert">
          {error}
        </p>
      ) : null}
      {!data && !error ? <p>Loading…</p> : null}
      {data && !connected ? (
        <p className={warn} data-testid="mirror-paused">
          Paused while Google isn&apos;t connected. It catches up after you reconnect.
        </p>
      ) : null}

      {data && !confirmed && !preview && !progress ? (
        <button type="button" className={btn} disabled={busy !== null || !connected} onClick={() => void run("preview", async () => setPreview(await previewMirror(supabase)))} data-testid="mirror-preview">
          Set up the mirror…
        </button>
      ) : null}

      {preview && !progress ? (
        <div className={warn} data-testid="mirror-confirm">
          <p>
            {preview.files} file{preview.files === 1 ? "" : "s"} ({formatBytes(preview.bytes)}) will be copied to Google Drive.
            {preview.already_in_drive ? ` ${preview.already_in_drive} large video${preview.already_in_drive === 1 ? " is" : "s are"} already in Drive and get a shortcut in their category folder.` : ""}
            {" "}Nothing in the ERP changes.
          </p>
          {preview.skipped.length ? (
            <>
              <p className="mt-1">
                {preview.skipped.length} file{preview.skipped.length === 1 ? "" : "s"} over 1 GB will be skipped:
              </p>
              <ul className="list-disc pl-5 text-xs">
                {preview.skipped.map((x) => (
                  <li key={x.id}>
                    {x.title} ({formatBytes(x.size_bytes)})
                  </li>
                ))}
              </ul>
            </>
          ) : null}
          <div className="mt-2 flex gap-2">
            <button
              type="button"
              className={btn}
              disabled={busy !== null}
              onClick={() =>
                void run("start", async () => {
                  if (!confirmed) await startMirror(supabase);
                  const total = preview.files + preview.already_in_drive + preview.skipped.length;
                  setPreview(null);
                  await syncLoop(total);
                  toast.success("The asset mirror is up to date.");
                })
              }
            >
              {confirmed ? "Sync now" : `Copy ${preview.files} file${preview.files === 1 ? "" : "s"}`}
            </button>
            <button type="button" className={btnSecondary} disabled={busy !== null} onClick={() => setPreview(null)}>
              Cancel
            </button>
          </div>
        </div>
      ) : null}

      {progress ? (
        <div data-testid="mirror-progress" aria-live="polite">
          <progress className="w-full accent-emerald-700" max={Math.max(1, progress.total)} value={Math.min(progress.total, progress.done + progress.failed)} />
          <p>
            {progress.done} of {progress.total} done{progress.failed ? `, ${progress.failed} failed` : ""}
            {busy ? "…" : "."}
          </p>
          {!busy ? (
            <button type="button" className={btnSecondary} onClick={() => setProgress(null)}>
              Done
            </button>
          ) : null}
        </div>
      ) : null}

      {data && confirmed && s ? (
        <>
          <label className="flex items-center gap-2 font-medium text-fg-1">
            <input
              type="checkbox"
              role="switch"
              name="mirror_enabled"
              aria-checked={s.enabled}
              checked={s.enabled}
              disabled={busy !== null}
              onChange={(e) =>
                void run("enable", async () => {
                  setData(await setMirrorEnabled(supabase, e.target.checked));
                })
              }
              className="h-4 w-4 accent-emerald-700"
            />
            Keep the Drive mirror in sync
          </label>
          <p data-testid="mirror-counts">
            <span className="font-medium text-fg-1">In Drive</span> {data.counts.synced} ({formatBytes(data.bytes)}) · <span className="font-medium text-fg-1">Failed</span> {data.counts.failed} ·{" "}
            <span className="font-medium text-fg-1">Skipped</span> {data.counts.skipped} · <span className="font-medium text-fg-1">Last sync</span> {s.last_run_at ? `${formatNyDateTime(s.last_run_at)} (New York)` : "never"}
          </p>
          {!preview && !progress ? (
            <div className="flex flex-wrap gap-2">
              <button type="button" className={btn} disabled={busy !== null || !connected || !s.enabled || s.running} onClick={() => void run("sync", async () => setPreview(await previewMirror(supabase)))}>
                {s.running ? "Syncing…" : "Sync now…"}
              </button>
              {data.counts.failed ? (
                <button type="button" className={btnSecondary} disabled={busy !== null} onClick={() => void run("retry", async () => { await retryMirror(supabase); toast.success("Failed copies will try again on the next sync."); await load(); })}>
                  Retry failed
                </button>
              ) : null}
            </div>
          ) : null}
          {data.failures.length ? (
            <div>
              <h3 className="font-semibold text-fg-1">Failed</h3>
              <ul className="list-disc pl-5 text-xs" data-testid="mirror-failures">
                {data.failures.map((f) => (
                  <li key={f.asset_id}>
                    {f.title}: {f.error}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {data.skipped.length ? (
            <div>
              <h3 className="font-semibold text-fg-1">Skipped (over 1 GB)</h3>
              <ul className="list-disc pl-5 text-xs" data-testid="mirror-skipped">
                {data.skipped.map((f) => (
                  <li key={f.asset_id}>
                    {f.title} ({formatBytes(f.size_bytes)})
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
