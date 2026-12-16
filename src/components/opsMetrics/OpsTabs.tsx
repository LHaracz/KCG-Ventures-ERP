"use client";

import { useMemo, useState } from "react";
import { ArrowDown, ArrowUp, Flag, Trash2 } from "lucide-react";
import { Modal } from "@/components/fulfillment/WarehouseUi";
import { EmptyState } from "@/components/ui/EmptyState";
import { StatusChip } from "@/components/ui/StatusChip";
import { AGE_BUCKETS, BACKLOG_STAGES, formatSeconds, money, pct, STEPS, type StepKey } from "@/lib/opsMetrics";
import { OPS_CONFIG } from "@/lib/opsMetricsConfig";
import { teamMedian, trackingBeganText, type EmployeeRow, type OpsModel } from "@/lib/opsMetricsView";
import type { OrderFacts } from "@/lib/opsMetrics";
import {
  COMPANY_WIDE, CompanyWideNote, formatValue, InfoTip, KpiCard, LowSampleBadge, NO_DATA, Section, TextTable, TrackingBeganNote, ViewOrdersPanel, type DrillRow,
} from "@/components/opsMetrics/OpsUi";
import { BacklogPerDayChart, HourHeatmap, ShippedPerDayChart, type Annotation } from "@/components/opsMetrics/OpsCharts";

type Ctx = {
  model: OpsModel;
  names: Map<string, string>;
  facts: Map<string, OrderFacts>;
  productNames: Map<string, string>;
  openDrill: (title: string, rows: DrillRow[]) => void;
};

const nameOf = (ctx: Ctx, id: string | null) => (id ? ctx.names.get(id) ?? "Unknown person" : "System");
const drillFromIds = (ctx: Ctx, ids: string[], note?: string): DrillRow[] =>
  ids.map((id) => ({ orderId: id, orderName: ctx.facts.get(id)?.orderName ?? null, actor: null, at: ctx.facts.get(id)?.placedAt ?? null, note }));
const drillFromStep = (ctx: Ctx, key: StepKey, excluded = false): DrillRow[] =>
  (excluded ? ctx.model.steps[key].excludedSamples : ctx.model.steps[key].samples).map((s) => ({
    orderId: s.orderId,
    orderName: ctx.facts.get(s.orderId)?.orderName ?? null,
    seconds: s.seconds,
    actor: nameOf(ctx, s.actorId),
    at: s.at,
  }));
const stepLabel = (k: StepKey) => STEPS.find((s) => s.key === k)!.label;
const stepDef = (k: StepKey) => STEPS.find((s) => s.key === k)!.definition;
const linkBtn = "text-xs font-medium text-success-700 underline";

// --- Overview -----------------------------------------------------------------------
export function OverviewTab({
  ctx,
  annotations,
  canEdit,
  onAddNote,
  onRemoveNote,
}: {
  ctx: Ctx;
  annotations: Annotation[];
  canEdit: boolean;
  onAddNote: (day: string, text: string) => Promise<string | null>;
  onRemoveNote: (id: string) => Promise<void>;
}) {
  const m = ctx.model;
  const h = m.health;
  return (
    <div className="space-y-4" data-testid="tab-overview">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {m.kpis.map((k) => (
          <KpiCard
            key={k.key}
            label={k.label}
            value={k.value}
            format={k.format}
            n={k.n}
            comparison={k.comparison}
            higherIsBetter={k.higherIsBetter}
            lowSample={k.lowSample}
            companyWide={k.companyWide}
            onViewOrders={k.orderIds.length ? () => ctx.openDrill(k.label, drillFromIds(ctx, k.orderIds)) : undefined}
          />
        ))}
        <div className="rounded-lg border border-line bg-surface p-3 shadow-sm" data-testid="kpi-backlog">
          <div className="text-xs font-medium text-fg-muted">Current backlog (live)</div>
          <div className="text-xl font-semibold text-fg-1">{m.backlogNow.total}</div>
          <ul className="mt-1 space-y-0.5 text-xs text-fg">
            {BACKLOG_STAGES.map((s) => (
              <li key={s.key}>
                {s.label}: {m.backlogNow[s.key] ?? 0}
              </li>
            ))}
          </ul>
          <div className="mt-1 text-[11px] text-fg-muted">{COMPANY_WIDE}</div>
        </div>
      </div>

      <Section title="Insights" id="ops-insights">
        {m.insights.length ? (
          <ul className="list-disc space-y-1 pl-5 text-sm text-fg" data-testid="insights">
            {m.insights.map((i, n) => (
              <li key={n}>{i.text}</li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-fg">{NO_DATA}</p>
        )}
      </Section>

      <div className="grid gap-4 lg:grid-cols-2">
        <Section title="Orders shipped per day" id="ops-shipped-chart">
          <ShippedPerDayChart points={m.shippedDays} notes={annotations} />
        </Section>
        <Section title="Open orders at the end of each day" id="ops-backlog-chart" note={<CompanyWideNote />}>
          <BacklogPerDayChart rows={m.backlogDays} notes={annotations} />
        </Section>
      </div>

      <Section title="Tracking health" id="ops-health" note={<TrackingBeganNote text={trackingBeganText(m.trackingBeganAt)} />}>
        {h.shipped === 0 ? (
          <p className="text-sm text-fg">{NO_DATA}</p>
        ) : (
          <div className="space-y-2 text-sm text-fg" data-testid="tracking-health">
            <p>
              Shipped orders with a complete record (opened, address verified, label, printed, shipped): {h.complete} of {h.shipped} ({pct(h.completeRate)}).
            </p>
            <p>
              Missing &quot;opened&quot;: {h.missingOpened}. Missing &quot;printed&quot;: {h.missingPrinted}. Fulfillment actions with no recorded employee: {h.noActor}.
            </p>
            <p className="text-xs text-fg-muted">Events that fail to record are written to the server log as a warning; they cannot be counted here.</p>
            {h.incomplete.length ? (
              <button
                type="button"
                className={linkBtn}
                onClick={() => ctx.openDrill("Orders with an incomplete record", h.incomplete.map((x) => ({ ...drillFromIds(ctx, [x.orderId])[0], note: `Missing: ${x.missing.join(", ")}` })))}
              >
                View orders
              </button>
            ) : null}
          </div>
        )}
      </Section>

      <AnnotationsPanel notes={annotations} canEdit={canEdit} onAdd={onAddNote} onRemove={onRemoveNote} />
    </div>
  );
}

function AnnotationsPanel({ notes, canEdit, onAdd, onRemove }: { notes: Annotation[]; canEdit: boolean; onAdd: (day: string, text: string) => Promise<string | null>; onRemove: (id: string) => Promise<void> }) {
  const [day, setDay] = useState("");
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const add = async () => {
    if (!day || !text.trim()) {
      setError("Enter a date and a short note.");
      return;
    }
    setBusy(true);
    const err = await onAdd(day, text.trim());
    setBusy(false);
    setError(err);
    if (!err) {
      setText("");
    }
  };
  return (
    <Section title="Annotations" id="ops-annotations" note="Notes appear as markers on the trend charts.">
      <ul className="space-y-1 text-sm text-fg" data-testid="annotations">
        {notes.length === 0 ? <li className="text-fg-muted">No notes in this range.</li> : null}
        {notes.map((n) => (
          <li key={n.id} className="flex items-center gap-2">
            <Flag aria-hidden="true" className="h-3.5 w-3.5 text-fg-muted" />
            <span className="font-medium">{n.noteDate}</span>
            <span>{n.text}</span>
            {canEdit ? (
              <button type="button" aria-label={`Remove note: ${n.text}`} onClick={() => void onRemove(n.id)} className="ml-auto rounded p-0.5 text-fg-muted hover:text-fg">
                <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
              </button>
            ) : null}
          </li>
        ))}
      </ul>
      {canEdit ? (
        <div className="mt-3 flex flex-wrap items-end gap-2">
          <label className="text-xs font-medium text-fg-muted">
            Date
            <input type="date" value={day} onChange={(e) => setDay(e.target.value)} className="mt-1 block rounded-md border border-line-strong bg-surface px-2 py-1 text-sm text-fg" />
          </label>
          <label className="flex-1 text-xs font-medium text-fg-muted">
            Note (up to 200 characters)
            <input
              type="text"
              value={text}
              maxLength={200}
              onChange={(e) => setText(e.target.value)}
              aria-describedby={error ? "ops-note-error" : undefined}
              aria-invalid={error ? true : undefined}
              className="mt-1 block w-full rounded-md border border-line-strong bg-surface px-2 py-1 text-sm text-fg"
            />
          </label>
          <button type="button" disabled={busy} onClick={() => void add()} className="rounded-md bg-emerald-700 px-3 py-1.5 text-sm font-medium text-white hover:bg-emerald-800 disabled:opacity-60">
            Add note
          </button>
          {error ? (
            <p id="ops-note-error" className="w-full text-xs text-danger-700">
              {error}
            </p>
          ) : null}
        </div>
      ) : null}
    </Section>
  );
}

// --- Fulfillment --------------------------------------------------------------------
function StepRow({ ctx, k, showExcluded, bottleneck }: { ctx: Ctx; k: StepKey; showExcluded: boolean; bottleneck?: boolean }) {
  const s = ctx.model.steps[k];
  return (
    <tr className="border-t border-line-soft" data-testid={`step-${k}`}>
      <th scope="row" className="py-1.5 pr-3 text-left font-medium text-fg">
        {stepLabel(k)}
        <InfoTip label={stepLabel(k)} text={stepDef(k)} />
        {bottleneck ? (
          <span className="ml-2 inline-flex" data-testid="bottleneck">
            <StatusChip colorClass="bg-red-100 text-red-900" icon={<Flag />} label="Bottleneck" />
          </span>
        ) : null}
        {s.lowSample && s.n > 0 ? (
          <span className="ml-2 inline-flex">
            <LowSampleBadge n={s.n} />
          </span>
        ) : null}
      </th>
      {showExcluded ? <td className="py-1.5 pr-3">{s.n ? formatSeconds(s.mean) : NO_DATA}</td> : null}
      <td className="py-1.5 pr-3">{s.n ? formatSeconds(s.median) : NO_DATA}</td>
      <td className="py-1.5 pr-3">{s.n ? formatSeconds(s.p90) : NO_DATA}</td>
      <td className="py-1.5 pr-3">{s.n}</td>
      {showExcluded ? (
        <td className="py-1.5 pr-3">
          {s.excluded}
          {s.excluded ? (
            <button type="button" className={`ml-2 ${linkBtn}`} onClick={() => ctx.openDrill(`${stepLabel(k)}: excluded (over ${OPS_CONFIG.stepCapSeconds / 60} minutes)`, drillFromStep(ctx, k, true))}>
              List
            </button>
          ) : null}
        </td>
      ) : null}
      <td className="py-1.5">
        {s.n ? (
          <button type="button" className={linkBtn} onClick={() => ctx.openDrill(stepLabel(k), drillFromStep(ctx, k))}>
            View orders
          </button>
        ) : null}
      </td>
    </tr>
  );
}

export function FulfillmentTab({ ctx }: { ctx: Ctx }) {
  const m = ctx.model;
  const began = trackingBeganText(m.trackingBeganAt);
  const t = m.throughput;
  const q = m.quality;
  const p = m.postage;
  const waits: StepKey[] = ["placed_to_picked", "picked_to_opened", "opened_to_shipped", "placed_to_shipped"];
  const hands: StepKey[] = ["opened_to_verified", "verified_to_generated", "generated_to_printed", "printed_to_shipped", "generated_to_shipped", "opened_to_shipped"];
  return (
    <div className="space-y-4" data-testid="tab-fulfillment">
      <TrackingBeganNote text={began} />
      <Section title="Stage waits" id="ops-waits" note={<CompanyWideNote />}>
        <table className="w-full text-left text-xs">
          <thead className="text-fg-muted">
            <tr>
              <th className="py-1 pr-3 font-medium">Stage</th>
              <th className="py-1 pr-3 font-medium">Median</th>
              <th className="py-1 pr-3 font-medium">90th percentile</th>
              <th className="py-1 pr-3 font-medium">n</th>
              <th className="py-1 font-medium" />
            </tr>
          </thead>
          <tbody className="text-fg">
            {waits.map((k) => (
              <StepRow key={k} ctx={{ ...ctx, model: { ...m, steps: m.teamSteps } }} k={k} showExcluded={false} bottleneck={m.bottleneck === k} />
            ))}
          </tbody>
        </table>
        <p className="mt-2 text-xs text-fg-muted">The bottleneck is the stage with the largest median wait.</p>
      </Section>

      <Section title="Step times (seconds)" id="ops-steps" note={`Credited to the person who finished each step. Steps over ${OPS_CONFIG.stepCapSeconds / 60} minutes count as interruptions: excluded from the times and counted.`}>
        <table className="w-full text-left text-xs">
          <thead className="text-fg-muted">
            <tr>
              <th className="py-1 pr-3 font-medium">Step</th>
              <th className="py-1 pr-3 font-medium">Mean</th>
              <th className="py-1 pr-3 font-medium">Median</th>
              <th className="py-1 pr-3 font-medium">90th percentile</th>
              <th className="py-1 pr-3 font-medium">n</th>
              <th className="py-1 pr-3 font-medium">Excluded</th>
              <th className="py-1 font-medium" />
            </tr>
          </thead>
          <tbody className="text-fg">
            {hands.map((k) => (
              <StepRow key={k} ctx={ctx} k={k} showExcluded />
            ))}
          </tbody>
        </table>
      </Section>

      <div className="grid gap-4 lg:grid-cols-2">
        <Section title="Throughput per active hour" id="ops-throughput" note="Active time: a person's actions grouped into sessions (a gap over 10 minutes ends a session).">
          <TextTable
            caption="Throughput per active hour"
            columns={["Measure", "Count", "Per active hour", "Active hours"]}
            rows={[
              ["Orders picked", t.picked.count, rateText(t.picked), t.picked.activeHours.toFixed(1)],
              ["Lines picked", t.lines.count, rateText(t.lines), t.lines.activeHours.toFixed(1)],
              ["Units picked", t.units.count, rateText(t.units), t.units.activeHours.toFixed(1)],
              ["Orders shipped", t.shipped.count, rateText(t.shipped), t.shipped.activeHours.toFixed(1)],
            ]}
          />
        </Section>
        <Section title="Capacity" id="ops-capacity">
          <p className="text-sm text-fg" data-testid="capacity">
            {m.capacityHours === null
              ? `Not enough shipping in this range to estimate (needs ${OPS_CONFIG.lowSample} or more orders shipped).`
              : `About ${m.capacityHours.toFixed(1)} hours of work at this pace (${m.backlogNow.total} open orders at ${rateText(t.shipped)} shipped per active hour).`}
          </p>
        </Section>
        <Section title="Order aging" id="ops-aging" note={<CompanyWideNote />}>
          <TextTable caption="Open orders by age" columns={["Age", "Open orders"]} rows={AGE_BUCKETS.map((b) => [b.label, m.aging.buckets[b.key]])} />
          <p className="mt-2 text-xs text-fg">
            Oldest open order:{" "}
            {m.aging.oldest ? `${m.aging.oldest.orderName ?? m.aging.oldest.orderId}, ${m.aging.oldest.ageDays.toFixed(1)} days` : NO_DATA}
          </p>
        </Section>
        <Section title="Touches per order" id="ops-touches" note="How many times a shipped order was opened (one per person per 30 minutes).">
          {m.touches.orders === 0 ? (
            <p className="text-sm text-fg">{NO_DATA}</p>
          ) : (
            <div className="space-y-1 text-sm text-fg">
              <p>Average: {m.touches.average?.toFixed(1)} opens per order (n = {m.touches.orders}).</p>
              <p>
                Opened 3 or more times: {m.touches.threePlus} ({pct(m.touches.threePlusPct)}). Of those: flagged {m.touches.reasons.flag}, address edited {m.touches.reasons.addressEdit}, label voided {m.touches.reasons.void}.
              </p>
              {m.touches.orderIds.length ? (
                <button type="button" className={linkBtn} onClick={() => ctx.openDrill("Orders opened 3 or more times", drillFromIds(ctx, m.touches.orderIds))}>
                  View orders
                </button>
              ) : null}
            </div>
          )}
        </Section>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Section title="Orders shipped by weekday and hour" id="ops-hours-shipped" note="New York time.">
          <HourHeatmap title="Orders shipped by weekday and hour" grid={m.shippedGrid} />
        </Section>
        <Section title="Orders placed by weekday and hour" id="ops-hours-placed" note="New York time. Company-wide, not filtered by employee.">
          <HourHeatmap title="Orders placed by weekday and hour" grid={m.placedGrid} />
        </Section>
      </div>

      <Section title="Quality" id="ops-quality">
        <TextTable
          caption="Quality"
          columns={["Measure", "Value"]}
          rows={[
            ["Flag rate (flagged orders over shipped orders)", `${pct(q.flagRate)} (${q.flaggedOrders} of ${q.shippedOrders})`],
            ...Object.entries(q.flagsByReason).map(([r, n]) => [`Flags: ${r === "out_of_stock" ? "out of stock (automatic)" : r === "manual" ? "manual" : r}`, n]),
            ["Out of stock flags", q.outOfStockFlags],
            ["Address edits per 100 orders", q.addressEditsPer100 === null ? NO_DATA : q.addressEditsPer100.toFixed(1)],
            ["Label voids", `${q.voids} (${pct(q.voidRate)} of ${q.labels} labels)`],
            ["Replacement labels", q.replacements],
          ]}
        />
      </Section>

      <div className="grid gap-4 lg:grid-cols-2">
        <Section title="Packaging and service choices" id="ops-packaging">
          <div className="space-y-1 text-sm text-fg">
            <p>
              Package differs from the suggestion: {p.labelsWithPackages ? `${pct(p.packageOverrideRate)} (${p.packageOverrides} of ${p.labelsWithPackages} labels)` : NO_DATA}
            </p>
            <p>
              Service was not the cheapest offered: {p.labelsWithCheapest ? `${pct(p.nonCheapestRate)} (${p.nonCheapest} of ${p.labelsWithCheapest}), ${money(p.extraCost)} extra` : NO_DATA}
            </p>
          </div>
          {Object.keys(p.byActor).length ? (
            <div className="mt-2">
              <TextTable
                caption="Packaging and service choices by person"
                columns={["Person", "Labels", "Package overrides", "Not cheapest", "Extra cost"]}
                rows={Object.entries(p.byActor).map(([id, a]) => [id === "system" ? "System" : nameOf(ctx, id), a.labels, a.withPackages ? `${a.packageOverrides} of ${a.withPackages}` : NO_DATA, a.withCheapest ? `${a.nonCheapest} of ${a.withCheapest}` : NO_DATA, money(a.extraCost)])}
              />
            </div>
          ) : null}
        </Section>
        <Section title="Postage" id="ops-postage">
          <div className="space-y-1 text-sm text-fg">
            <p>
              Spend: {p.averageCost === null ? NO_DATA : `${money(p.spend)} (average ${money(p.averageCost)} per label)`}
            </p>
            <p>Shipping margin (charged minus label cost): {p.margin.total === null ? `${NO_DATA}: the amount charged for shipping is not stored with orders.` : `${money(p.margin.total)} total, ${money(p.margin.average)} average`}</p>
          </div>
          {Object.keys(p.byService).length ? (
            <div className="mt-2">
              <TextTable
                caption="Postage by carrier and service"
                columns={["Carrier and service", "Labels", "Spend", "Average", "Not cheapest", "Margin"]}
                rows={Object.entries(p.byService).map(([k, g]) => [k, g.labels, money(g.spend), money(g.average), g.nonCheapest, g.margin === null ? NO_DATA : money(g.margin)])}
              />
            </div>
          ) : null}
        </Section>
      </div>
    </div>
  );
}
const rateText = (r: { perHour: number | null; lowSample: boolean }) => (r.perHour === null ? NO_DATA : `${r.perHour.toFixed(1)}${r.lowSample ? " (low sample)" : ""}`);

// --- Production -------------------------------------------------------------------------
export function ProductionTab({ ctx, business }: { ctx: Ctx; business: string }) {
  const p = ctx.model.production;
  const people = (r: Record<string, number>) => Object.entries(r).map(([id, n]) => [id === "system" ? "System" : nameOf(ctx, id), n] as [string, number]).sort((a, b) => a[0].localeCompare(b[0]));
  if (!p.created && !p.produced && !p.batches && !Object.keys(p.receivingBy).length && !Object.keys(p.countsBy).length)
    return (
      <div data-testid="tab-production">
        <EmptyState message="No production activity in this range yet." />
      </div>
    );
  return (
    <div className="space-y-4" data-testid="tab-production">
      <p className="text-xs text-fg-muted">Business: {business === "all" ? "All" : business}.</p>
      <div className="grid gap-4 lg:grid-cols-2">
        <Section title="Productions" id="ops-prod-counts">
          <TextTable
            caption="Productions"
            columns={["Measure", "Value"]}
            rows={[
              ["Created", p.created],
              ["Completed", p.produced],
              ["Cycle time, created to completed (median)", p.cycle.n ? `${formatSeconds(p.cycle.median)} (n = ${p.cycle.n})` : NO_DATA],
              ["Cycle time (90th percentile)", p.cycle.n ? formatSeconds(p.cycle.p90) : NO_DATA],
              ["Completed on time (by the planned date)", p.onTime.judged ? `${pct(p.onTime.rate)} (${p.onTime.onTime} of ${p.onTime.judged})` : NO_DATA],
              ["Actual vs planned quantity (average)", p.variance.judged ? `${pct(p.variance.average)} (${p.variance.actualTotal} of ${p.variance.plannedTotal} planned)` : NO_DATA],
              ["Batches", p.batches],
              ["Units produced", p.unitsProduced],
            ]}
          />
          {p.cycle.lowSample && p.cycle.n > 0 ? (
            <div className="mt-2">
              <LowSampleBadge n={p.cycle.n} />
            </div>
          ) : null}
        </Section>
        <Section title="Time in each status (median)" id="ops-prod-status">
          {Object.keys(p.timeInStatus).length ? (
            <TextTable caption="Time in each status" columns={["Status", "Median", "n"]} rows={Object.entries(p.timeInStatus).map(([k, s]) => [k, formatSeconds(s.median), s.n])} />
          ) : (
            <p className="text-sm text-fg">{NO_DATA}</p>
          )}
        </Section>
        <Section title="Units by product" id="ops-prod-units">
          {Object.keys(p.unitsByProduct).length ? (
            <TextTable caption="Units by product" columns={["Product", "Units"]} rows={Object.entries(p.unitsByProduct).map(([id, n]) => [ctx.productNames.get(id) ?? "Unknown product", n])} />
          ) : (
            <p className="text-sm text-fg">{NO_DATA}</p>
          )}
        </Section>
        <Section title="Who created and who completed" id="ops-prod-people">
          <TextTable
            caption="Productions by person"
            columns={["Person", "Created", "Completed"]}
            rows={[...new Set([...Object.keys(p.createdBy), ...Object.keys(p.producedBy)])]
              .map((id) => [id === "system" ? "System" : nameOf(ctx, id), p.createdBy[id] ?? 0, p.producedBy[id] ?? 0] as [string, number, number])
              .sort((a, b) => a[0].localeCompare(b[0]))}
          />
        </Section>
        <Section title="Receiving and cycle counts" id="ops-prod-receiving">
          <TextTable
            caption="Receiving entries and cycle counts by person"
            columns={["Person", "Receiving entries", "Cycle counts"]}
            rows={[...new Set([...people(p.receivingBy).map((r) => r[0]), ...people(p.countsBy).map((r) => r[0])])]
              .sort()
              .map((name) => [name, people(p.receivingBy).find((r) => r[0] === name)?.[1] ?? 0, people(p.countsBy).find((r) => r[0] === name)?.[1] ?? 0])}
          />
          <p className="mt-2 text-xs text-fg-muted">MiniLeaf yield logging is not tracked as an event yet.</p>
        </Section>
      </div>
    </div>
  );
}

// --- Employees -----------------------------------------------------------------------------
type SortKey = "name" | "activeHours" | "picked" | "picksPerHour" | "shipped" | "shipsPerHour" | "flags" | "voids" | "packageOverrides" | "nonCheapestRate" | "productionsCreated" | "productionsCompleted" | "receiving";
const COLUMNS: Array<{ key: SortKey; label: string; format: (r: EmployeeRow) => string }> = [
  { key: "name", label: "Name", format: (r) => (r.inactive ? `${r.name} (inactive)` : r.name) },
  { key: "activeHours", label: "Active hours", format: (r) => r.activeHours.toFixed(1) },
  { key: "picked", label: "Orders picked", format: (r) => String(r.picked) },
  { key: "picksPerHour", label: "Picks per active hour", format: (r) => formatValue(r.picksPerHour, "count") },
  { key: "shipped", label: "Orders shipped", format: (r) => String(r.shipped) },
  { key: "shipsPerHour", label: "Ships per active hour", format: (r) => formatValue(r.shipsPerHour, "count") },
  { key: "flags", label: "Flags raised", format: (r) => String(r.flags) },
  { key: "voids", label: "Voids", format: (r) => String(r.voids) },
  { key: "packageOverrides", label: "Package overrides", format: (r) => String(r.packageOverrides) },
  { key: "nonCheapestRate", label: "Not cheapest service", format: (r) => pct(r.nonCheapestRate) },
  { key: "productionsCreated", label: "Productions created", format: (r) => String(r.productionsCreated) },
  { key: "productionsCompleted", label: "Productions completed", format: (r) => String(r.productionsCompleted) },
  { key: "receiving", label: "Receiving entries", format: (r) => String(r.receiving) },
];
const HANDS: StepKey[] = ["opened_to_verified", "verified_to_generated", "generated_to_printed", "printed_to_shipped"];

export function EmployeesTab({ ctx }: { ctx: Ctx }) {
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: "name", dir: 1 });
  const [open, setOpen] = useState<EmployeeRow | null>(null);
  const rows = useMemo(() => {
    const out = [...ctx.model.employees];
    out.sort((a, b) => {
      const x = a[sort.key];
      const y = b[sort.key];
      if (typeof x === "string" && typeof y === "string") return x.localeCompare(y) * sort.dir;
      return (((x as number | null) ?? -Infinity) - ((y as number | null) ?? -Infinity)) * sort.dir || a.name.localeCompare(b.name);
    });
    return out;
  }, [ctx.model.employees, sort]);
  const by = (key: SortKey) => setSort((s) => (s.key === key ? { key, dir: (s.dir * -1) as 1 | -1 } : { key, dir: 1 }));
  return (
    <div className="space-y-3" data-testid="tab-employees">
      <p className="text-sm text-fg" data-testid="employees-note">
        Times include interruptions and differ by order size. Judge trends and medians, not single numbers.
      </p>
      {rows.length === 0 ? (
        <EmptyState message="No activity for the selected people in this range." />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-line bg-surface">
          <table className="w-full text-left text-xs" data-testid="employees-table">
            <thead className="text-fg-muted">
              <tr>
                {COLUMNS.map((c) => (
                  <th key={c.key} scope="col" aria-sort={sort.key === c.key ? (sort.dir === 1 ? "ascending" : "descending") : "none"} className="px-2 py-2 font-medium">
                    <button type="button" onClick={() => by(c.key)} className="inline-flex items-center gap-1">
                      {c.label}
                      {sort.key === c.key ? sort.dir === 1 ? <ArrowUp aria-hidden="true" className="h-3 w-3" /> : <ArrowDown aria-hidden="true" className="h-3 w-3" /> : null}
                    </button>
                  </th>
                ))}
                {HANDS.map((k) => (
                  <th key={k} scope="col" className="px-2 py-2 font-medium">
                    {stepLabel(k)} (median)
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="text-fg">
              {rows.map((r) => (
                <tr key={r.accountId} className="border-t border-line-soft" data-testid="employee-row">
                  {COLUMNS.map((c, i) => (
                    <td key={c.key} className="px-2 py-1.5">
                      {i === 0 ? (
                        <button type="button" onClick={() => setOpen(r)} className="font-medium text-success-700 underline">
                          {c.format(r)}
                        </button>
                      ) : (
                        c.format(r)
                      )}
                    </td>
                  ))}
                  {HANDS.map((k) => (
                    <td key={k} className="px-2 py-1.5">
                      {r.stepMedians[k]?.n ? formatSeconds(r.stepMedians[k]!.median) : NO_DATA}
                      {r.stepMedians[k]?.n && r.stepMedians[k]!.n < OPS_CONFIG.lowSample ? " (low sample)" : ""}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {open ? <EmployeeDrill ctx={ctx} row={open} onClose={() => setOpen(null)} /> : null}
    </div>
  );
}

function EmployeeDrill({ ctx, row, onClose }: { ctx: Ctx; row: EmployeeRow; onClose: () => void }) {
  const days = ctx.model.dailyActivity.get(row.accountId) ?? [];
  const max = Math.max(1, ...days.map((d) => d.events));
  return (
    <Modal title={row.inactive ? `${row.name} (inactive)` : row.name} onClose={onClose}>
      <div className="space-y-3 text-sm text-fg" data-testid="employee-drill">
        <div>
          <h3 className="text-xs font-semibold text-fg-1">Daily activity (actions recorded)</h3>
          <table className="mt-1 w-full text-left text-xs">
            <caption className="sr-only">Actions per day</caption>
            <tbody>
              {days.map((d) => (
                <tr key={d.day}>
                  <th scope="row" className="w-24 py-0.5 pr-2 font-normal text-fg-muted">
                    {d.day}
                  </th>
                  <td className="py-0.5">
                    <div className="flex items-center gap-2">
                      <div aria-hidden="true" className="h-2 rounded bg-teal-600" style={{ width: `${(d.events / max) * 70}%` }} />
                      <span>{d.events}</span>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div>
          <h3 className="text-xs font-semibold text-fg-1">Step medians vs the team</h3>
          <TextTable
            testId="drill-steps"
            caption="Step medians compared with the team median"
            columns={["Step", "Median", "n", "Team median (all employees)"]}
            rows={HANDS.map((k) => {
              const mine = row.stepMedians[k];
              return [
                stepLabel(k),
                mine?.n ? formatSeconds(mine.median) : NO_DATA,
                mine?.n ? (
                  <span className="inline-flex items-center gap-1">
                    {mine.n}
                    {mine.n < OPS_CONFIG.lowSample ? <LowSampleBadge n={mine.n} /> : null}
                  </span>
                ) : (
                  0
                ),
                formatSeconds(teamMedian(ctx.model, k)),
              ];
            })}
          />
        </div>
        <p className="text-xs text-fg-muted">Times include interruptions and differ by order size. Judge trends and medians, not single numbers.</p>
      </div>
    </Modal>
  );
}

export type { Ctx as OpsTabContext };
export { ViewOrdersPanel };
