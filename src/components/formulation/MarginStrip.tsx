"use client";

import { useState } from "react";
import {
  formatMargin,
  formatMoney,
  marginRow,
  type FormulaCostDetail,
  type PriceSource,
} from "@/lib/formulaMargin";

/** Sell price, total cost to produce and margin for the open formula. Read-only. */
export function MarginStrip({ cost, prices }: { cost: FormulaCostDetail; prices: PriceSource[] }) {
  const [open, setOpen] = useState(false);
  const rows = prices.length ? prices.map((p) => marginRow(p.label, p.price, cost)) : [marginRow(null, null, cost)];

  return (
    <div className="mb-3 rounded-md border border-line bg-surface-muted p-3 text-[11px] text-fg" data-testid="margin-strip">
      <table className="w-full border-collapse text-left">
        <thead>
          <tr className="text-[11px] text-fg">
            {rows.some((r) => r.label) && <th className="pb-1 pr-3 font-medium">Size</th>}
            <th className="pb-1 pr-3 font-medium">Sell price</th>
            <th className="pb-1 pr-3 font-medium">Total cost to produce</th>
            <th className="pb-1 font-medium">Margin</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => {
            const marginText = formatMargin(r);
            return (
              <tr key={`${r.label ?? "product"}-${i}`} data-testid="margin-row" className="align-top">
                {rows.some((x) => x.label) && <td className="py-0.5 pr-3 font-medium">{r.label ?? "—"}</td>}
                <td className="py-0.5 pr-3" data-testid="sell-price">
                  {r.salePrice == null ? "No sell price set" : formatMoney(r.salePrice)}
                </td>
                <td className="py-0.5 pr-3" data-testid="total-cost">
                  {cost.complete ? formatMoney(cost.total) : "Incomplete"}
                </td>
                <td
                  className={`py-0.5 ${r.margin != null && r.margin < 0 ? "font-medium text-danger-700" : ""}`}
                  data-testid="margin"
                >
                  {marginText ?? "—"}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {!cost.complete && (
        <p className="mt-1 text-[11px] text-danger-700" data-testid="missing-costs">
          Missing a cost per unit: {cost.missing.join(", ")}. Add the cost on Raw Materials to see the margin.
        </p>
      )}
      <p className="mt-1 text-[11px] text-fg">Ingredients and packaging per unit, at current raw material costs. Excludes labor and shipping.</p>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="mt-1 text-[11px] font-medium text-success-700 underline"
      >
        {open ? "Hide cost breakdown" : "Cost breakdown"}
      </button>
      {open && (
        <table className="mt-2 w-full border-collapse text-left" data-testid="cost-breakdown">
          <thead className="text-[11px] text-fg">
            <tr>
              <th className="pr-3 font-medium">Material</th>
              <th className="pr-3 font-medium">Type</th>
              <th className="pr-3 font-medium">Qty / unit</th>
              <th className="pr-3 font-medium">Cost per unit</th>
              <th className="pr-3 font-medium">Cost</th>
              <th className="font-medium">Share</th>
            </tr>
          </thead>
          <tbody>
            {cost.lines.map((l, i) => (
              <tr key={`${l.name}-${i}`} className="border-t border-line">
                <td className="py-0.5 pr-3">{l.name}</td>
                <td className="py-0.5 pr-3">{l.lineType}</td>
                <td className="py-0.5 pr-3">
                  {l.qty} {l.unit}
                </td>
                <td className="py-0.5 pr-3">{l.unitCost == null ? "Missing" : `$${l.unitCost} / ${l.unit}`}</td>
                <td className="py-0.5 pr-3">{l.cost == null ? "—" : formatMoney(l.cost)}</td>
                <td className="py-0.5">{l.share == null ? "—" : `${(l.share * 100).toFixed(1)}%`}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
