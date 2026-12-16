"use client";

import { OPS_CONFIG } from "@/lib/opsMetricsConfig";
import { RANGE_PRESETS, type RangePreset, type Range } from "@/lib/opsMetricsView";
import { EmployeeMultiSelect, type PersonOption } from "@/components/opsMetrics/EmployeeMultiSelect";

export type Business = "all" | "BotanIQals" | "MiniLeaf";
const BUSINESSES: Array<{ key: Business; label: string }> = [
  { key: "all", label: "All" },
  { key: "BotanIQals", label: "BotanIQals" },
  { key: "MiniLeaf", label: "MiniLeaf" },
];

const fmtDay = (day: string) =>
  new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" }).format(new Date(`${day}T12:00:00Z`));
export const rangeText = (r: Pick<Range, "fromDay" | "toDay">) => (r.fromDay === r.toDay ? fmtDay(r.fromDay) : `${fmtDay(r.fromDay)} – ${fmtDay(r.toDay)}`);

const pill = (on: boolean) =>
  `rounded-md border px-2.5 py-1 text-xs font-medium ${on ? "border-emerald-700 bg-emerald-700 text-white" : "border-line-strong bg-surface text-fg-2 hover:bg-surface-muted"}`;

export function OpsFilterBar(props: {
  preset: RangePreset;
  customFrom: string;
  customTo: string;
  today: string;
  range: Range | null;
  rangeError: string | null;
  business: Business;
  people: PersonOption[];
  selected: string[];
  onPreset: (p: RangePreset) => void;
  onCustom: (from: string, to: string) => void;
  onBusiness: (b: Business) => void;
  onPeople: (ids: string[]) => void;
}) {
  return (
    <div className="sticky top-0 z-20 -mx-4 border-b border-line bg-page/95 px-4 py-3 backdrop-blur" data-testid="ops-filter-bar">
      <div className="flex flex-wrap items-end gap-4">
        <div>
          <div className="text-xs font-medium text-fg-muted" id="ops-range-label">
            Date range
          </div>
          <div className="mt-1 flex flex-wrap gap-1" role="group" aria-labelledby="ops-range-label">
            {RANGE_PRESETS.map((p) => (
              <button key={p.key} type="button" aria-pressed={props.preset === p.key} onClick={() => props.onPreset(p.key)} className={pill(props.preset === p.key)}>
                {p.label}
              </button>
            ))}
          </div>
        </div>
        {props.preset === "custom" ? (
          <div className="flex items-end gap-2">
            <label className="text-xs font-medium text-fg-muted">
              From
              <input
                type="date"
                value={props.customFrom}
                max={props.today}
                onChange={(e) => props.onCustom(e.target.value, props.customTo)}
                aria-describedby={props.rangeError ? "ops-range-error" : undefined}
                aria-invalid={props.rangeError ? true : undefined}
                className="mt-1 block rounded-md border border-line-strong bg-surface px-2 py-1 text-sm text-fg"
              />
            </label>
            <label className="text-xs font-medium text-fg-muted">
              To
              <input
                type="date"
                value={props.customTo}
                max={props.today}
                onChange={(e) => props.onCustom(props.customFrom, e.target.value)}
                aria-describedby={props.rangeError ? "ops-range-error" : undefined}
                aria-invalid={props.rangeError ? true : undefined}
                className="mt-1 block rounded-md border border-line-strong bg-surface px-2 py-1 text-sm text-fg"
              />
            </label>
          </div>
        ) : null}
        <EmployeeMultiSelect options={props.people} selected={props.selected} onChange={props.onPeople} />
        <div>
          <div className="text-xs font-medium text-fg-muted" id="ops-business-label">
            Business (production)
          </div>
          <div className="mt-1 flex gap-1" role="group" aria-labelledby="ops-business-label">
            {BUSINESSES.map((b) => (
              <button key={b.key} type="button" aria-pressed={props.business === b.key} onClick={() => props.onBusiness(b.key)} className={pill(props.business === b.key)}>
                {b.label}
              </button>
            ))}
          </div>
        </div>
      </div>
      <p className="mt-2 text-xs text-fg-muted" data-testid="range-text">
        {props.rangeError ? (
          <span id="ops-range-error" className="text-danger-700">
            {props.rangeError} (Custom ranges are limited to {OPS_CONFIG.maxRangeDays} days.)
          </span>
        ) : props.range ? (
          <>
            {rangeText(props.range)} · vs previous period {rangeText({ fromDay: props.range.prevFromDay, toDay: props.range.prevToDay })} · Fulfillment shows BotanIQals orders.
          </>
        ) : null}
      </p>
    </div>
  );
}
