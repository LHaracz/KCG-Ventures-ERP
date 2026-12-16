"use client";

import { useId, useState, type ReactNode } from "react";
import { AlertTriangle, ArrowDownRight, ArrowUpRight, Info, Minus, TriangleAlert } from "lucide-react";
import { Modal } from "@/components/fulfillment/WarehouseUi";
import { CopyButton } from "@/components/ui/CopyButton";
import { StatusChip } from "@/components/ui/StatusChip";
import { formatSeconds, money, pct, type Comparison } from "@/lib/opsMetrics";
import { OPS_CONFIG } from "@/lib/opsMetricsConfig";

export const NO_DATA = "No data yet";

export function Section({ title, children, note, id }: { title: string; children: ReactNode; note?: ReactNode; id?: string }) {
  return (
    <section className="rounded-lg border border-line bg-surface p-4 shadow-sm" aria-labelledby={id}>
      <h2 id={id} className="text-sm font-semibold text-fg-1">
        {title}
      </h2>
      {note ? <div className="mt-0.5 text-xs text-fg-muted">{note}</div> : null}
      <div className="mt-3">{children}</div>
    </section>
  );
}

export const COMPANY_WIDE = "Company-wide, not filtered by employee";
export function CompanyWideNote() {
  return <span data-testid="company-wide">{COMPANY_WIDE}</span>;
}

/** Amber chip, text always present (never color alone). */
export function LowSampleBadge({ n }: { n: number }) {
  return (
    <StatusChip
      data-testid="low-sample"
      colorClass="bg-amber-100 text-amber-900"
      icon={<TriangleAlert />}
      label="Low sample"
      title={`Only ${n} ${n === 1 ? "sample" : "samples"} (under ${OPS_CONFIG.lowSample})`}
    />
  );
}

/** A definition shown on hover and keyboard focus. */
export function InfoTip({ label, text }: { label: string; text: string }) {
  const id = useId();
  return (
    <span className="group relative inline-flex align-middle">
      <button type="button" aria-label={`What is ${label}?`} aria-describedby={id} className="ml-1 rounded text-fg-muted focus-visible:outline-2 focus-visible:outline-focus-ring">
        <Info aria-hidden="true" className="h-3.5 w-3.5" />
      </button>
      <span
        id={id}
        role="tooltip"
        className="invisible absolute left-0 top-5 z-30 w-60 rounded-md bg-inverse px-2 py-1 text-xs font-normal text-white shadow-lg group-focus-within:visible group-hover:visible"
      >
        {text}
      </span>
    </span>
  );
}

export function formatValue(v: number | null, format: "count" | "seconds" | "percent" | "money" | "hours"): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return NO_DATA;
  switch (format) {
    case "seconds":
      return formatSeconds(v);
    case "percent":
      return pct(v);
    case "money":
      return money(v);
    case "hours":
      return `${v.toFixed(1)} h`;
    default:
      return Number.isInteger(v) ? v.toLocaleString("en-US") : v.toFixed(1);
  }
}

/** "12% better vs previous period" with an arrow and the word (never color alone). */
export function ChangeNote({ comparison, higherIsBetter }: { comparison: Comparison; higherIsBetter: boolean }) {
  const p = comparison.pctChange;
  if (p === null) return <span className="text-xs text-fg-muted" data-testid="change">{comparison.previous === null ? "No data for the previous period" : "No change to compare"}</span>;
  if (Math.abs(p) < 0.005)
    return (
      <span className="inline-flex items-center gap-1 text-xs text-fg-muted" data-testid="change">
        <Minus aria-hidden="true" className="h-3 w-3" /> Same as previous period
      </span>
    );
  const better = higherIsBetter ? p > 0 : p < 0;
  const Arrow = p > 0 ? ArrowUpRight : ArrowDownRight;
  return (
    <span className={`inline-flex items-center gap-1 text-xs ${better ? "text-success-700" : "text-danger-700"}`} data-testid="change">
      <Arrow aria-hidden="true" className="h-3 w-3" />
      {Math.round(Math.abs(p) * 100)}% {p > 0 ? "higher" : "lower"} ({better ? "better" : "worse"}) vs previous period
    </span>
  );
}

export function KpiCard({
  label,
  value,
  format,
  n,
  comparison,
  higherIsBetter,
  lowSample,
  companyWide,
  onViewOrders,
}: {
  label: string;
  value: number | null;
  format: "count" | "seconds" | "percent" | "money";
  n: number;
  comparison: Comparison;
  higherIsBetter: boolean;
  lowSample: boolean;
  companyWide?: boolean;
  onViewOrders?: () => void;
}) {
  const hasData = n > 0 && value !== null;
  return (
    <div className="flex flex-col gap-1 rounded-lg border border-line bg-surface p-3 shadow-sm" data-testid="kpi-card">
      <div className="text-xs font-medium text-fg-muted">{label}</div>
      <div className="text-xl font-semibold text-fg-1" data-testid="kpi-value">
        {hasData ? formatValue(value, format) : NO_DATA}
      </div>
      <div className="flex flex-wrap items-center gap-2 text-xs text-fg-muted">
        <span data-testid="kpi-n">n = {n}</span>
        {lowSample ? <LowSampleBadge n={n} /> : null}
      </div>
      <ChangeNote comparison={comparison} higherIsBetter={higherIsBetter} />
      {companyWide ? <div className="text-[11px] text-fg-muted">{COMPANY_WIDE}</div> : null}
      {onViewOrders && hasData ? (
        <button type="button" onClick={onViewOrders} className="self-start text-xs font-medium text-success-700 underline">
          View orders
        </button>
      ) : null}
    </div>
  );
}

export type DrillRow = { orderId: string; orderName: string | null; seconds?: number | null; actor: string | null; at: number | null; note?: string };

/** The orders behind a number (admin page only; order numbers, never customer data). */
export function ViewOrdersPanel({ title, rows, onClose }: { title: string; rows: DrillRow[]; onClose: () => void }) {
  const shown = rows.slice(0, OPS_CONFIG.drillDownRows);
  const date = (ms: number | null) =>
    ms === null ? "" : new Intl.DateTimeFormat("en-US", { timeZone: OPS_CONFIG.timeZone, month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(ms));
  return (
    <Modal title={title} onClose={onClose}>
      <div data-testid="view-orders">
        {shown.length === 0 ? (
          <p className="text-sm text-fg">{NO_DATA}</p>
        ) : (
          <div className="max-h-[60vh] overflow-auto">
            <table className="w-full text-left text-xs">
              <thead className="text-fg-muted">
                <tr>
                  <th className="py-1 pr-3 font-medium">Order</th>
                  <th className="py-1 pr-3 font-medium">Time</th>
                  <th className="py-1 pr-3 font-medium">By</th>
                  <th className="py-1 font-medium">Date</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((r, i) => (
                  <tr key={`${r.orderId}-${i}`} className="group border-t border-line-soft">
                    <td className="whitespace-nowrap py-1 pr-3 font-medium text-fg-1">
                      {r.orderName ?? r.orderId}
                      <CopyButton text={r.orderName ?? r.orderId} what="order number" reveal="hover" />
                    </td>
                    <td className="py-1 pr-3">{r.seconds === undefined ? r.note ?? "" : formatSeconds(r.seconds)}</td>
                    <td className="py-1 pr-3">{r.actor ?? "System"}</td>
                    <td className="py-1">{date(r.at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {rows.length > shown.length ? <p className="mt-2 text-xs text-fg-muted">Showing the first {shown.length} of {rows.length}.</p> : null}
          </div>
        )}
      </div>
    </Modal>
  );
}

export function TrackingBeganNote({ text }: { text: string | null }) {
  return (
    <p className="flex items-center gap-1 text-xs text-fg-muted" data-testid="tracking-began">
      <AlertTriangle aria-hidden="true" className="h-3.5 w-3.5" />
      {text ?? "Tracking has not started yet: no live events recorded."}
    </p>
  );
}

/** A plain table: the text alternative for every chart. */
export function TextTable({ caption, columns, rows, testId }: { caption: string; columns: string[]; rows: Array<Array<ReactNode>>; testId?: string }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-xs" data-testid={testId}>
        <caption className="sr-only">{caption}</caption>
        <thead className="text-fg-muted">
          <tr>
            {columns.map((c) => (
              <th key={c} scope="col" className="py-1 pr-3 font-medium">
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-t border-line-soft">
              {r.map((c, j) => (
                <td key={j} className="py-1 pr-3 text-fg">
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** A chart with a "Show as table" disclosure. */
export function ChartWithTable({ title, chart, table }: { title: string; chart: ReactNode; table: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <div className="h-56" role="img" aria-label={`${title} chart. The same numbers are in the table.`}>
        {chart}
      </div>
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="mt-2 text-xs font-medium text-success-700 underline">
        {open ? "Hide table" : "Show as table"}
      </button>
      <div className={open ? "mt-2" : "sr-only"}>{table}</div>
    </div>
  );
}
