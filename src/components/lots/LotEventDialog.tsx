"use client";

import { useState } from "react";
import { nyToday } from "@/lib/nyTime";
import { isPastDate } from "@/lib/expiry";

/* eslint-disable @typescript-eslint/no-explicit-any -- Supabase client */
type Sb = any;

export type LotEventKind = "expiry_set" | "retest_set" | "used_up" | "discarded" | "active";

const TITLES: Record<LotEventKind, string> = {
  expiry_set: "Expiration date",
  retest_set: "Retest date",
  used_up: "Mark used up",
  discarded: "Mark discarded",
  active: "Mark active again",
};

const inputClassName =
  "w-full rounded-md border border-line-strong bg-surface px-2 py-1.5 text-xs text-fg placeholder:text-placeholder shadow-sm focus:border-emerald-600 focus:outline-none focus:ring-1 focus:ring-emerald-600";

/** Records one lot event through record_lot_event (never edits the receipt itself). */
export async function recordLotEvent(supabase: Sb, lotId: string, kind: LotEventKind, value: string, note: string) {
  const eventType = kind === "expiry_set" || kind === "retest_set" ? kind : "status_changed";
  const { error } = await supabase.rpc("record_lot_event", {
    p_lot_id: lotId,
    p_event_type: eventType,
    p_value: eventType === "status_changed" ? kind : value,
    p_note: note.trim() || null,
  });
  if (error) throw new Error(error.message);
}

/**
 * Add or change a lot's expiration or retest date, or change its status.
 * A note is required to replace a date and for every status change.
 */
export function LotEventDialog({
  supabase,
  lotId,
  lotLabel,
  kind,
  currentDate,
  onClose,
  onSaved,
}: {
  supabase: Sb;
  lotId: string;
  lotLabel: string;
  kind: LotEventKind;
  /** The lot's current date for expiry_set / retest_set (null when none yet). */
  currentDate?: string | null;
  onClose: () => void;
  onSaved: () => void | Promise<void>;
}) {
  const isDate = kind === "expiry_set" || kind === "retest_set";
  const [date, setDate] = useState(currentDate ?? "");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const noteRequired = !isDate || !!currentDate;
  const title = isDate ? `${currentDate ? "Change" : "Add"} ${TITLES[kind].toLowerCase()}` : TITLES[kind];

  const save = async () => {
    setError(null);
    if (isDate && !date) return setError("Enter a date.");
    if (noteRequired && !note.trim()) return setError(isDate ? "Add a note explaining why the date is changing." : "Add a note explaining the status change.");
    setBusy(true);
    try {
      await recordLotEvent(supabase, lotId, kind, date, note);
      await onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't save.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label={title} className="w-full max-w-md rounded-md border border-line bg-surface p-4" onClick={(e) => e.stopPropagation()}>
        <h2 className="text-sm font-semibold text-fg-1">{title}</h2>
        <p className="mt-1 text-xs text-fg-muted">
          Lot {lotLabel}. This is recorded with your name and the time; the original receipt is not changed.
        </p>
        {isDate ? (
          <label className="mt-3 block text-xs font-medium text-fg-2">
            {TITLES[kind]}
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className={`${inputClassName} mt-1`} />
          </label>
        ) : null}
        {isDate && isPastDate(date, nyToday()) ? (
          <p className="mt-1 text-[11px] text-warning-800" role="status">
            This date is in the past. You can still save it.
          </p>
        ) : null}
        <label className="mt-3 block text-xs font-medium text-fg-2">
          Note{noteRequired ? " (required)" : " (optional)"}
          <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} className={`${inputClassName} mt-1`} />
        </label>
        {error ? (
          <p className="mt-2 text-xs text-danger-700" role="alert">
            {error}
          </p>
        ) : null}
        <div className="mt-4 flex justify-end gap-2">
          <button type="button" onClick={onClose} className="rounded-md border border-line-strong bg-surface px-3 py-1.5 text-xs font-medium text-fg-2 shadow-sm hover:bg-surface-muted">
            Close
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={save}
            className="rounded-md bg-emerald-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-70"
          >
            {busy ? "Saving…" : "Save"}
          </button>
        </div>
      </div>
    </div>
  );
}
