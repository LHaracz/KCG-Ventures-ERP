"use client";

import { useState } from "react";
import { PoStatusChip } from "@/components/purchaseOrders/PoStatusChip";
import { formatNyDate, nyNoonIso, nyToday } from "@/lib/nyTime";
import { canClose, formatPoQty, isReceivable, poStatusOf, receivedLabel, receivedPercent } from "@/lib/poTracking";
import type { PoLine } from "@/lib/purchaseOrders";

const inputClassName =
  "w-full rounded-md border border-line-strong bg-surface px-2 py-1.5 text-xs text-fg placeholder:text-placeholder shadow-sm focus:border-emerald-600 focus:outline-none focus:ring-1 focus:ring-emerald-600";
const buttonClassName =
  "rounded-md border border-line-strong bg-surface px-2.5 py-1 text-[11px] font-medium text-fg-2 shadow-sm hover:bg-surface-muted disabled:cursor-not-allowed disabled:opacity-70";

export type ReceivingActions = {
  recordReceipt: (args: { lineId: string; quantity: number; note: string; receivedAt: string | null }) => Promise<void>;
  setStatus: (status: "received" | "cancelled", note: string) => Promise<void>;
};

/**
 * Receiving on the PO detail page: each line's "40 of 100 g received" with a
 * progress bar, Record receipt per line, and Mark as received / Cancel PO.
 * Legacy POs ("Before tracking") show no receiving actions.
 */
export function PoReceivingSection({
  status,
  statusNote,
  statusChangedAt,
  lines,
  received,
  deleted,
  actions,
}: {
  status: string | null | undefined;
  statusNote?: string | null;
  statusChangedAt?: string | null;
  lines: PoLine[];
  received: Map<string, number>;
  deleted: boolean;
  actions: ReceivingActions;
}) {
  const s = poStatusOf(status);
  const open = isReceivable(s) && !deleted;
  const [receiptFor, setReceiptFor] = useState<PoLine | null>(null);
  const [closing, setClosing] = useState<"received" | "cancelled" | null>(null);

  return (
    <section className="rounded-md border border-line bg-surface p-4" aria-labelledby="po-receiving-heading">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 id="po-receiving-heading" className="text-xs font-semibold uppercase tracking-wide text-fg-subtle">
            Receiving
          </h2>
          <PoStatusChip status={s} />
        </div>
        {open && canClose(s) ? (
          <div className="flex gap-2">
            <button type="button" className={buttonClassName} onClick={() => setClosing("received")}>
              Mark as received
            </button>
            <button type="button" className={buttonClassName} onClick={() => setClosing("cancelled")}>
              Cancel PO
            </button>
          </div>
        ) : null}
      </div>
      {s === "legacy" ? (
        <p className="mt-2 text-xs text-fg-muted">This purchase order was created before receiving was tracked, so it has no receipts and isn&apos;t counted as on order.</p>
      ) : (
        <>
          {statusNote && (s === "received" || s === "cancelled") ? (
            <p className="mt-2 text-xs text-fg-muted">
              {s === "cancelled" ? "Cancelled" : "Marked as received"}
              {statusChangedAt ? ` ${formatNyDate(statusChangedAt)}` : ""}: {statusNote}
            </p>
          ) : null}
          <ul className="mt-3 space-y-3">
            {lines.map((line) => {
              const got = received.get(line.id) ?? 0;
              const pct = receivedPercent(line.quantity, got);
              const label = receivedLabel(line.quantity, got, line.unit);
              return (
                <li key={line.id} className="flex flex-wrap items-center gap-3">
                  <div className="min-w-[200px] flex-1">
                    <p className="text-xs font-medium text-fg-1">
                      {line.line_number}. {line.description}
                    </p>
                    <div className="mt-1 flex items-center gap-2">
                      <div
                        role="progressbar"
                        aria-label={`${line.description}: ${label}`}
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={Math.round(pct)}
                        className="h-2 w-40 overflow-hidden rounded-full bg-surface-strong"
                      >
                        <div className="h-full rounded-full bg-emerald-600" style={{ width: `${pct}%` }} />
                      </div>
                      <span className="text-[11px] text-fg-3">{label}</span>
                    </div>
                  </div>
                  {open ? (
                    <button type="button" className={buttonClassName} onClick={() => setReceiptFor(line)} aria-label={`Record receipt for line ${line.line_number}`}>
                      Record receipt
                    </button>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </>
      )}
      {receiptFor ? (
        <RecordReceiptDialog
          line={receiptFor}
          receivedSoFar={received.get(receiptFor.id) ?? 0}
          onClose={() => setReceiptFor(null)}
          onSave={async (quantity, date, note) => {
            await actions.recordReceipt({ lineId: receiptFor.id, quantity, note, receivedAt: date ? nyNoonIso(date) : null });
            setReceiptFor(null);
          }}
        />
      ) : null}
      {closing ? (
        <CloseDialog
          kind={closing}
          onClose={() => setClosing(null)}
          onSave={async (note) => {
            await actions.setStatus(closing, note);
            setClosing(null);
          }}
        />
      ) : null}
    </section>
  );
}

function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label={title} className="w-full max-w-md rounded-md border border-line bg-surface p-4" onClick={(e) => e.stopPropagation()}>
        <h2 className="text-sm font-semibold text-fg-1">{title}</h2>
        {children}
      </div>
    </div>
  );
}

export function RecordReceiptDialog({
  line,
  receivedSoFar,
  onClose,
  onSave,
}: {
  line: PoLine;
  receivedSoFar: number;
  onClose: () => void;
  onSave: (quantity: number, date: string, note: string) => Promise<void>;
}) {
  const [qty, setQty] = useState("");
  const [date, setDate] = useState(nyToday());
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const n = Number(qty);
  const over = Number.isFinite(n) && n > 0 ? receivedSoFar + n - Number(line.quantity) : 0;

  const submit = async () => {
    setError(null);
    if (!Number.isFinite(n) || n === 0 || qty.trim() === "") return setError("Enter a quantity other than 0.");
    if (n < 0 && !note.trim()) return setError("A correction (negative quantity) needs a note.");
    setBusy(true);
    try {
      await onSave(n, date, note);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't record the receipt.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog title={`Record receipt: ${line.description}`} onClose={onClose}>
      <p className="mt-1 text-xs text-fg-muted">{receivedLabel(line.quantity, receivedSoFar, line.unit)}. Use a negative quantity, with a note, to correct a mistake.</p>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <label className="text-xs font-medium text-fg-2">
          Quantity ({line.unit})
          <input type="number" value={qty} onChange={(e) => setQty(e.target.value)} className={`${inputClassName} mt-1`} />
        </label>
        <label className="text-xs font-medium text-fg-2">
          Date received
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className={`${inputClassName} mt-1`} />
        </label>
      </div>
      <label className="mt-3 block text-xs font-medium text-fg-2">
        Note{n < 0 ? " (required)" : " (optional)"}
        <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} className={`${inputClassName} mt-1`} />
      </label>
      {over > 1e-9 ? (
        <p className="mt-2 text-xs text-warning-800" role="status">
          This is {formatPoQty(over)} {line.unit} more than ordered. You can still save it.
        </p>
      ) : null}
      {error ? (
        <p className="mt-2 text-xs text-danger-700" role="alert">
          {error}
        </p>
      ) : null}
      <div className="mt-4 flex justify-end gap-2">
        <button type="button" className={buttonClassName} onClick={onClose}>
          Close
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={submit}
          className="rounded-md bg-emerald-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-70"
        >
          {busy ? "Saving…" : "Record receipt"}
        </button>
      </div>
    </Dialog>
  );
}

export function CloseDialog({ kind, onClose, onSave }: { kind: "received" | "cancelled"; onClose: () => void; onSave: (note: string) => Promise<void> }) {
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const title = kind === "received" ? "Mark as received" : "Cancel purchase order";
  const submit = async () => {
    setError(null);
    if (!note.trim()) return setError("Add a note explaining why.");
    setBusy(true);
    try {
      await onSave(note);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't save.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog title={title} onClose={onClose}>
      <p className="mt-1 text-xs text-fg-muted">
        {kind === "received"
          ? "Closes this purchase order even though not everything arrived. What's left stops counting as on order."
          : "Nothing more is expected from this purchase order. It stops counting as on order."}
      </p>
      <label className="mt-3 block text-xs font-medium text-fg-2">
        Note (required)
        <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} className={`${inputClassName} mt-1`} />
      </label>
      {error ? (
        <p className="mt-2 text-xs text-danger-700" role="alert">
          {error}
        </p>
      ) : null}
      <div className="mt-4 flex justify-end gap-2">
        <button type="button" className={buttonClassName} onClick={onClose}>
          Close
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={submit}
          className="rounded-md bg-inverse px-3 py-1.5 text-xs font-medium text-white hover:bg-inverse-hover disabled:cursor-not-allowed disabled:opacity-70"
        >
          {busy ? "Saving…" : title}
        </button>
      </div>
    </Dialog>
  );
}
