"use client";

/**
 * Activity log entries: one line each (when, who, summary) that expands to
 * the "Field: old value -> new value" lines. Used by the History drawer.
 */
import { useState } from "react";
import { formatNyDateTime } from "@/lib/nyTime";
import { ACTION_LABEL, changeLines, summaryFor, type ActivityRow } from "@/lib/activity/pure";

export function ChangeLines({ row }: { row: ActivityRow }) {
  const lines = changeLines(row.changes);
  if (!lines.length) return <p className="text-xs text-fg">No field details for this entry.</p>;
  return (
    <ul className="space-y-0.5 text-xs text-fg" data-testid="change-lines">
      {lines.map((l, i) => (
        <li key={i} className="break-words">
          {l}
        </li>
      ))}
    </ul>
  );
}

export function ActivityEntryList({ rows }: { rows: ActivityRow[] }) {
  const [open, setOpen] = useState<Record<string, boolean>>({});
  return (
    <ul className="divide-y divide-line-soft" data-testid="history-entries">
      {rows.map((r) => {
        const expanded = !!open[r.id];
        return (
          <li key={r.id} className="py-2">
            <button
              type="button"
              className="flex w-full flex-col items-start text-left text-xs text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600"
              aria-expanded={expanded}
              onClick={() => setOpen((m) => ({ ...m, [r.id]: !m[r.id] }))}
            >
              <span className="font-medium text-fg-1">{summaryFor(r)}</span>
              <span>
                {formatNyDateTime(r.occurred_at)} · {r.actor_name} · {ACTION_LABEL[r.action] ?? r.action}
              </span>
            </button>
            {expanded && (
              <div className="mt-1 rounded-md bg-surface-muted p-2">
                <ChangeLines row={r} />
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
