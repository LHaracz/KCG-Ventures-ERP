"use client";

import { EmptyState } from "@/components/ui/EmptyState";
import { Skeleton } from "@/components/ui/Skeleton";
import { useEffect, useState } from "react";
import Link from "next/link";
import { useSupabase } from "@/components/InstantProvider";
import { useAccess } from "@/components/access/AccessProvider";
import { requestNavBadgesRefresh } from "@/lib/navBadges";
import { formatPoQty, onOrderByMaterial, reorderRows, type ParMaterial, type ReorderRow, type TrackedLine } from "@/lib/poTracking";

type ParStatusRow = ParMaterial & { preferred_supplier: string | null; lead_time_days: number | null };
type Row = ReorderRow & { preferredSupplier: string | null; leadTimeDays: number | null };

export const REORDER_FEATURES = ["inventory.raw_materials", "inventory.purchase_orders"] as const;

/** Computes the Reorder rows from what the two read functions return (the same rule as the Alerts badge). */
export function buildReorder(materials: ParStatusRow[], lines: TrackedLine[]): Row[] {
  const byId = new Map(materials.map((m) => [m.id, m]));
  return reorderRows(materials, onOrderByMaterial(lines, materials)).map((r) => ({
    ...r,
    preferredSupplier: byId.get(r.id)?.preferred_supplier ?? null,
    leadTimeDays: byId.get(r.id)?.lead_time_days ?? null,
  }));
}

/**
 * Alerts page: raw materials that need a reorder (on hand + on order below
 * par), most short relative to par first. Computed when the page loads,
 * never stored: nothing is written (no notifications rows). Only for Raw
 * Materials or Procurement holders.
 */
export function ReorderSection() {
  const { supabase } = useSupabase();
  const { hasAny, has, loading: accessLoading } = useAccess();
  const allowed = !accessLoading && hasAny(REORDER_FEATURES);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!allowed) return;
    let alive = true;
    (async () => {
      const [m, l] = await Promise.all([supabase.rpc("raw_materials_par_status"), supabase.rpc("po_lines_for_raw_materials")]);
      if (!alive) return;
      if (m.error || l.error) {
        setError((m.error ?? l.error)?.message ?? "Couldn't load the reorder list.");
        setRows([]);
        return;
      }
      setRows(buildReorder((m.data ?? []) as ParStatusRow[], (l.data ?? []) as TrackedLine[]));
      // The sidebar's Alerts count uses the same rule: refresh it so they match.
      requestNavBadgesRefresh();
    })();
    return () => {
      alive = false;
    };
  }, [allowed, supabase]);

  if (!allowed) return null;
  const showLead = !!rows?.some((r) => r.leadTimeDays != null);
  const openHref = (name: string) =>
    has("inventory.raw_materials") ? `/inventory?q=${encodeURIComponent(name)}` : "/inventory/procurement";

  return (
    <section className="rounded-md border border-line bg-surface p-4" aria-labelledby="reorder-heading" data-testid="reorder-section">
      <h2 id="reorder-heading" className="text-sm font-semibold text-fg-1">
        Reorder
        {rows && rows.length > 0 ? <span className="ml-2 rounded-full bg-pill-neutral px-2 py-0.5 text-[11px] font-bold text-pill-neutral-fg">{rows.length}</span> : null}
      </h2>
      <p className="mt-0.5 text-xs text-fg-muted">Raw materials below par even counting what&apos;s on open purchase orders. Worked out when this page opens.</p>
      {rows === null ? (
        <Skeleton variant="table" rows={4} columns={5} label="Loading reorder alerts" className="mt-2" />
      ) : error ? (
        <p className="mt-2 text-xs text-danger-700" role="alert">
          {error}
        </p>
      ) : rows.length === 0 ? (
        <EmptyState message="Nothing needs a reorder." />
      ) : (
        <div className="mt-3 overflow-x-auto">
          <table className="min-w-full border-collapse text-left text-xs" data-testid="reorder-table">
            <thead className="bg-surface-muted text-[11px] text-fg">
              <tr>
                {["Name", "On hand", "Par", "On order", "Short by", "Preferred supplier", ...(showLead ? ["Lead time"] : []), ""].map((h, i) => (
                  <th key={`${h}-${i}`} className="px-2 py-1.5 font-semibold">
                    {h === "" ? <span className="sr-only">Open</span> : h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const u = r.unit ? ` ${r.unit}` : "";
                return (
                  <tr key={r.id} className="border-b border-line-soft text-fg" data-testid="reorder-row">
                    <td className="px-2 py-1.5 font-medium">{r.name}</td>
                    <td className="px-2 py-1.5 tabular-nums">{formatPoQty(r.onHand) + u}</td>
                    <td className="px-2 py-1.5 tabular-nums">{formatPoQty(r.par) + u}</td>
                    <td className="px-2 py-1.5 tabular-nums">{r.onOrder == null ? "Unknown" : r.onOrder > 0 ? formatPoQty(r.onOrder) + u : "—"}</td>
                    <td className="px-2 py-1.5 font-semibold tabular-nums">{formatPoQty(r.shortBy) + u}</td>
                    <td className="px-2 py-1.5">{r.preferredSupplier ?? "—"}</td>
                    {showLead ? <td className="px-2 py-1.5">{r.leadTimeDays == null ? "—" : `${r.leadTimeDays} day${r.leadTimeDays === 1 ? "" : "s"}`}</td> : null}
                    <td className="px-2 py-1.5 text-right">
                      <Link href={openHref(r.name)} className="font-medium text-success-700 underline" aria-label={`Open ${r.name}`}>
                        Open
                      </Link>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
