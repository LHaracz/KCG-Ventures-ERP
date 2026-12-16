/**
 * Ops Metrics page model (pure): date presets and ranges, and one call that
 * turns loaded rows into everything the four tabs show. No I/O.
 */
import { OPS_CONFIG } from "@/lib/opsMetricsConfig";
import {
  activeTime, addDays, aging, backlogByDay, BACKLOG_STAGES, bottleneck, buildTimelines, capacityHours, compare, dayKey, dayStart, daysBetween,
  insights, isLowSample, onTimeShipping, postage, productionMetrics, quality, shippedByDay, STEPS, stepDurations, summarize, throughput,
  touchesPerOrder, trackingBegan, trackingHealth, weekdayHourGrid,
  type Aging, type BacklogDay, type Comparison, type Insight, type OpenOrder, type OpsEvent, type OpsEventType, type OrderFacts,
  type Postage, type ProductionFacts, type ProductionMetrics, type Quality, type StepKey, type StepResult, type Throughput, type Touches,
  type TrackingHealth, type OnTime,
} from "@/lib/opsMetrics";

// --- Ranges ---------------------------------------------------------------------
export type RangePreset = "today" | "yesterday" | "7d" | "30d" | "month" | "custom";
export const RANGE_PRESETS: Array<{ key: RangePreset; label: string }> = [
  { key: "today", label: "Today" },
  { key: "yesterday", label: "Yesterday" },
  { key: "7d", label: "Last 7 days" },
  { key: "30d", label: "Last 30 days" },
  { key: "month", label: "This month" },
  { key: "custom", label: "Custom range" },
];
export type DayRange = { fromDay: string; toDay: string; days: number };
export type Range = DayRange & { from: number; to: number; prevFrom: number; prevTo: number; prevFromDay: string; prevToDay: string };

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const dayCount = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000) + 1;

/** The days a preset covers, inclusive, in New York (today is a "YYYY-MM-DD"). */
export function presetDays(preset: RangePreset, today: string, custom?: { from?: string; to?: string }): DayRange | { error: string } {
  switch (preset) {
    case "today":
      return { fromDay: today, toDay: today, days: 1 };
    case "yesterday": {
      const y = addDays(today, -1);
      return { fromDay: y, toDay: y, days: 1 };
    }
    case "7d":
      return { fromDay: addDays(today, -6), toDay: today, days: 7 };
    case "30d":
      return { fromDay: addDays(today, -29), toDay: today, days: 30 };
    case "month": {
      const first = `${today.slice(0, 8)}01`;
      return { fromDay: first, toDay: today, days: dayCount(first, today) };
    }
    case "custom": {
      const from = custom?.from ?? "";
      const to = custom?.to ?? "";
      if (!DAY_RE.test(from) || !DAY_RE.test(to)) return { error: "Choose a start and an end date." };
      if (to < from) return { error: "The end date is before the start date." };
      if (to > today) return { error: "The end date can't be in the future." };
      const days = dayCount(from, to);
      if (days > OPS_CONFIG.maxRangeDays) return { error: `Choose ${OPS_CONFIG.maxRangeDays} days or fewer.` };
      return { fromDay: from, toDay: to, days };
    }
  }
}

/** Instants for the range and the previous period of equal length. */
export function toRange(d: DayRange, tz: string = OPS_CONFIG.timeZone): Range {
  const prevToDay = addDays(d.fromDay, -1);
  const prevFromDay = addDays(d.fromDay, -d.days);
  return {
    ...d,
    from: dayStart(d.fromDay, tz),
    to: dayStart(addDays(d.toDay, 1), tz),
    prevFrom: dayStart(prevFromDay, tz),
    prevTo: dayStart(d.fromDay, tz),
    prevFromDay,
    prevToDay,
  };
}

// --- Model ---------------------------------------------------------------------
export type Person = { accountId: string; name: string; status: string; isAdmin: boolean };
export type Kpi = { key: string; label: string; value: number | null; format: "count" | "seconds" | "percent" | "money"; n: number; comparison: Comparison; higherIsBetter: boolean; lowSample: boolean; companyWide: boolean; orderIds: string[] };

export type EmployeeRow = {
  accountId: string;
  name: string;
  inactive: boolean;
  activeHours: number;
  picked: number;
  picksPerHour: number | null;
  shipped: number;
  shipsPerHour: number | null;
  stepMedians: Partial<Record<StepKey, { median: number | null; n: number }>>;
  flags: number;
  voids: number;
  packageOverrides: number;
  nonCheapestRate: number | null;
  productionsCreated: number;
  productionsCompleted: number;
  receiving: number;
};

export type OpsModel = {
  range: Range;
  steps: Record<StepKey, StepResult>;
  teamSteps: Record<StepKey, StepResult>;
  bottleneck: StepKey | null;
  throughput: Throughput;
  capacityHours: number | null;
  backlogNow: Record<string, number> & { total: number };
  aging: Aging;
  touches: Touches;
  quality: Quality;
  postage: Postage;
  onTime: OnTime;
  backlogDays: BacklogDay[];
  shippedDays: Array<{ day: string; shipped: number }>;
  shippedGrid: number[][];
  placedGrid: number[][];
  production: ProductionMetrics;
  health: TrackingHealth;
  trackingBeganAt: number | null;
  kpis: Kpi[];
  insights: Insight[];
  employees: EmployeeRow[];
  dailyActivity: Map<string, Array<{ day: string; events: number }>>;
  hasEvents: boolean;
};

const LIVE_TRACKED: ReadonlySet<OpsEventType> = new Set(["order_opened", "label_printed", "order_picked", "label_generated", "order_shipped"]);

export function buildOpsModel(input: {
  events: OpsEvent[]; // current and previous period together
  facts: Map<string, OrderFacts>;
  open: OpenOrder[];
  production: Map<string, ProductionFacts>;
  people: Person[];
  selected: ReadonlySet<string> | null;
  range: Range;
  business: "all" | "BotanIQals" | "MiniLeaf";
  now: number;
}): OpsModel {
  const { range, selected, facts } = input;
  const inCur = (e: OpsEvent) => e.at >= range.from && e.at < range.to;
  const inPrev = (e: OpsEvent) => e.at >= range.prevFrom && e.at < range.prevTo;
  const cur = input.events.filter(inCur);
  const prev = input.events.filter(inPrev);
  const timelines = buildTimelines(input.events, facts);
  const tl = [...timelines.values()];

  const steps = stepDurations(tl, { selected, from: range.from, to: range.to });
  const teamSteps = stepDurations(tl, { selected: null, from: range.from, to: range.to });
  const prevSteps = stepDurations(tl, { selected, from: range.prevFrom, to: range.prevTo });
  const tp = throughput(cur, selected);
  const prevTp = throughput(prev, selected);
  const q = quality(cur, selected);
  const prevQ = quality(prev, selected);
  const onTime = onTimeShipping(tl, range.from, range.to);
  const prevOnTime = onTimeShipping(tl, range.prevFrom, range.prevTo);
  const prod = productionMetrics(cur, selected, input.production, { business: input.business });
  const prevProd = productionMetrics(prev, selected, input.production, { business: input.business });
  const post = postage(cur, selected, facts);

  const backlogNow = { total: input.open.length } as Record<string, number> & { total: number };
  for (const s of BACKLOG_STAGES) backlogNow[s.key] = 0;
  for (const o of input.open) {
    const key = o.status === "preparing_shipment" ? "waiting_to_pick" : o.status;
    backlogNow[key] = (backlogNow[key] ?? 0) + 1;
  }

  const days = daysBetween(range.fromDay, range.toDay);
  const shippedIds = (list: OpsEvent[]) => [...new Set(list.filter((e) => e.type === "order_shipped" && (!selected || (e.actorId && selected.has(e.actorId)))).map((e) => e.subjectId))];
  const pickedIds = (list: OpsEvent[]) => [...new Set(list.filter((e) => e.type === "order_picked" && (!selected || (e.actorId && selected.has(e.actorId)))).map((e) => e.subjectId))];
  const placedToShipped = steps.placed_to_shipped;
  const unitsProduced = prod.unitsProduced;
  const kpi = (k: Omit<Kpi, "lowSample">): Kpi => ({ ...k, lowSample: k.n > 0 && isLowSample(k.n) });
  const kpis: Kpi[] = [
    kpi({ key: "shipped", label: "Orders shipped", value: tp.shipped.count, format: "count", n: tp.shipped.count, comparison: compare(tp.shipped.count, prevTp.shipped.count), higherIsBetter: true, companyWide: false, orderIds: shippedIds(cur) }),
    kpi({ key: "picked", label: "Orders picked", value: tp.picked.count, format: "count", n: tp.picked.count, comparison: compare(tp.picked.count, prevTp.picked.count), higherIsBetter: true, companyWide: false, orderIds: pickedIds(cur) }),
    kpi({ key: "cycle", label: "Median placed to shipped", value: placedToShipped.median, format: "seconds", n: placedToShipped.n, comparison: compare(placedToShipped.median, prevSteps.placed_to_shipped.median), higherIsBetter: false, companyWide: true, orderIds: placedToShipped.samples.map((s) => s.orderId) }),
    kpi({ key: "on_time", label: "Shipped on time", value: onTime.rate, format: "percent", n: onTime.shipped, comparison: compare(onTime.rate, prevOnTime.rate), higherIsBetter: true, companyWide: true, orderIds: onTime.late.map((l) => l.orderId) }),
    kpi({ key: "flag_rate", label: "Flag rate", value: q.flagRate, format: "percent", n: q.shippedOrders, comparison: compare(q.flagRate, prevQ.flagRate), higherIsBetter: false, companyWide: false, orderIds: [...new Set(cur.filter((e) => e.type === "order_flagged").map((e) => e.subjectId))] }),
    kpi({ key: "void_rate", label: "Label void rate", value: q.voidRate, format: "percent", n: q.labels, comparison: compare(q.voidRate, prevQ.voidRate), higherIsBetter: false, companyWide: false, orderIds: [...new Set(cur.filter((e) => e.type === "label_voided").map((e) => e.subjectId))] }),
    kpi({ key: "units", label: "Units produced", value: unitsProduced, format: "count", n: prod.batches, comparison: compare(unitsProduced, prevProd.unitsProduced), higherIsBetter: true, companyWide: false, orderIds: [] }),
    kpi({ key: "prod_on_time", label: "Productions completed on time", value: prod.onTime.rate, format: "percent", n: prod.onTime.judged, comparison: compare(prod.onTime.rate, prevProd.onTime.rate), higherIsBetter: true, companyWide: false, orderIds: [] }),
  ];
  const bn = bottleneck(teamSteps);

  // Employees: everyone selected (or everyone with activity).
  const at = activeTime(cur);
  const ids = selected ? [...selected] : [...new Set(cur.map((e) => e.actorId).filter((x): x is string => !!x))];
  const byId = new Map(input.people.map((p) => [p.accountId, p]));
  const employees: EmployeeRow[] = ids.map((id) => {
    const one = new Set([id]);
    const mine = cur.filter((e) => e.actorId === id);
    const t = throughput(cur, one);
    const st = stepDurations(tl, { selected: one, from: range.from, to: range.to });
    const p = postage(cur, one, facts);
    const pm = productionMetrics(cur, one, input.production, { business: input.business });
    const person = byId.get(id);
    return {
      accountId: id,
      name: person?.name ?? "Unknown person",
      inactive: !person || person.status === "deactivated" || person.status === "deleted",
      activeHours: (at.get(id)?.activeSeconds ?? 0) / 3600,
      picked: t.picked.count,
      picksPerHour: t.picked.perHour,
      shipped: t.shipped.count,
      shipsPerHour: t.shipped.perHour,
      stepMedians: Object.fromEntries(STEPS.filter((s) => s.handsOn).map((s) => [s.key, { median: st[s.key].median, n: st[s.key].n }])),
      flags: mine.filter((e) => e.type === "order_flagged").length,
      voids: mine.filter((e) => e.type === "label_voided").length,
      packageOverrides: p.packageOverrides,
      nonCheapestRate: p.nonCheapestRate,
      productionsCreated: pm.created,
      productionsCompleted: pm.produced,
      receiving: mine.filter((e) => e.type === "receiving_logged").length,
    };
  });
  employees.sort((a, b) => a.name.localeCompare(b.name));
  const dailyActivity = new Map<string, Array<{ day: string; events: number }>>();
  for (const id of ids) {
    const counts = new Map(days.map((d) => [d, 0]));
    for (const e of cur) if (e.actorId === id) counts.set(dayKey(e.at), (counts.get(dayKey(e.at)) ?? 0) + 1);
    dailyActivity.set(id, days.map((d) => ({ day: d, events: counts.get(d) ?? 0 })));
  }

  const placedTimes = [...facts.values()].map((f) => f.placedAt).filter((x): x is number => x !== null && x >= range.from && x < range.to);
  return {
    range,
    steps,
    teamSteps,
    bottleneck: bn,
    throughput: tp,
    capacityHours: capacityHours(input.open.length, tp.shipped),
    backlogNow,
    aging: aging(input.open, input.now),
    touches: touchesPerOrder(tl, range.from, range.to),
    quality: q,
    postage: post,
    onTime,
    backlogDays: backlogByDay(tl, days),
    shippedDays: shippedByDay(cur, days, selected),
    shippedGrid: weekdayHourGrid(cur.filter((e) => e.type === "order_shipped" && (!selected || (e.actorId && selected.has(e.actorId)))).map((e) => e.at)),
    placedGrid: weekdayHourGrid(placedTimes),
    production: prod,
    health: trackingHealth(tl, cur, range.from, range.to),
    trackingBeganAt: trackingBegan(input.events, LIVE_TRACKED),
    kpis,
    insights: insights({
      steps: teamSteps,
      bottleneckKey: bn,
      kpis: kpis.map((k) => ({ label: k.label, comparison: k.comparison, higherIsBetter: k.higherIsBetter, n: k.n })),
      margin: post.margin,
    }),
    employees,
    dailyActivity,
    hasEvents: input.events.length > 0,
  };
}

/** Team median for a step (all employees), the reference in the drill-down. */
export const teamMedian = (m: OpsModel, key: StepKey) => summarize(m.teamSteps[key].samples.map((s) => s.seconds)).median;

/** "Tracking began on {date}" text (New York date), or null. */
export const trackingBeganText = (atMs: number | null) =>
  atMs === null ? null : `Tracking began on ${new Intl.DateTimeFormat("en-US", { timeZone: OPS_CONFIG.timeZone, month: "short", day: "numeric", year: "numeric" }).format(new Date(atMs))}`;

export const backlogLabel = (key: string) => BACKLOG_STAGES.find((s) => s.key === key)?.label ?? key;
export { dayKey };
