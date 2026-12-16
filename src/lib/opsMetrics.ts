/**
 * Ops Metrics: pure calculations (no I/O, no UI). Input is the ops_events rows
 * for a range plus order and production facts; output is the numbers the page
 * shows. Attribution rule: a step or stat belongs to the actor of the event
 * that closes it; with employees selected only their events count. Numbers
 * that cannot be attributed (backlog, waits before picking, aging) are
 * company-wide and say so.
 */
import { OPS_CONFIG, type OpsConfig } from "@/lib/opsMetricsConfig";

// --- Types -----------------------------------------------------------------
export type OpsEventType =
  | "order_opened" | "order_picked" | "address_verified" | "address_edited" | "label_generated" | "label_printed"
  | "label_voided" | "order_flagged" | "order_unflagged" | "order_staged" | "order_shipped" | "production_created"
  | "production_status_changed" | "production_produced" | "batch_created" | "receiving_logged" | "inventory_counted";

export type OpsEvent = {
  id: string;
  type: OpsEventType;
  subjectType: "order" | "production" | "batch" | "receiving" | "count";
  subjectId: string;
  actorId: string | null;
  /** Epoch milliseconds. */
  at: number;
  source: "live" | "backfill";
  meta: Record<string, unknown> | null;
};

export type OrderFacts = {
  orderId: string;
  orderName: string | null;
  placedAt: number | null;
  lines: number;
  units: number;
  shippingCharged: number | null;
};

export type OpenOrder = { orderId: string; orderName: string | null; status: string; isFlagged: boolean; placedAt: number | null };

export type ProductionFacts = {
  productionId: string;
  business: string | null;
  status: string | null;
  createdAt: number | null;
  completedAt: number | null;
  plannedDate: string | null;
  plannedQty: number | null;
  actualQty: number | null;
};

export type Stats = { n: number; mean: number | null; median: number | null; p90: number | null; min: number | null; max: number | null };
export type Sample = { orderId: string; seconds: number; actorId: string | null; at: number };
export type StepResult = Stats & { key: StepKey; excluded: number; samples: Sample[]; excludedSamples: Sample[]; lowSample: boolean };
export type Comparison = { current: number | null; previous: number | null; pctChange: number | null };

// --- Basics ------------------------------------------------------------------
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : null);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

/** Linear-interpolated percentile (p in 0..1) of sorted values. */
export function percentile(sorted: number[], p: number): number | null {
  if (!sorted.length) return null;
  if (sorted.length === 1) return sorted[0];
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

export function summarize(values: number[]): Stats {
  if (!values.length) return { n: 0, mean: null, median: null, p90: null, min: null, max: null };
  const s = [...values].sort((a, b) => a - b);
  return {
    n: s.length,
    mean: s.reduce((a, b) => a + b, 0) / s.length,
    median: percentile(s, 0.5),
    p90: percentile(s, 0.9),
    min: s[0],
    max: s[s.length - 1],
  };
}

export const isLowSample = (n: number, cfg: Pick<OpsConfig, "lowSample"> = OPS_CONFIG) => n < cfg.lowSample;

/** Whole seconds, or m:ss above 120 seconds. */
export function formatSeconds(s: number | null | undefined): string {
  if (s === null || s === undefined || !Number.isFinite(s)) return "No data yet";
  const whole = Math.round(s);
  if (whole <= 120) return `${whole}s`;
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const sec = whole % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}` : `${m}:${String(sec).padStart(2, "0")}`;
}

/** Percent change vs the previous period; null when either side has no data or the base is 0. */
export function compare(current: number | null, previous: number | null): Comparison {
  const pct = current === null || previous === null || previous === 0 ? null : (current - previous) / Math.abs(previous);
  return { current, previous, pctChange: pct };
}

// --- Dates (America/New_York) ----------------------------------------------
const dayFmt = new Map<string, Intl.DateTimeFormat>();
const partsFmt = new Map<string, Intl.DateTimeFormat>();
function fmt(tz: string) {
  if (!dayFmt.has(tz)) dayFmt.set(tz, new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }));
  return dayFmt.get(tz)!;
}
function parts(tz: string) {
  if (!partsFmt.has(tz))
    partsFmt.set(tz, new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", weekday: "short", hour: "2-digit", year: "numeric", month: "2-digit", day: "2-digit", minute: "2-digit", second: "2-digit" }));
  return partsFmt.get(tz)!;
}
/** "YYYY-MM-DD" of an instant in the time zone. */
export const dayKey = (ms: number, tz: string = OPS_CONFIG.timeZone) => fmt(tz).format(new Date(ms));
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
/** Weekday (0 = Sunday) and hour (0-23) of an instant in the time zone. */
export function weekdayHour(ms: number, tz: string = OPS_CONFIG.timeZone): { weekday: number; hour: number } {
  const p = Object.fromEntries(parts(tz).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { weekday: WEEKDAYS.indexOf(p.weekday), hour: Number(p.hour) % 24 };
}
/** Offset (ms) of the time zone at an instant: local wall time minus UTC. */
function tzOffset(ms: number, tz: string) {
  const p = Object.fromEntries(parts(tz).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  const asUtc = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour) % 24, Number(p.minute), Number(p.second));
  return asUtc - (ms - (ms % 1000));
}
/** The instant a local day starts (midnight) in the time zone. */
export function dayStart(day: string, tz: string = OPS_CONFIG.timeZone): number {
  const [y, m, d] = day.split("-").map(Number);
  const guess = Date.UTC(y, m - 1, d);
  let t = guess - tzOffset(guess, tz);
  t = guess - tzOffset(t, tz); // settle across a DST change
  return t;
}
export const addDays = (day: string, n: number) => {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
};
const dowOf = (day: string) => new Date(`${day}T12:00:00Z`).getUTCDay();
export const isWeekend = (day: string) => dowOf(day) === 0 || dowOf(day) === 6;
/** Days from `from` to `to` inclusive. */
export function daysBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to && out.length < 400; d = addDays(d, 1)) out.push(d);
  return out;
}

/** The last moment to ship on time: end of the Nth business day after the order's day (weekends skipped). */
export function onTimeDeadline(placedAt: number, businessDays: number = OPS_CONFIG.onTimeBusinessDays, tz: string = OPS_CONFIG.timeZone): number {
  let day = dayKey(placedAt, tz);
  while (isWeekend(day)) day = addDays(day, 1); // a weekend order starts on Monday
  let left = businessDays;
  while (left > 0) {
    day = addDays(day, 1);
    if (!isWeekend(day)) left -= 1;
  }
  return dayStart(addDays(day, 1), tz) - 1;
}

export type AgeBucket = "under_1" | "1_2" | "2_3" | "over_3";
export const AGE_BUCKETS: Array<{ key: AgeBucket; label: string }> = [
  { key: "under_1", label: "Under 1 day" },
  { key: "1_2", label: "1 to 2 days" },
  { key: "2_3", label: "2 to 3 days" },
  { key: "over_3", label: "Over 3 days" },
];
export function ageBucket(placedAt: number, now: number): AgeBucket {
  const days = (now - placedAt) / 86_400_000;
  return days < 1 ? "under_1" : days < 2 ? "1_2" : days < 3 ? "2_3" : "over_3";
}

// --- Order timelines -----------------------------------------------------------
export type Milestone = { at: number; actorId: string | null };
export type Timeline = {
  orderId: string;
  placedAt: number | null;
  picked: Milestone | null;
  opened: Milestone | null;
  verified: Milestone | null;
  generated: Milestone | null;
  printed: Milestone | null;
  shipped: Milestone | null;
  voids: number;
  replacements: number;
  flags: number;
  addressEdits: number;
  touches: number;
  pickedLines: number | null;
  pickedUnits: number | null;
};

const TYPE_ORDER: Record<string, number> = {
  order_picked: 1, order_staged: 2, order_opened: 3, address_edited: 4, address_verified: 5, order_flagged: 6, order_unflagged: 7,
  label_voided: 8, label_generated: 9, label_printed: 10, order_shipped: 11,
};
const byTime = (a: OpsEvent, b: OpsEvent) => a.at - b.at || (TYPE_ORDER[a.type] ?? 50) - (TYPE_ORDER[b.type] ?? 50);

/**
 * Milestones per order: the first occurrence of each, except the label steps,
 * which restart after the last void (a replacement label). Missing events give
 * a missing milestone, never a wrong one; duplicates and order are tolerated.
 */
export function buildTimelines(events: OpsEvent[], facts: Map<string, OrderFacts> = new Map()): Map<string, Timeline> {
  const byOrder = new Map<string, OpsEvent[]>();
  for (const e of events) {
    if (e.subjectType !== "order") continue;
    const list = byOrder.get(e.subjectId) ?? [];
    list.push(e);
    byOrder.set(e.subjectId, list);
  }
  const out = new Map<string, Timeline>();
  for (const [orderId, list] of byOrder) {
    list.sort(byTime);
    const first = (type: OpsEventType, after = -Infinity): Milestone | null => {
      const e = list.find((x) => x.type === type && x.at > after);
      return e ? { at: e.at, actorId: e.actorId } : null;
    };
    const voids = list.filter((e) => e.type === "label_voided");
    const lastVoid = voids.length ? voids[voids.length - 1].at : -Infinity;
    const picked = list.find((e) => e.type === "order_picked");
    out.set(orderId, {
      orderId,
      placedAt: facts.get(orderId)?.placedAt ?? null,
      picked: picked ? { at: picked.at, actorId: picked.actorId } : null,
      opened: first("order_opened"),
      verified: first("address_verified"),
      generated: first("label_generated", lastVoid),
      printed: first("label_printed", lastVoid),
      shipped: first("order_shipped"),
      voids: voids.length,
      replacements: list.filter((e) => e.type === "label_generated" && e.meta?.replacement === true).length,
      flags: list.filter((e) => e.type === "order_flagged").length,
      addressEdits: list.filter((e) => e.type === "address_edited").length,
      touches: list.filter((e) => e.type === "order_opened").length,
      pickedLines: picked ? num(picked.meta?.lines) : null,
      pickedUnits: picked ? num(picked.meta?.units) : null,
    });
  }
  // Orders known only from their facts (placed, nothing done yet).
  for (const [orderId, f] of facts) {
    if (!out.has(orderId))
      out.set(orderId, { orderId, placedAt: f.placedAt, picked: null, opened: null, verified: null, generated: null, printed: null, shipped: null, voids: 0, replacements: 0, flags: 0, addressEdits: 0, touches: 0, pickedLines: null, pickedUnits: null });
  }
  return out;
}

// --- Steps and waits -------------------------------------------------------------
export type StepKey =
  | "opened_to_verified" | "verified_to_generated" | "generated_to_printed" | "printed_to_shipped" | "generated_to_shipped" | "opened_to_shipped"
  | "placed_to_picked" | "picked_to_opened" | "placed_to_shipped";

type Point = keyof Pick<Timeline, "picked" | "opened" | "verified" | "generated" | "printed" | "shipped"> | "placed";
export const STEPS: Array<{ key: StepKey; label: string; from: Point; to: Point; handsOn: boolean; companyWide: boolean; definition: string }> = [
  { key: "opened_to_verified", label: "Opened to Address verified", from: "opened", to: "verified", handsOn: true, companyWide: false, definition: "From first opening the order to checking the address on Google Maps." },
  { key: "verified_to_generated", label: "Address verified to Label generated", from: "verified", to: "generated", handsOn: true, companyWide: false, definition: "From the address check to buying the label (choosing the package and service)." },
  { key: "generated_to_printed", label: "Label generated to Label printed", from: "generated", to: "printed", handsOn: true, companyWide: false, definition: "From buying the label to pressing Print. A replacement label restarts this step." },
  { key: "printed_to_shipped", label: "Printed to Shipped", from: "printed", to: "shipped", handsOn: true, companyWide: false, definition: "Printed to Shipped includes packing the box." },
  { key: "generated_to_shipped", label: "Label generated to Shipped", from: "generated", to: "shipped", handsOn: true, companyWide: false, definition: "From buying the label to Mark Fulfilled (printing and packing)." },
  { key: "opened_to_shipped", label: "Opened to Shipped (hands-on total)", from: "opened", to: "shipped", handsOn: true, companyWide: false, definition: "Hands-on total: from first opening the order to Mark Fulfilled." },
  { key: "placed_to_picked", label: "Placed to Picked", from: "placed", to: "picked", handsOn: false, companyWide: true, definition: "Wait from the customer's order to the pick (includes nights and weekends)." },
  { key: "picked_to_opened", label: "Picked to Opened (waiting for a shipper)", from: "picked", to: "opened", handsOn: false, companyWide: true, definition: "Wait from the pick until someone opens the order to ship it." },
  { key: "placed_to_shipped", label: "Placed to Shipped (cycle time)", from: "placed", to: "shipped", handsOn: false, companyWide: true, definition: "The whole cycle, from the customer's order to Mark Fulfilled." },
];

const pointOf = (t: Timeline, p: Point): Milestone | null => (p === "placed" ? (t.placedAt === null ? null : { at: t.placedAt, actorId: null }) : t[p]);

/**
 * Seconds for each step. Hands-on steps above the cap are excluded (counted).
 * Steps belong to the closing event's actor: with a selection only theirs
 * count. Company-wide waits ignore the selection. Only steps that close inside
 * [from, to) are included.
 */
export function stepDurations(
  timelines: Iterable<Timeline>,
  opts: { selected?: ReadonlySet<string> | null; from?: number; to?: number; cfg?: Pick<OpsConfig, "stepCapSeconds" | "lowSample"> } = {},
): Record<StepKey, StepResult> {
  const cfg = opts.cfg ?? OPS_CONFIG;
  const out = {} as Record<StepKey, StepResult>;
  const list = [...timelines];
  for (const step of STEPS) {
    const samples: Sample[] = [];
    const excluded: Sample[] = [];
    for (const t of list) {
      const a = pointOf(t, step.from);
      const b = pointOf(t, step.to);
      if (!a || !b || b.at < a.at) continue;
      if (opts.from !== undefined && b.at < opts.from) continue;
      if (opts.to !== undefined && b.at >= opts.to) continue;
      if (!step.companyWide && opts.selected && (!b.actorId || !opts.selected.has(b.actorId))) continue;
      const s: Sample = { orderId: t.orderId, seconds: (b.at - a.at) / 1000, actorId: b.actorId, at: b.at };
      if (step.handsOn && s.seconds > cfg.stepCapSeconds) excluded.push(s);
      else samples.push(s);
    }
    const st = summarize(samples.map((s) => s.seconds));
    out[step.key] = { ...st, key: step.key, excluded: excluded.length, samples, excludedSamples: excluded, lowSample: isLowSample(st.n, cfg) };
  }
  return out;
}

/** The stage wait with the largest median (bottleneck); null without data. */
export function bottleneck(steps: Record<StepKey, StepResult>): StepKey | null {
  const stages: StepKey[] = ["placed_to_picked", "picked_to_opened", "opened_to_shipped"];
  let best: StepKey | null = null;
  for (const k of stages) {
    const m = steps[k].median;
    if (m === null) continue;
    if (best === null || m > (steps[best].median ?? -1)) best = k;
  }
  return best;
}

// --- Sessions, active time, rates ---------------------------------------------
export type ActiveTime = { actorId: string; sessions: number; activeSeconds: number };

export function activeTime(events: OpsEvent[], cfg: Pick<OpsConfig, "idleGapSeconds" | "finalActionSeconds"> = OPS_CONFIG): Map<string, ActiveTime> {
  const byActor = new Map<string, number[]>();
  for (const e of events) {
    if (!e.actorId || e.source === "backfill") continue;
    const l = byActor.get(e.actorId) ?? [];
    l.push(e.at);
    byActor.set(e.actorId, l);
  }
  const out = new Map<string, ActiveTime>();
  for (const [actorId, times] of byActor) {
    times.sort((a, b) => a - b);
    let sessions = 0;
    let active = 0;
    let start = times[0];
    let last = times[0];
    for (let i = 1; i <= times.length; i++) {
      const t = times[i];
      if (i === times.length || (t - last) / 1000 > cfg.idleGapSeconds) {
        sessions += 1;
        active += (last - start) / 1000 + cfg.finalActionSeconds;
        start = t;
      }
      last = t;
    }
    out.set(actorId, { actorId, sessions, activeSeconds: active });
  }
  return out;
}

export type Rate = { count: number; activeHours: number; perHour: number | null; lowSample: boolean };
export const rate = (count: number, activeSeconds: number, cfg: Pick<OpsConfig, "lowSample"> = OPS_CONFIG): Rate => {
  const hours = activeSeconds / 3600;
  return { count, activeHours: hours, perHour: hours > 0 ? count / hours : null, lowSample: isLowSample(count, cfg) };
};

export type Throughput = { picked: Rate; lines: Rate; units: Rate; shipped: Rate; produced: Rate; activeSeconds: number };

/** Rates per active hour for a set of people (null = everyone with activity). */
export function throughput(events: OpsEvent[], selected: ReadonlySet<string> | null, cfg: OpsConfig = OPS_CONFIG): Throughput {
  const mine = events.filter((e) => e.actorId && (!selected || selected.has(e.actorId)));
  const at = activeTime(mine, cfg);
  const activeSeconds = [...at.values()].reduce((n, a) => n + a.activeSeconds, 0);
  const picks = mine.filter((e) => e.type === "order_picked");
  const sum = (key: string) => picks.reduce((n, e) => n + (num(e.meta?.[key]) ?? 0), 0);
  return {
    picked: rate(picks.length, activeSeconds, cfg),
    lines: rate(sum("lines"), activeSeconds, cfg),
    units: rate(sum("units"), activeSeconds, cfg),
    shipped: rate(mine.filter((e) => e.type === "order_shipped").length, activeSeconds, cfg),
    produced: rate(mine.filter((e) => e.type === "production_produced").length, activeSeconds, cfg),
    activeSeconds,
  };
}

/** "About {h} hours of work at this pace", withheld (null) when the pace has a low sample. */
export function capacityHours(backlog: number, shipsPerHour: Rate, cfg: Pick<OpsConfig, "lowSample"> = OPS_CONFIG): number | null {
  if (shipsPerHour.perHour === null || shipsPerHour.perHour <= 0 || shipsPerHour.count < cfg.lowSample) return null;
  return backlog / shipsPerHour.perHour;
}

// --- Quality ---------------------------------------------------------------------
const inSel = (e: OpsEvent, selected: ReadonlySet<string> | null) => !selected || (!!e.actorId && selected.has(e.actorId));
const distinct = (events: OpsEvent[], type: OpsEventType) => new Set(events.filter((e) => e.type === type).map((e) => e.subjectId));
const ratio = (a: number, b: number) => (b > 0 ? a / b : null);

export type Quality = {
  shippedOrders: number;
  flaggedOrders: number;
  flagRate: number | null;
  flagsByReason: Record<string, number>;
  outOfStockFlags: number;
  addressEdits: number;
  addressEditsPer100: number | null;
  labels: number;
  voids: number;
  voidRate: number | null;
  replacements: number;
};

export function quality(events: OpsEvent[], selected: ReadonlySet<string> | null): Quality {
  const ev = events.filter((e) => inSel(e, selected));
  const shipped = distinct(ev, "order_shipped").size;
  // Automatic out-of-stock flags have no person: they count only company-wide.
  const flags = ev.filter((e) => e.type === "order_flagged");
  const byReason: Record<string, number> = {};
  for (const f of flags) {
    const r = str(f.meta?.reason_code) ?? "unknown";
    byReason[r] = (byReason[r] ?? 0) + 1;
  }
  const labels = ev.filter((e) => e.type === "label_generated").length;
  const voids = ev.filter((e) => e.type === "label_voided").length;
  const edits = ev.filter((e) => e.type === "address_edited").length;
  const flagged = distinct(ev, "order_flagged").size;
  return {
    shippedOrders: shipped,
    flaggedOrders: flagged,
    flagRate: ratio(flagged, shipped),
    flagsByReason: byReason,
    outOfStockFlags: byReason.out_of_stock ?? 0,
    addressEdits: edits,
    addressEditsPer100: shipped > 0 ? (edits / shipped) * 100 : null,
    labels,
    voids,
    voidRate: ratio(voids, labels),
    replacements: ev.filter((e) => e.type === "label_generated" && e.meta?.replacement === true).length,
  };
}

export type Touches = { orders: number; average: number | null; threePlus: number; threePlusPct: number | null; reasons: { flag: number; addressEdit: number; void: number }; orderIds: string[] };

/** Opens per shipped order (already de-duplicated per 30 minutes by the database). */
export function touchesPerOrder(timelines: Iterable<Timeline>, from: number, to: number): Touches {
  const shipped = [...timelines].filter((t) => t.shipped && t.shipped.at >= from && t.shipped.at < to && t.touches > 0);
  const many = shipped.filter((t) => t.touches >= 3);
  return {
    orders: shipped.length,
    average: shipped.length ? shipped.reduce((n, t) => n + t.touches, 0) / shipped.length : null,
    threePlus: many.length,
    threePlusPct: ratio(many.length, shipped.length),
    reasons: { flag: many.filter((t) => t.flags > 0).length, addressEdit: many.filter((t) => t.addressEdits > 0).length, void: many.filter((t) => t.voids > 0).length },
    orderIds: many.map((t) => t.orderId),
  };
}

// --- Packaging and postage ---------------------------------------------------------
type Group = { labels: number; spend: number; costCount: number; average: number | null };
export type Postage = {
  labelsWithPackages: number;
  packageOverrides: number;
  packageOverrideRate: number | null;
  labelsWithCheapest: number;
  nonCheapest: number;
  nonCheapestRate: number | null;
  extraCost: number;
  byActor: Record<string, { labels: number; packageOverrides: number; withPackages: number; nonCheapest: number; withCheapest: number; extraCost: number }>;
  byService: Record<string, Group & { nonCheapest: number; extraCost: number; margin: number | null; marginCount: number }>;
  spend: number;
  averageCost: number | null;
  margin: { total: number | null; average: number | null; n: number };
};

export function postage(events: OpsEvent[], selected: ReadonlySet<string> | null, facts: Map<string, OrderFacts> = new Map()): Postage {
  const labels = events.filter((e) => e.type === "label_generated" && inSel(e, selected));
  const out: Postage = {
    labelsWithPackages: 0, packageOverrides: 0, packageOverrideRate: null, labelsWithCheapest: 0, nonCheapest: 0, nonCheapestRate: null,
    extraCost: 0, byActor: {}, byService: {}, spend: 0, averageCost: null, margin: { total: null, average: null, n: 0 },
  };
  let costN = 0;
  let marginSum = 0;
  for (const e of labels) {
    const actor = e.actorId ?? "system";
    const a = (out.byActor[actor] ??= { labels: 0, packageOverrides: 0, withPackages: 0, nonCheapest: 0, withCheapest: 0, extraCost: 0 });
    a.labels += 1;
    const svcKey = `${str(e.meta?.carrier) ?? "Unknown"} ${str(e.meta?.service) ?? ""}`.trim();
    const g = (out.byService[svcKey] ??= { labels: 0, spend: 0, costCount: 0, average: null, nonCheapest: 0, extraCost: 0, margin: null, marginCount: 0 });
    g.labels += 1;
    const suggested = str(e.meta?.suggested_package);
    const chosen = str(e.meta?.chosen_package);
    if (suggested && chosen) {
      out.labelsWithPackages += 1;
      a.withPackages += 1;
      if (suggested !== chosen) {
        out.packageOverrides += 1;
        a.packageOverrides += 1;
      }
    }
    const cost = num(e.meta?.label_cost);
    const cheapest = num(e.meta?.cheapest_rate);
    if (cost !== null) {
      out.spend += cost;
      costN += 1;
      g.spend += cost;
      g.costCount += 1;
      const charged = num(e.meta?.shipping_charged) ?? facts.get(e.subjectId)?.shippingCharged ?? null;
      if (charged !== null) {
        marginSum += charged - cost;
        out.margin.n += 1;
        g.margin = (g.margin ?? 0) + (charged - cost);
        g.marginCount += 1;
      }
    }
    if (cost !== null && cheapest !== null) {
      out.labelsWithCheapest += 1;
      a.withCheapest += 1;
      if (cost > cheapest + 0.005) {
        out.nonCheapest += 1;
        a.nonCheapest += 1;
        g.nonCheapest += 1;
        out.extraCost += cost - cheapest;
        a.extraCost += cost - cheapest;
        g.extraCost += cost - cheapest;
      }
    }
  }
  for (const g of Object.values(out.byService)) g.average = g.costCount ? g.spend / g.costCount : null;
  out.packageOverrideRate = ratio(out.packageOverrides, out.labelsWithPackages);
  out.nonCheapestRate = ratio(out.nonCheapest, out.labelsWithCheapest);
  out.averageCost = costN ? out.spend / costN : null;
  if (out.margin.n) out.margin = { total: marginSum, average: marginSum / out.margin.n, n: out.margin.n };
  return out;
}

// --- On time and aging ---------------------------------------------------------------
export type OnTime = { shipped: number; onTime: number; rate: number | null; late: Array<{ orderId: string; at: number }> };

/** Company-wide: shipped orders in range whose placed time is known. */
export function onTimeShipping(timelines: Iterable<Timeline>, from: number, to: number, cfg: Pick<OpsConfig, "onTimeBusinessDays" | "timeZone"> = OPS_CONFIG): OnTime {
  let shipped = 0;
  let ok = 0;
  const late: OnTime["late"] = [];
  for (const t of timelines) {
    if (!t.shipped || t.placedAt === null || t.shipped.at < from || t.shipped.at >= to) continue;
    shipped += 1;
    if (t.shipped.at <= onTimeDeadline(t.placedAt, cfg.onTimeBusinessDays, cfg.timeZone)) ok += 1;
    else late.push({ orderId: t.orderId, at: t.shipped.at });
  }
  return { shipped, onTime: ok, rate: ratio(ok, shipped), late };
}

export type Aging = { buckets: Record<AgeBucket, number>; oldest: { orderId: string; orderName: string | null; ageDays: number } | null; open: number };

export function aging(open: OpenOrder[], now: number): Aging {
  const buckets: Record<AgeBucket, number> = { under_1: 0, "1_2": 0, "2_3": 0, over_3: 0 };
  let oldest: Aging["oldest"] = null;
  for (const o of open) {
    if (o.placedAt === null) continue;
    buckets[ageBucket(o.placedAt, now)] += 1;
    const age = (now - o.placedAt) / 86_400_000;
    if (!oldest || age > oldest.ageDays) oldest = { orderId: o.orderId, orderName: o.orderName, ageDays: age };
  }
  return { buckets, oldest, open: open.length };
}

// --- Backlog by day ------------------------------------------------------------------
export type BacklogStage = "waiting_to_pick" | "picked" | "label_generated" | "label_printed";
export const BACKLOG_STAGES: Array<{ key: BacklogStage; label: string }> = [
  { key: "waiting_to_pick", label: "Waiting to pick" },
  { key: "picked", label: "Picked, no label" },
  { key: "label_generated", label: "Label bought, not printed" },
  { key: "label_printed", label: "Printed, not shipped" },
];
export type BacklogDay = { day: string } & Record<BacklogStage, number> & { total: number };

/** Open orders per stage at the end of each day (company-wide), derived from events and placed times. */
export function backlogByDay(timelines: Iterable<Timeline>, days: string[], tz: string = OPS_CONFIG.timeZone): BacklogDay[] {
  const list = [...timelines];
  return days.map((day) => {
    const end = dayStart(addDays(day, 1), tz);
    const row = { day, waiting_to_pick: 0, picked: 0, label_generated: 0, label_printed: 0, total: 0 } as BacklogDay;
    for (const t of list) {
      const placed = t.placedAt ?? t.picked?.at ?? null;
      if (placed === null || placed >= end) continue;
      if (t.shipped && t.shipped.at < end) continue;
      const before = (m: Milestone | null) => !!m && m.at < end;
      const stage: BacklogStage = before(t.printed) ? "label_printed" : before(t.generated) ? "label_generated" : before(t.picked) ? "picked" : "waiting_to_pick";
      row[stage] += 1;
      row.total += 1;
    }
    return row;
  });
}

/** Orders shipped per day (by the closing actor when people are selected). */
export function shippedByDay(events: OpsEvent[], days: string[], selected: ReadonlySet<string> | null, tz: string = OPS_CONFIG.timeZone) {
  const counts = new Map(days.map((d) => [d, 0]));
  for (const e of events) {
    if (e.type !== "order_shipped" || !inSel(e, selected)) continue;
    const d = dayKey(e.at, tz);
    if (counts.has(d)) counts.set(d, counts.get(d)! + 1);
  }
  return days.map((d) => ({ day: d, shipped: counts.get(d) ?? 0 }));
}

/** 7 × 24 counts (weekday 0 = Sunday). */
export function weekdayHourGrid(times: number[], tz: string = OPS_CONFIG.timeZone): number[][] {
  const grid = Array.from({ length: 7 }, () => Array(24).fill(0) as number[]);
  for (const t of times) {
    const { weekday, hour } = weekdayHour(t, tz);
    if (weekday >= 0) grid[weekday][hour] += 1;
  }
  return grid;
}

// --- Production ------------------------------------------------------------------------
export type ProductionMetrics = {
  created: number;
  produced: number;
  createdBy: Record<string, number>;
  producedBy: Record<string, number>;
  cycle: Stats & { lowSample: boolean };
  timeInStatus: Record<string, Stats>;
  onTime: { judged: number; onTime: number; rate: number | null };
  variance: { judged: number; average: number | null; plannedTotal: number; actualTotal: number };
  batches: number;
  unitsProduced: number;
  unitsByProduct: Record<string, number>;
  receivingBy: Record<string, number>;
  countsBy: Record<string, number>;
};

export function productionMetrics(
  events: OpsEvent[],
  selected: ReadonlySet<string> | null,
  facts: Map<string, ProductionFacts> = new Map(),
  opts: { business?: "all" | "BotanIQals" | "MiniLeaf"; tz?: string; cfg?: Pick<OpsConfig, "lowSample"> } = {},
): ProductionMetrics {
  const business = opts.business ?? "all";
  const tz = opts.tz ?? OPS_CONFIG.timeZone;
  const bizOf = (e: OpsEvent) => str(e.meta?.business) ?? facts.get(e.subjectId)?.business ?? null;
  const okBiz = (e: OpsEvent) => business === "all" || (e.subjectType === "production" ? (bizOf(e) ?? "").toLowerCase() === business.toLowerCase() : business === "BotanIQals");
  const prodEvents = events.filter((e) => e.subjectType === "production" || e.subjectType === "batch");
  const mine = prodEvents.filter((e) => okBiz(e) && inSel(e, selected));
  const tally = (list: OpsEvent[]) => {
    const r: Record<string, number> = {};
    for (const e of list) r[e.actorId ?? "system"] = (r[e.actorId ?? "system"] ?? 0) + 1;
    return r;
  };
  const created = mine.filter((e) => e.type === "production_created");
  const produced = mine.filter((e) => e.type === "production_produced");
  // Cycle time: the producer owns it (closing event); created time from the event or the production's own record.
  const allCreated = new Map<string, number>();
  for (const e of prodEvents) if (e.type === "production_created") allCreated.set(e.subjectId, Math.min(allCreated.get(e.subjectId) ?? Infinity, e.at));
  const cycleSecs: number[] = [];
  let judged = 0;
  let onTime = 0;
  const variances: number[] = [];
  let plannedTotal = 0;
  let actualTotal = 0;
  for (const p of produced) {
    const f = facts.get(p.subjectId);
    const start = allCreated.get(p.subjectId) ?? f?.createdAt ?? null;
    if (start !== null && p.at >= start) cycleSecs.push((p.at - start) / 1000);
    const planned = str(p.meta?.planned_date) ?? f?.plannedDate ?? null;
    if (planned) {
      judged += 1;
      if (dayKey(p.at, tz) <= planned) onTime += 1;
    }
    const pq = num(p.meta?.planned_qty) ?? f?.plannedQty ?? null;
    const aq = num(p.meta?.actual_qty) ?? f?.actualQty ?? null;
    if (pq !== null && aq !== null && pq > 0) {
      variances.push((aq - pq) / pq);
      plannedTotal += pq;
      actualTotal += aq;
    }
  }
  // Time in each status: from one change (or creation) to the next.
  const bySubject = new Map<string, OpsEvent[]>();
  for (const e of prodEvents) {
    if (e.subjectType !== "production" || !okBiz(e)) continue;
    if (e.type !== "production_created" && e.type !== "production_status_changed" && e.type !== "production_produced") continue;
    const l = bySubject.get(e.subjectId) ?? [];
    l.push(e);
    bySubject.set(e.subjectId, l);
  }
  const inStatus: Record<string, number[]> = {};
  for (const list of bySubject.values()) {
    list.sort((a, b) => a.at - b.at);
    for (let i = 0; i < list.length - 1; i++) {
      if (list[i].type === "production_produced") break;
      const status = str(list[i].meta?.to_status) ?? "unknown";
      if (status === "completed") continue;
      (inStatus[status] ??= []).push((list[i + 1].at - list[i].at) / 1000);
    }
  }
  const batches = mine.filter((e) => e.type === "batch_created");
  const unitsByProduct: Record<string, number> = {};
  for (const b of batches) {
    const pid = str(b.meta?.product_id) ?? "unknown";
    unitsByProduct[pid] = (unitsByProduct[pid] ?? 0) + (num(b.meta?.actual_qty) ?? 0);
  }
  const cycle = summarize(cycleSecs);
  return {
    created: created.length,
    produced: produced.length,
    createdBy: tally(created),
    producedBy: tally(produced),
    cycle: { ...cycle, lowSample: isLowSample(cycle.n, opts.cfg ?? OPS_CONFIG) },
    timeInStatus: Object.fromEntries(Object.entries(inStatus).map(([k, v]) => [k, summarize(v)])),
    onTime: { judged, onTime, rate: ratio(onTime, judged) },
    variance: { judged: variances.length, average: variances.length ? variances.reduce((a, b) => a + b, 0) / variances.length : null, plannedTotal, actualTotal },
    batches: batches.length,
    unitsProduced: Object.values(unitsByProduct).reduce((a, b) => a + b, 0),
    unitsByProduct,
    receivingBy: tally(events.filter((e) => e.type === "receiving_logged" && inSel(e, selected))),
    countsBy: tally(events.filter((e) => e.type === "inventory_counted" && inSel(e, selected))),
  };
}

// --- Tracking health -----------------------------------------------------------------
export type TrackingHealth = {
  shipped: number;
  complete: number;
  completeRate: number | null;
  missingOpened: number;
  missingPrinted: number;
  noActor: number;
  incomplete: Array<{ orderId: string; missing: string[] }>;
};

const FULFILLMENT_TYPES = new Set<OpsEventType>(["order_opened", "order_picked", "address_verified", "address_edited", "label_generated", "label_printed", "label_voided", "order_staged", "order_shipped", "order_unflagged"]);

export function trackingHealth(timelines: Iterable<Timeline>, events: OpsEvent[], from: number, to: number): TrackingHealth {
  const shipped = [...timelines].filter((t) => t.shipped && t.shipped.at >= from && t.shipped.at < to);
  const incomplete: TrackingHealth["incomplete"] = [];
  for (const t of shipped) {
    const missing = (["opened", "verified", "generated", "printed"] as const).filter((k) => !t[k]);
    if (missing.length) incomplete.push({ orderId: t.orderId, missing: [...missing] });
  }
  return {
    shipped: shipped.length,
    complete: shipped.length - incomplete.length,
    completeRate: ratio(shipped.length - incomplete.length, shipped.length),
    missingOpened: shipped.filter((t) => !t.opened).length,
    missingPrinted: shipped.filter((t) => !t.printed).length,
    // Automatic out-of-stock flags are system actions by design and are not counted here.
    noActor: events.filter((e) => FULFILLMENT_TYPES.has(e.type) && !e.actorId && e.at >= from && e.at < to).length,
    incomplete,
  };
}

/** The first live event (when tracking began), or null. */
export function trackingBegan(events: OpsEvent[], types?: ReadonlySet<OpsEventType>): number | null {
  let min: number | null = null;
  for (const e of events) if (e.source === "live" && (!types || types.has(e.type)) && (min === null || e.at < min)) min = e.at;
  return min;
}

// --- Insights --------------------------------------------------------------------------
export type Insight = { kind: "bottleneck" | "slowest_step" | "worsened" | "negative_margin" | "low_sample"; text: string };

export function insights(input: {
  steps: Record<StepKey, StepResult>;
  bottleneckKey: StepKey | null;
  kpis: Array<{ label: string; comparison: Comparison; higherIsBetter: boolean; n: number }>;
  margin: Postage["margin"];
  cfg?: Pick<OpsConfig, "worsenedInsight" | "lowSample">;
}): Insight[] {
  const cfg = input.cfg ?? OPS_CONFIG;
  const out: Insight[] = [];
  const label = (k: StepKey) => STEPS.find((s) => s.key === k)!.label;
  if (input.bottleneckKey) {
    const s = input.steps[input.bottleneckKey];
    out.push({ kind: "bottleneck", text: `Slowest stage: ${label(input.bottleneckKey)}, median ${formatSeconds(s.median)} (n = ${s.n}).` });
  }
  const hands = STEPS.filter((s) => s.handsOn && s.key !== "opened_to_shipped" && s.key !== "generated_to_shipped").map((s) => input.steps[s.key]).filter((s) => s.median !== null);
  if (hands.length) {
    const slow = hands.reduce((a, b) => ((b.median ?? 0) > (a.median ?? 0) ? b : a));
    out.push({ kind: "slowest_step", text: `Slowest hands-on step: ${label(slow.key)}, median ${formatSeconds(slow.median)} (n = ${slow.n}).` });
  }
  for (const k of input.kpis) {
    const p = k.comparison.pctChange;
    if (p === null) continue;
    const worse = k.higherIsBetter ? -p : p;
    if (worse > cfg.worsenedInsight)
      out.push({ kind: "worsened", text: `${k.label} got worse by ${Math.round(Math.abs(p) * 100)}% versus the previous period (${fmtNum(k.comparison.previous)} to ${fmtNum(k.comparison.current)}).` });
  }
  if (input.margin.total !== null && input.margin.total < 0)
    out.push({ kind: "negative_margin", text: `Shipping margin is negative: ${money(input.margin.total)} over ${input.margin.n} labels.` });
  const low = input.kpis.filter((k) => isLowSample(k.n, cfg) && k.n > 0);
  if (low.length) out.push({ kind: "low_sample", text: `Low sample (under ${cfg.lowSample}): ${low.map((k) => `${k.label} (n = ${k.n})`).join(", ")}.` });
  return out;
}

export const fmtNum = (v: number | null) => (v === null ? "no data" : Math.abs(v) >= 100 || Number.isInteger(v) ? String(Math.round(v)) : v.toFixed(2));
export const money = (v: number | null) => (v === null ? "No data yet" : `${v < 0 ? "-" : ""}$${Math.abs(v).toFixed(2)}`);
export const pct = (v: number | null) => (v === null ? "No data yet" : `${Math.round(v * 1000) / 10}%`);

// --- Rows from the database ------------------------------------------------------------
export function eventFromRow(r: { id: string; event_type: string; subject_type: string; subject_id: string; actor_id: string | null; occurred_at: string; source: string; meta: unknown }): OpsEvent {
  return {
    id: r.id,
    type: r.event_type as OpsEventType,
    subjectType: r.subject_type as OpsEvent["subjectType"],
    subjectId: r.subject_id,
    actorId: r.actor_id,
    at: Date.parse(r.occurred_at),
    source: r.source === "backfill" ? "backfill" : "live",
    meta: r.meta && typeof r.meta === "object" && !Array.isArray(r.meta) ? (r.meta as Record<string, unknown>) : null,
  };
}

/** Events of the chosen people (null = everyone). */
export const forPeople = (events: OpsEvent[], selected: ReadonlySet<string> | null) => (selected ? events.filter((e) => !!e.actorId && selected.has(e.actorId)) : events);
