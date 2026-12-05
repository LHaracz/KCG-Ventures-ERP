"use client";

import { convertQty } from "@/lib/ingredientCapacity";
import { formatPoQty, overReceipt } from "@/lib/poTracking";

/** One row of po_lines_for_receiving(). */
export type ReceivingPoLine = {
  line_id: string;
  po_number: string;
  supplier_name: string | null;
  quantity_ordered: number | string;
  quantity_received: number | string;
  unit: string;
  po_date: string | null;
};

export const receivingPoLineLabel = (l: ReceivingPoLine) =>
  `PO #${l.po_number}, ${formatPoQty(l.quantity_ordered)} ${l.unit} ordered, ${formatPoQty(l.quantity_received)} ${l.unit} received${l.supplier_name ? ` (${l.supplier_name})` : ""}`;

/** The quantity being received, in the PO line's unit; null when the units can't be converted. */
export const quantityInLineUnit = (qty: number, materialUnit: string, line: ReceivingPoLine) => convertQty(qty, materialUnit, line.unit);

/**
 * "Against purchase order" on the Receiving Log: optional, never chosen for
 * the user. Blank leaves receiving exactly as before. Over-receipt only warns;
 * a unit that can't be converted is an error (the form won't submit).
 */
export function AgainstPurchaseOrderField({
  lines,
  value,
  onChange,
  quantity,
  materialUnit,
}: {
  lines: ReceivingPoLine[] | null;
  value: string;
  onChange: (lineId: string) => void;
  /** Quantity to add, in the material's unit. */
  quantity: number;
  materialUnit: string;
}) {
  if (lines === null) return null;
  const chosen = lines.find((l) => l.line_id === value) ?? null;
  const inLine = chosen && quantity > 0 ? quantityInLineUnit(quantity, materialUnit, chosen) : null;
  const over = chosen && inLine != null ? overReceipt(chosen, inLine) : null;
  return (
    <div data-testid="against-po">
      <label className="mb-1 block text-xs font-medium text-fg-2" htmlFor="receiving-against-po">
        Against purchase order (optional)
      </label>
      {lines.length === 0 ? (
        <p className="text-[11px] text-fg-muted">No open purchase orders for this raw material.</p>
      ) : (
        <select
          id="receiving-against-po"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="w-full rounded-md border border-line-strong bg-surface px-3 py-2 text-sm text-fg shadow-sm focus:border-emerald-600 focus:outline-none focus:ring-1 focus:ring-emerald-600"
        >
          <option value="">None</option>
          {lines.map((l) => (
            <option key={l.line_id} value={l.line_id}>
              {receivingPoLineLabel(l)}
            </option>
          ))}
        </select>
      )}
      {chosen && quantity > 0 && inLine == null ? (
        <p className="mt-1 text-[11px] text-danger-700" role="alert">
          {materialUnit || "This unit"} can&apos;t be converted to the purchase order line&apos;s unit ({chosen.unit}). Choose None or another order.
        </p>
      ) : null}
      {over != null ? (
        <p className="mt-1 text-[11px] text-warning-800" role="status">
          This receives {formatPoQty(over)} {chosen!.unit} more than ordered on PO #{chosen!.po_number}. You can still save it.
        </p>
      ) : null}
    </div>
  );
}
