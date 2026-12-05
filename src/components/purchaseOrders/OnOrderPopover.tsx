"use client";

import { useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { formatDate } from "@/lib/date";
import { formatPoQty, type OnOrder } from "@/lib/poTracking";

export const lastOrderedText = (o: OnOrder) =>
  o.lastOrdered ? `Last ordered ${o.lastOrdered.date ? formatDate(o.lastOrdered.date) : "(no date)"}${o.lastOrdered.supplier ? ` from ${o.lastOrdered.supplier}` : ""}` : "No tracked orders yet";

/**
 * The Raw Materials "On order" cell: the remaining quantity on open PO lines
 * (in the material's unit). The button opens a popover with each open line
 * (PO link, supplier, remaining, date) and "Last ordered …".
 */
export function OnOrderPopover({ name, unit, onOrder }: { name: string; unit: string | null; onOrder: OnOrder }) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const wrap = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        button.current?.focus();
      }
    };
    const onDown = (e: MouseEvent) => {
      if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onDown);
    };
  }, [open]);

  const q = onOrder.quantity;
  const label = q == null ? "Unknown" : q > 0 ? `${formatPoQty(q)} ${unit ?? ""}`.trim() : "—";
  return (
    <div ref={wrap} className="relative inline-block">
      <button
        ref={button}
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        aria-label={`On order for ${name}: ${q == null ? "unknown" : q > 0 ? label : "none"}`}
        className="rounded px-1 text-left text-fg underline decoration-dotted underline-offset-2 hover:bg-surface-muted"
        data-testid="on-order-button"
      >
        {label}
      </button>
      {open ? (
        <div id={panelId} role="dialog" aria-label={`On order: ${name}`} className="absolute left-0 top-full z-30 mt-1 w-80 rounded-md border border-line bg-surface p-3 text-xs text-fg shadow-lg" data-testid="on-order-panel">
          {onOrder.openLines.length === 0 ? (
            <p className="text-fg-muted">Nothing on order.</p>
          ) : (
            <ul className="space-y-2">
              {onOrder.openLines.map((l) => (
                <li key={l.line_id}>
                  <Link href={`/inventory/purchase-orders/${l.po_id}`} className="font-medium text-success-700 underline">
                    PO #{l.po_number}
                  </Link>
                  {l.supplier_name ? <span className="text-fg-3"> · {l.supplier_name}</span> : null}
                  <div className="text-fg-3">
                    {formatPoQty(l.remaining)} {l.unit} remaining{l.po_date ? ` · ordered ${formatDate(l.po_date)}` : ""}
                  </div>
                </li>
              ))}
            </ul>
          )}
          {q == null ? <p className="mt-2 text-warning-800">A line&apos;s unit can&apos;t be converted to {unit}, so the total isn&apos;t shown.</p> : null}
          <p className="mt-2 border-t border-line pt-2 text-fg-muted">{lastOrderedText(onOrder)}</p>
        </div>
      ) : null}
    </div>
  );
}
