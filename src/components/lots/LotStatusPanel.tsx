"use client";

import { CopyButton } from "@/components/ui/CopyButton";
import { useCallback, useEffect, useState } from "react";
import { formatDate } from "@/lib/date";
import { LotEventDialog, type LotEventKind } from "@/components/lots/LotEventDialog";

/* eslint-disable @typescript-eslint/no-explicit-any -- Supabase client */
type Sb = any;

export type LotCurrent = {
  lot_id: string;
  internal_lot_id: string;
  supplier_lot_number: string | null;
  expiration_date: string | null;
  retest_date: string | null;
  status: "active" | "used_up" | "discarded" | string;
  status_note: string | null;
  event_count: number;
};
type LotEvent = {
  id: string;
  event_type: "expiry_set" | "retest_set" | "status_changed";
  expiration_date: string | null;
  retest_date: string | null;
  status: string | null;
  note: string | null;
  created_by_name: string | null;
  created_at: string;
};

export const LOT_STATUS_LABEL: Record<string, string> = { active: "Active", used_up: "Used up", discarded: "Discarded" };
/** Same colors in both themes. */
export const LOT_STATUS_CHIP: Record<string, string> = {
  active: "bg-green-100 text-green-800",
  used_up: "bg-gray-200 text-gray-800",
  discarded: "bg-red-100 text-red-800",
};

const eventText = (e: LotEvent) =>
  e.event_type === "expiry_set"
    ? `Expiration date set to ${formatDate(e.expiration_date!)}`
    : e.event_type === "retest_set"
      ? `Retest date set to ${formatDate(e.retest_date!)}`
      : `Status changed to ${LOT_STATUS_LABEL[e.status ?? ""] ?? e.status}`;

const btn = "rounded-md border border-line-strong bg-surface px-2.5 py-1 text-[11px] font-medium text-fg-2 shadow-sm hover:bg-surface-muted";

/**
 * A receiving entry's lot, as it stands now (ingredient_lot_current): expiry,
 * retest, status, the actions to add or change them (Logs or Raw Materials
 * holders), and a read-only History of the changes. The receipt is never
 * edited; every change is a lot event.
 */
export function LotStatusPanel({ supabase, internalLotId, canEdit }: { supabase: Sb; internalLotId: string; canEdit: boolean }) {
  const [lot, setLot] = useState<LotCurrent | null>(null);
  const [events, setEvents] = useState<LotEvent[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<LotEventKind | null>(null);
  const [showHistory, setShowHistory] = useState(false);

  const load = useCallback(async () => {
    const { data, error: e } = await supabase.from("ingredient_lot_current").select("*").eq("internal_lot_id", internalLotId).limit(1);
    if (e) {
      setError(e.message);
      return;
    }
    const row = ((data ?? [])[0] ?? null) as LotCurrent | null;
    setLot(row);
    if (row && row.event_count > 0) {
      const ev = await supabase.from("ingredient_lot_events").select("*").eq("receiving_log_id", row.lot_id).order("created_at", { ascending: false });
      setEvents((ev.data ?? []) as LotEvent[]);
    } else {
      setEvents([]);
    }
  }, [supabase, internalLotId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- loads from the database
    void load();
  }, [load]);

  if (error) {
    return (
      <p className="text-xs text-danger-700" role="alert">
        {error}
      </p>
    );
  }
  if (!lot) return null;
  const label = lot.supplier_lot_number ? `${lot.internal_lot_id} (supplier lot ${lot.supplier_lot_number})` : lot.internal_lot_id;

  return (
    <section className="rounded-md border border-line bg-surface p-4" aria-labelledby="lot-status-heading" data-testid="lot-status">
      <div className="flex flex-wrap items-center gap-2">
        <h2 id="lot-status-heading" className="text-sm font-semibold text-fg-1">
          Lot {lot.internal_lot_id}
        </h2>
        <CopyButton text={lot.internal_lot_id} what="lot number" />
        <span className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold leading-4 ${LOT_STATUS_CHIP[lot.status] ?? LOT_STATUS_CHIP.active}`} data-lot-status={lot.status}>
          {LOT_STATUS_LABEL[lot.status] ?? lot.status}
        </span>
      </div>
      <dl className="mt-2 grid gap-1 text-xs sm:grid-cols-3">
        <div>
          <dt className="text-fg-subtle">Supplier lot number</dt>
          <dd className="text-fg-1">
            {lot.supplier_lot_number ?? "No lot number"}
            {lot.supplier_lot_number ? <CopyButton text={lot.supplier_lot_number} what="supplier lot number" className="ml-1" /> : null}
          </dd>
        </div>
        <div>
          <dt className="text-fg-subtle">Expiration date</dt>
          <dd className="text-fg-1" data-testid="lot-expiry">
            {lot.expiration_date ? formatDate(lot.expiration_date) : "None"}
          </dd>
        </div>
        <div>
          <dt className="text-fg-subtle">Retest date</dt>
          <dd className="text-fg-1">{lot.retest_date ? formatDate(lot.retest_date) : "None"}</dd>
        </div>
      </dl>
      {lot.status !== "active" && lot.status_note ? <p className="mt-1 text-xs text-fg-muted">Note: {lot.status_note}</p> : null}
      {canEdit ? (
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" className={btn} onClick={() => setDialog("expiry_set")}>
            {lot.expiration_date ? "Change expiry" : "Add expiry"}
          </button>
          <button type="button" className={btn} onClick={() => setDialog("retest_set")}>
            {lot.retest_date ? "Change retest date" : "Add retest date"}
          </button>
          {lot.status === "active" ? (
            <>
              <button type="button" className={btn} onClick={() => setDialog("used_up")}>
                Mark used up
              </button>
              <button type="button" className={btn} onClick={() => setDialog("discarded")}>
                Mark discarded
              </button>
            </>
          ) : (
            <button type="button" className={btn} onClick={() => setDialog("active")}>
              Mark active again
            </button>
          )}
        </div>
      ) : null}
      {events.length > 0 ? (
        <div className="mt-3">
          <button type="button" aria-expanded={showHistory} onClick={() => setShowHistory((v) => !v)} className="text-[11px] font-medium text-success-700 underline">
            History ({events.length})
          </button>
          {showHistory ? (
            <ol className="mt-2 space-y-1 text-xs text-fg" data-testid="lot-history">
              {events.map((e) => (
                <li key={e.id}>
                  {eventText(e)} · {e.created_by_name ?? "Employee"} · {formatDate(e.created_at)}
                  {e.note ? <span className="text-fg-muted"> · {e.note}</span> : null}
                </li>
              ))}
            </ol>
          ) : null}
        </div>
      ) : null}
      {dialog ? (
        <LotEventDialog
          supabase={supabase}
          lotId={lot.lot_id}
          lotLabel={label}
          kind={dialog}
          currentDate={dialog === "expiry_set" ? lot.expiration_date : dialog === "retest_set" ? lot.retest_date : null}
          onClose={() => setDialog(null)}
          onSaved={async () => {
            setDialog(null);
            await load();
          }}
        />
      ) : null}
    </section>
  );
}
