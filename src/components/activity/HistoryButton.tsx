"use client";

/**
 * "History" on a record (admins only; hidden entirely for everyone else):
 * a drawer with that record's activity log entries, newest first, loaded
 * when it opens. The route re-checks admin.
 */
import { useEffect, useId, useState } from "react";
import { useAccess } from "@/components/access/AccessProvider";
import { EmptyState } from "@/components/ui/EmptyState";
import { Skeleton } from "@/components/ui/Skeleton";
import { fetchHistory } from "@/lib/activity/client";
import type { ActivityRow, HistoryKind } from "@/lib/activity/pure";
import { ActivityEntryList } from "./ActivityEntries";

const btnCls =
  "inline-flex items-center justify-center whitespace-nowrap rounded-md border border-line-strong bg-surface px-2 py-1 text-xs font-medium text-fg shadow-sm hover:bg-surface-muted";

export function HistoryButton({
  kind,
  id,
  label = "History",
  className = btnCls,
  title,
  wrapClassName,
}: {
  kind: HistoryKind;
  id: string;
  label?: string;
  className?: string;
  title?: string;
  /** Optional wrapper, rendered only for admins (so nothing changes for anyone else). */
  wrapClassName?: string;
}) {
  const { me } = useAccess();
  const [open, setOpen] = useState(false);
  if (!me?.active || !me.isAdmin) return null;
  const inner = (
    <>
      <button type="button" className={className} onClick={() => setOpen(true)} data-testid="history-button">
        {label}
      </button>
      {open && <HistoryDrawer kind={kind} id={id} title={title} onClose={() => setOpen(false)} />}
    </>
  );
  return wrapClassName ? <div className={wrapClassName}>{inner}</div> : inner;
}

export function HistoryDrawer({ kind, id, title, onClose }: { kind: HistoryKind; id: string; title?: string; onClose: () => void }) {
  const [rows, setRows] = useState<ActivityRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const titleId = useId();
  useEffect(() => {
    let cancelled = false;
    fetchHistory(kind, id)
      .then((r) => !cancelled && setRows(r.rows))
      .catch((e: Error) => !cancelled && setError(e.message));
    return () => {
      cancelled = true;
    };
  }, [kind, id]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/40" role="dialog" aria-modal="true" aria-labelledby={titleId} data-testid="history-drawer" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="flex h-full w-full max-w-md flex-col border-l border-line bg-surface text-fg shadow-lg">
        <div className="flex items-start justify-between gap-2 border-b border-line p-3">
          <div>
            <h2 id={titleId} className="text-sm font-semibold text-fg-1">
              History
            </h2>
            {title && <p className="text-xs text-fg">{title}</p>}
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="text-sm text-fg hover:text-fg-3">
            ✕
          </button>
        </div>
        <div className="flex-1 overflow-y-auto p-3">
          {error && (
            <p role="alert" className="rounded-md border border-red-300 bg-red-50 p-2 text-xs text-danger-800">
              {error}
            </p>
          )}
          {!rows && !error && <Skeleton variant="detail" label="Loading history" />}
          {rows && rows.length === 0 && <EmptyState message="No recorded changes for this record yet." />}
          {rows && rows.length > 0 && <ActivityEntryList rows={rows} />}
        </div>
        <p className="border-t border-line p-2 text-[11px] text-fg">Admins only. Read only: entries can&apos;t be edited or deleted.</p>
      </div>
    </div>
  );
}
