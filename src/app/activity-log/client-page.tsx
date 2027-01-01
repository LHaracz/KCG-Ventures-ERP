"use client";

/**
 * Activity Log (admins only; the page, its routes and the table all require
 * admin). Who changed what, and when, for high-value changes: filter by
 * dates (last 30 days by default, New York), people, area and action, and
 * search the record labels. 50 per page from the server; a row expands to
 * its "Field: old -> new" lines and has a copy-link. Read only: nothing here
 * edits or deletes entries.
 */
import { Fragment, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { AuthGuard } from "@/components/AuthGuard";
import { useAccess } from "@/components/access/AccessProvider";
import { ChangeLines } from "@/components/activity/ActivityEntries";
import { CopyButton } from "@/components/ui/CopyButton";
import { EmptyState } from "@/components/ui/EmptyState";
import { Skeleton } from "@/components/ui/Skeleton";
import { RestoredFiltersLine, usePersistedFilters } from "@/components/ui/usePersistedFilters";
import { fetchActivity, type ActivityPageResult } from "@/lib/activity/client";
import { ACTIONS, ACTION_LABEL, AREAS, effectiveRange, summaryFor } from "@/lib/activity/pure";
import { formatNyDate, formatNyDateTime } from "@/lib/nyTime";

const FILTERS = {
  al_from: { default: "", label: (v: string) => (v ? `From ${v}` : null) },
  al_to: { default: "", label: (v: string) => (v ? `To ${v}` : null) },
  al_people: { default: "", label: (v: string) => (v ? "People" : null) },
  al_area: { default: "", allowed: ["", ...AREAS], label: (v: string) => v || null },
  al_action: { default: "", allowed: ["", ...ACTIONS], label: (v: string) => (v ? ACTION_LABEL[v as keyof typeof ACTION_LABEL] : null) },
} as const;
const inputCls = "rounded-md border border-line-strong bg-surface px-2 py-1 text-xs text-fg shadow-sm focus:border-emerald-600 focus:outline-none focus:ring-1 focus:ring-emerald-600";
const btn = "inline-flex items-center justify-center whitespace-nowrap rounded-md border border-line-strong bg-surface px-2 py-1 text-xs font-medium text-fg shadow-sm hover:bg-surface-muted disabled:cursor-not-allowed disabled:opacity-70";

export default function ActivityLogPage() {
  return (
    <AuthGuard>
      <Suspense fallback={<Skeleton variant="table" label="Loading the activity log" />}>
        <ActivityLogInner />
      </Suspense>
    </AuthGuard>
  );
}

export function ActivityLogInner() {
  const { me } = useAccess();
  const filters = usePersistedFilters("activity-log", FILTERS);
  const f = filters.values;
  const entry = useSearchParams().get("entry");
  const [q, setQ] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<ActivityPageResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const range = effectiveRange({ from: f.al_from, to: f.al_to });
  const people = useMemo(() => (f.al_people ? f.al_people.split(",").filter(Boolean) : []), [f.al_people]);

  useEffect(() => {
    const t = window.setTimeout(() => {
      setSearch(q.trim());
      setPage(1);
    }, 300);
    return () => window.clearTimeout(t);
  }, [q]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await fetchActivity({ from: f.al_from, to: f.al_to, people: f.al_people, area: f.al_area, action: f.al_action, q: search, page, entry });
      setResult(r);
      setError(null);
      if (entry && r.rows[0]) setOpen({ [r.rows[0].id]: true });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [f.al_from, f.al_to, f.al_people, f.al_area, f.al_action, search, page, entry]);
  useEffect(() => {
    if (!me?.isAdmin) return;
    void load();
  }, [me?.isAdmin, load]);

  if (!me?.isAdmin) return null;
  const setFilter = (patch: Record<string, string | null>) => {
    filters.set(patch);
    setPage(1);
  };
  const togglePerson = (id: string, on: boolean) => setFilter({ al_people: (on ? [...new Set([...people, id])] : people.filter((p) => p !== id)).join(",") || null });
  const pages = result ? Math.max(1, Math.ceil(result.total / result.pageSize)) : 1;
  const filtered = !!(f.al_from || f.al_to || f.al_people || f.al_area || f.al_action || search);
  const origin = typeof window === "undefined" ? "" : window.location.origin;

  return (
    <div className="mx-auto max-w-7xl space-y-4 text-fg">
      <div>
        <h1 className="text-2xl font-semibold text-fg-1">Activity Log</h1>
        <p className="text-sm">Who changed what, and when, for high-value changes: prices and costs, formulas, purchase orders, invoices, production, inventory, permissions and settings. Admins only; entries can&apos;t be edited or deleted.</p>
      </div>
      {entry && (
        <p className="rounded-md border border-line bg-surface-muted p-2 text-xs" data-testid="entry-link-note">
          Showing one linked entry.{" "}
          <a href="/activity-log" className="font-medium text-success-700 underline">
            Show all
          </a>
        </p>
      )}
      <div className="flex flex-wrap items-end gap-2 rounded-md border border-line bg-surface p-3 text-xs" data-testid="activity-filters">
        <label className="flex flex-col gap-1 font-medium text-fg-1">
          From
          <input type="date" className={inputCls} value={range.from} onChange={(e) => setFilter({ al_from: e.target.value || null })} aria-label="From date" />
        </label>
        <label className="flex flex-col gap-1 font-medium text-fg-1">
          To
          <input type="date" className={inputCls} value={range.to} onChange={(e) => setFilter({ al_to: e.target.value || null })} aria-label="To date" />
        </label>
        <details className="relative">
          <summary className={`${btn} cursor-pointer list-none`} data-testid="people-filter">
            {people.length ? `${people.length} ${people.length === 1 ? "person" : "people"}` : "Everyone"}
          </summary>
          <div className="absolute z-20 mt-1 max-h-64 w-56 overflow-y-auto rounded-md border border-line bg-surface p-2 shadow-lg">
            {(result?.people ?? []).length === 0 && <p>No one yet.</p>}
            {(result?.people ?? []).map((p) => (
              <label key={p.id} className="flex items-center gap-2 py-0.5 text-fg-1">
                <input type="checkbox" className="h-3.5 w-3.5" checked={people.includes(p.id)} onChange={(e) => togglePerson(p.id, e.target.checked)} aria-label={p.name} />
                {p.name}
              </label>
            ))}
          </div>
        </details>
        <label className="flex flex-col gap-1 font-medium text-fg-1">
          Area
          <select className={inputCls} value={f.al_area} onChange={(e) => setFilter({ al_area: e.target.value || null })} aria-label="Area">
            <option value="">All areas</option>
            {AREAS.map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 font-medium text-fg-1">
          Action
          <select className={inputCls} value={f.al_action} onChange={(e) => setFilter({ al_action: e.target.value || null })} aria-label="Action">
            <option value="">All actions</option>
            {ACTIONS.map((a) => (
              <option key={a} value={a}>
                {ACTION_LABEL[a]}
              </option>
            ))}
          </select>
        </label>
        <label className="flex min-w-[12rem] flex-1 flex-col gap-1 font-medium text-fg-1">
          Search records
          <input type="search" className={inputCls} value={q} onChange={(e) => setQ(e.target.value)} placeholder="PO 1042, a product name…" aria-label="Search records" />
        </label>
      </div>
      <RestoredFiltersLine summary={filters.restored} onReset={filters.reset} />
      {error && (
        <p role="alert" className="rounded-md border border-red-300 bg-red-50 p-2 text-xs text-danger-800">
          {error}
        </p>
      )}
      {!result && loading && <Skeleton variant="table" rows={8} columns={6} label="Loading the activity log" />}
      {result && result.rows.length === 0 && (
        <EmptyState
          variant={filtered ? "filtered" : "empty"}
          message={filtered ? undefined : "No changes recorded in this date range yet."}
          onClearFilters={() => {
            filters.reset();
            setQ("");
          }}
        />
      )}
      {result && result.rows.length > 0 && (
        <div className="overflow-x-auto rounded-md border border-line bg-surface" aria-busy={loading}>
          <table className="w-full text-left text-xs" data-testid="activity-table">
            <thead className="bg-surface-muted text-fg-1">
              <tr>
                <th className="px-3 py-2 font-semibold">When</th>
                <th className="px-3 py-2 font-semibold">Who</th>
                <th className="px-3 py-2 font-semibold">Area</th>
                <th className="px-3 py-2 font-semibold">Action</th>
                <th className="px-3 py-2 font-semibold">Record</th>
                <th className="px-3 py-2 font-semibold">Summary</th>
                <th className="px-3 py-2 font-semibold">
                  <span className="sr-only">Link</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {result.rows.map((r) => {
                const expanded = !!open[r.id];
                return (
                  <Fragment key={r.id}>
                    <tr
                      className="cursor-pointer border-t border-line-soft align-top hover:bg-surface-muted"
                      onClick={() => setOpen((m) => ({ ...m, [r.id]: !m[r.id] }))}
                      aria-expanded={expanded}
                      data-testid="activity-row"
                    >
                      <td className="whitespace-nowrap px-3 py-2">{formatNyDateTime(r.occurred_at)}</td>
                      <td className="px-3 py-2">{r.actor_name}</td>
                      <td className="px-3 py-2">{r.area}</td>
                      <td className="px-3 py-2">{ACTION_LABEL[r.action] ?? r.action}</td>
                      <td className="px-3 py-2 font-medium text-fg-1">{r.record_label ?? "—"}</td>
                      <td className="px-3 py-2">
                        <button type="button" className="text-left underline decoration-dotted" aria-expanded={expanded} onClick={(e) => { e.stopPropagation(); setOpen((m) => ({ ...m, [r.id]: !m[r.id] })); }}>
                          {summaryFor(r)}
                        </button>
                      </td>
                      <td className="px-3 py-2" onClick={(e) => e.stopPropagation()}>
                        <CopyButton text={`${origin}/activity-log?entry=${r.id}`} what="link to this entry" reveal="always" />
                      </td>
                    </tr>
                    {expanded && (
                      <tr className="bg-surface-muted">
                        <td colSpan={7} className="px-3 py-2">
                          <ChangeLines row={r} />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {result && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <p data-testid="activity-footer">
            {result.total.toLocaleString("en-US")} matching · {result.all_rows.toLocaleString("en-US")} entries in all
            {result.oldest ? ` · oldest ${formatNyDate(result.oldest)}` : ""}. Kept permanently.
          </p>
          {pages > 1 && (
            <div className="flex items-center gap-2">
              <button type="button" className={btn} disabled={page <= 1 || loading} onClick={() => setPage((p) => p - 1)}>
                Previous
              </button>
              <span>
                Page {page} of {pages}
              </span>
              <button type="button" className={btn} disabled={page >= pages || loading} onClick={() => setPage((p) => p + 1)}>
                Next
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
