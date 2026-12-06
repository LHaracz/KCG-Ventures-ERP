"use client";

import { EmptyState } from "@/components/ui/EmptyState";
import { Skeleton } from "@/components/ui/Skeleton";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useSupabase } from "@/components/InstantProvider";
import { useAccess } from "@/components/access/AccessProvider";
import { requestNavBadgesRefresh } from "@/lib/navBadges";
import { EXPIRY_WARNING_DAYS } from "@/lib/expiryConfig";
import { daysLeftLabel, expiryItems, type ExpiryItem } from "@/lib/expiry";
import { loadExpiryInputs } from "@/lib/expiryServer";
import { formatDate } from "@/lib/date";
import { nyToday } from "@/lib/nyTime";
import { LotEventDialog, type LotEventKind } from "@/components/lots/LotEventDialog";

const LOT_FEATURES = ["compliance.logs", "inventory.raw_materials"] as const;

/** Band chips: same colors in both themes. */
export const EXPIRY_BAND_CHIP = { expired: "bg-red-100 text-red-800", expiring: "bg-amber-100 text-amber-900" } as const;

/**
 * Alerts page: ingredient lots (active) and finished batches (with stock)
 * that are expired or expire within the warning window. Worked out when the
 * page opens, never stored. Lots are shown to Logs / Raw Materials holders
 * (who can also Mark used up / Mark discarded, with a note); batches to
 * Finished Products holders.
 */
export function ExpirySection() {
  const { supabase } = useSupabase();
  const { has, hasAny, loading } = useAccess();
  const parts = { lots: !loading && hasAny(LOT_FEATURES), batches: !loading && has("inventory.finished_products") };
  const allowed = parts.lots || parts.batches;
  const [items, setItems] = useState<ExpiryItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [acting, setActing] = useState<{ item: Extract<ExpiryItem, { kind: "lot" }>; kind: LotEventKind } | null>(null);

  const load = useCallback(async () => {
    const today = nyToday();
    try {
      const input = await loadExpiryInputs(supabase, today, { lots: parts.lots, batches: parts.batches });
      setItems(expiryItems(input.lots, input.batches, today));
      setError(null);
      requestNavBadgesRefresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't load expiry alerts.");
      setItems([]);
    }
  }, [supabase, parts.lots, parts.batches]);

  useEffect(() => {
    if (!allowed) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- loads from the database
    void load();
  }, [allowed, load]);

  if (!allowed) return null;
  const bands = [
    { key: "expired" as const, title: "Expired" },
    { key: "expiring" as const, title: `Expiring within ${EXPIRY_WARNING_DAYS} days` },
  ];

  return (
    <section className="rounded-md border border-line bg-surface p-4" aria-labelledby="expiry-heading" data-testid="expiry-section">
      <h2 id="expiry-heading" className="text-sm font-semibold text-fg-1">
        Expiry
        {items && items.length > 0 ? <span className="ml-2 rounded-full bg-pill-neutral px-2 py-0.5 text-[11px] font-bold text-pill-neutral-fg">{items.length}</span> : null}
      </h2>
      <p className="mt-0.5 text-xs text-fg-muted">
        {parts.lots && parts.batches ? "Ingredient lots in use and finished batches with stock left." : parts.lots ? "Ingredient lots in use." : "Finished batches with stock left."} Worked out when this page opens.
      </p>
      {items === null ? (
        <Skeleton variant="table" rows={4} columns={4} label="Loading expiry alerts" className="mt-2" />
      ) : error ? (
        <p className="mt-2 text-xs text-danger-700" role="alert">
          {error}
        </p>
      ) : items.length === 0 ? (
        <EmptyState message="Nothing is expired or expiring soon." />
      ) : (
        bands.map((band) => {
          const rows = items.filter((i) => i.band === band.key);
          if (!rows.length) return null;
          return (
            <div key={band.key} className="mt-3" data-testid={`expiry-band-${band.key}`}>
              <h3 className="text-xs font-semibold text-fg-1">
                <span className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold leading-4 ${EXPIRY_BAND_CHIP[band.key]}`}>{band.title}</span> <span className="text-fg-muted">({rows.length})</span>
              </h3>
              <div className="mt-1 overflow-x-auto">
                <table className="min-w-full border-collapse text-left text-xs">
                  <thead className="bg-surface-muted text-[11px] text-fg">
                    <tr>
                      {["Item", "Lot or batch", "Expires", "Days left", "Remaining", "Actions"].map((h) => (
                        <th key={h} className="px-2 py-1.5 font-semibold">
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((it) => (
                      <tr key={it.kind === "lot" ? it.lot.lot_id : it.batch.id} className="border-b border-line-soft text-fg" data-testid="expiry-row">
                        <td className="px-2 py-1.5 font-medium">{it.kind === "lot" ? it.lot.material_name ?? "Ingredient" : it.batch.product_name ?? "Product"}</td>
                        <td className="px-2 py-1.5">
                          {it.kind === "lot" ? (
                            <>
                              Lot {it.lot.internal_lot_id}
                              <span className="text-fg-muted"> · {it.lot.supplier_lot_number ? `supplier lot ${it.lot.supplier_lot_number}` : "No lot number"}</span>
                            </>
                          ) : (
                            `Batch ${it.batch.batch_code}`
                          )}
                        </td>
                        <td className="px-2 py-1.5">{formatDate(it.date)}</td>
                        <td className="px-2 py-1.5">{daysLeftLabel(it.daysLeft)}</td>
                        <td className="px-2 py-1.5 tabular-nums">{it.kind === "batch" ? it.batch.remaining_qty : "—"}</td>
                        <td className="px-2 py-1.5">
                          {it.kind === "lot" ? (
                            <span className="flex flex-wrap gap-2">
                              <button type="button" className="text-[11px] font-medium text-success-700 underline" onClick={() => setActing({ item: it, kind: "used_up" })}>
                                Mark used up
                              </button>
                              <button type="button" className="text-[11px] font-medium text-success-700 underline" onClick={() => setActing({ item: it, kind: "discarded" })}>
                                Mark discarded
                              </button>
                            </span>
                          ) : (
                            <Link href="/finished-products-inventory?view=batches" className="text-[11px] font-medium text-success-700 underline">
                              Open batches
                            </Link>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          );
        })
      )}
      {acting ? (
        <LotEventDialog
          supabase={supabase}
          lotId={acting.item.lot.lot_id}
          lotLabel={acting.item.lot.internal_lot_id}
          kind={acting.kind}
          onClose={() => setActing(null)}
          onSaved={async () => {
            setActing(null);
            await load();
          }}
        />
      ) : null}
    </section>
  );
}
