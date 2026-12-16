// Ops Metrics pure calculations with invented events: timelines (missing,
// duplicate, out-of-order, replacement labels), step durations with
// attribution, the cap, stats edge cases, sessions and rates, comparisons and
// low sample, backlog, bottleneck, employee filtering, on-time and aging,
// capacity, touches, packaging and service overrides, shipping margin,
// tracking health, production cycle time and on-time rate.
import { describe, expect, it } from "vitest";
import {
  activeTime, ageBucket, aging, backlogByDay, bottleneck, buildTimelines, capacityHours, compare, dayKey, dayStart, eventFromRow, formatSeconds,
  insights, isLowSample, onTimeDeadline, onTimeShipping, percentile, postage, productionMetrics, quality, rate, shippedByDay, stepDurations,
  summarize, throughput, touchesPerOrder, trackingBegan, trackingHealth, weekdayHour, weekdayHourGrid,
  type OpsEvent, type OpsEventType, type OrderFacts,
} from "@/lib/opsMetrics";
import { OPS_CONFIG } from "@/lib/opsMetricsConfig";

const A = "acct-a";
const B = "acct-b";
let n = 0;
const T0 = Date.parse("2026-12-07T14:00:00Z"); // Monday 9:00 New York
const at = (min: number, base = T0) => base + min * 60_000;
const ev = (type: OpsEventType, subjectId: string, t: number, actorId: string | null = A, meta: Record<string, unknown> | null = null, source: "live" | "backfill" = "live"): OpsEvent => ({
  id: `e${++n}`,
  type,
  subjectType: type.startsWith("production") ? "production" : type === "batch_created" ? "batch" : type === "receiving_logged" ? "receiving" : type === "inventory_counted" ? "count" : "order",
  subjectId,
  actorId,
  at: t,
  source,
  meta,
});
const facts = (entries: Array<[string, number | null]>) =>
  new Map<string, OrderFacts>(entries.map(([id, placed]) => [id, { orderId: id, orderName: `#${id}`, placedAt: placed, lines: 1, units: 1, shippingCharged: null }]));

/** A full order: opened, verified, label, print, ship at the given minute offsets. */
const fullOrder = (id: string, mins: [number, number, number, number, number], actors: string[] = [A, A, A, A, A]) => [
  ev("order_opened", id, at(mins[0]), actors[0]),
  ev("address_verified", id, at(mins[1]), actors[1]),
  ev("label_generated", id, at(mins[2]), actors[2], { carrier: "USPS", service: "GroundAdvantage", label_cost: 5, cheapest_rate: 5 }),
  ev("label_printed", id, at(mins[3]), actors[3]),
  ev("order_shipped", id, at(mins[4]), actors[4]),
];

describe("stats", () => {
  it("median and p90 for n = 0, 1, 2, odd and even", () => {
    expect(summarize([])).toEqual({ n: 0, mean: null, median: null, p90: null, min: null, max: null });
    expect(summarize([7])).toEqual({ n: 1, mean: 7, median: 7, p90: 7, min: 7, max: 7 });
    expect(summarize([10, 20])).toMatchObject({ n: 2, median: 15, p90: 19, min: 10, max: 20 });
    expect(summarize([3, 1, 2])).toMatchObject({ median: 2, p90: 2.8, mean: 2 });
    expect(summarize([4, 1, 3, 2])).toMatchObject({ median: 2.5 });
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.9)).toBeCloseTo(9.1);
  });
  it("seconds are whole, and m:ss above 120", () => {
    expect(formatSeconds(59.6)).toBe("60s");
    expect(formatSeconds(120)).toBe("120s");
    expect(formatSeconds(125)).toBe("2:05");
    expect(formatSeconds(3725)).toBe("1:02:05");
    expect(formatSeconds(null)).toBe("No data yet");
  });
  it("period comparison handles no data and zero; low sample under 10", () => {
    expect(compare(12, 10).pctChange).toBeCloseTo(0.2);
    expect(compare(5, null).pctChange).toBeNull();
    expect(compare(null, 4).pctChange).toBeNull();
    expect(compare(3, 0).pctChange).toBeNull();
    expect(isLowSample(9)).toBe(true);
    expect(isLowSample(10)).toBe(false);
  });
});

describe("order timelines", () => {
  it("tolerates missing, duplicate and out-of-order events", () => {
    const events = [
      ev("order_shipped", "1", at(20)),
      ev("label_generated", "1", at(5)),
      ev("order_opened", "1", at(0)),
      ev("order_opened", "1", at(15), B), // second touch
      ev("label_generated", "1", at(6)), // duplicate
    ];
    const t = buildTimelines(events).get("1")!;
    expect(t.opened).toEqual({ at: at(0), actorId: A });
    expect(t.verified).toBeNull(); // missing step, never a wrong one
    expect(t.generated!.at).toBe(at(5));
    expect(t.printed).toBeNull();
    expect(t.touches).toBe(2);
    const steps = stepDurations([t]);
    expect(steps.opened_to_verified.n).toBe(0);
    expect(steps.generated_to_printed.n).toBe(0);
    expect(steps.generated_to_shipped.samples[0].seconds).toBe(15 * 60);
  });
  it("a void restarts the label steps for the replacement and is counted", () => {
    const events = [
      ev("order_opened", "2", at(0)),
      ev("address_verified", "2", at(1)),
      ev("label_generated", "2", at(2)),
      ev("label_printed", "2", at(3)),
      ev("label_voided", "2", at(4)),
      ev("label_generated", "2", at(10), B, { replacement: false }),
      ev("label_printed", "2", at(11), B),
      ev("order_shipped", "2", at(15), B),
    ];
    const t = buildTimelines(events).get("2")!;
    expect(t.voids).toBe(1);
    expect(t.generated!.at).toBe(at(10));
    expect(t.printed!.at).toBe(at(11));
    const s = stepDurations([t]);
    expect(s.verified_to_generated.samples[0].seconds).toBe(9 * 60);
    expect(s.generated_to_printed.samples[0]).toMatchObject({ seconds: 60, actorId: B });
  });
});

describe("step durations", () => {
  const events = [
    ...fullOrder("10", [0, 1, 3, 4, 10], [A, A, B, B, A]),
    ...fullOrder("11", [0, 2, 4, 5, 50]), // printed to shipped 45 min: an interruption
  ];
  const facts10 = facts([["10", at(-60)], ["11", at(-120)]]);
  const tls = buildTimelines([...events, ev("order_picked", "10", at(-30), B)], facts10);

  it("every step in seconds, credited to the closing actor", () => {
    const s = stepDurations(tls.values());
    expect(s.opened_to_verified.samples.map((x) => [x.orderId, x.seconds, x.actorId])).toEqual([["10", 60, A], ["11", 120, A]]);
    expect(s.verified_to_generated.samples.find((x) => x.orderId === "10")).toMatchObject({ seconds: 120, actorId: B });
    expect(s.generated_to_printed.samples.find((x) => x.orderId === "10")).toMatchObject({ seconds: 60, actorId: B });
    expect(s.printed_to_shipped.samples.find((x) => x.orderId === "10")).toMatchObject({ seconds: 360, actorId: A });
    expect(s.generated_to_shipped.samples.find((x) => x.orderId === "10")!.seconds).toBe(420);
    expect(s.opened_to_shipped.samples.find((x) => x.orderId === "10")!.seconds).toBe(600);
    expect(s.placed_to_picked.samples).toEqual([{ orderId: "10", seconds: 1800, actorId: B, at: at(-30) }]);
    expect(s.picked_to_opened.samples[0].seconds).toBe(1800);
    expect(s.placed_to_shipped.samples.map((x) => x.seconds).sort((a, b) => a - b)).toEqual([4200, 10200]);
  });
  it("the 30 minute cap excludes interruptions from hands-on steps but counts them; waits are never capped", () => {
    const s = stepDurations(tls.values());
    expect(s.printed_to_shipped.n).toBe(1);
    expect(s.printed_to_shipped.excluded).toBe(1);
    expect(s.printed_to_shipped.excludedSamples[0]).toMatchObject({ orderId: "11", seconds: 2700 });
    expect(s.opened_to_shipped.excluded).toBe(1);
    expect(s.placed_to_shipped.excluded).toBe(0);
    const loose = stepDurations(tls.values(), { cfg: { ...OPS_CONFIG, stepCapSeconds: 3600 } });
    expect(loose.printed_to_shipped.n).toBe(2);
  });
  it("employee filtering keeps only steps the selected people closed; company-wide waits are unfiltered", () => {
    const s = stepDurations(tls.values(), { selected: new Set([B]) });
    expect(s.opened_to_verified.n).toBe(0);
    expect(s.verified_to_generated.n).toBe(1);
    expect(s.printed_to_shipped.n).toBe(0);
    expect(s.placed_to_shipped.n).toBe(2);
  });
  it("only steps that close inside the range count", () => {
    const s = stepDurations(tls.values(), { from: at(5), to: at(60) });
    expect(s.opened_to_verified.n).toBe(0);
    expect(s.printed_to_shipped.n + s.printed_to_shipped.excluded).toBe(2);
  });
  it("bottleneck is the stage wait with the largest median", () => {
    const s = stepDurations(tls.values());
    expect(bottleneck(s)).toBe("placed_to_picked");
    const none = stepDurations([]);
    expect(bottleneck(none)).toBeNull();
  });
});

describe("sessions, active time and rates", () => {
  it("a gap above the idle limit ends a session; active time adds the final action", () => {
    const events = [ev("order_picked", "1", at(0)), ev("order_picked", "2", at(5)), ev("order_picked", "3", at(30)), ev("order_shipped", "1", at(31))];
    const a = activeTime(events).get(A)!;
    expect(a.sessions).toBe(2);
    expect(a.activeSeconds).toBe(5 * 60 + 60 + 60 + 60);
    // Backfilled history does not make sessions.
    expect(activeTime([ev("receiving_logged", "r", at(0), A, null, "backfill")]).size).toBe(0);
  });
  it("orders, lines and units picked and orders shipped per active hour", () => {
    const events = [
      ev("order_picked", "1", at(0), A, { lines: 2, units: 5 }),
      ev("order_picked", "2", at(5), A, { lines: 1, units: 1 }),
      ev("order_shipped", "1", at(9), A),
      ev("order_picked", "9", at(0), B, { lines: 9, units: 9 }),
    ];
    const t = throughput(events, new Set([A]));
    expect(t.activeSeconds).toBe(9 * 60 + 60); // 10 minutes = 1/6 hour
    expect(t.picked.count).toBe(2);
    expect(t.picked.perHour).toBeCloseTo(12);
    expect(t.units.count).toBe(6);
    expect(t.lines.perHour).toBeCloseTo(18);
    expect(t.shipped.perHour).toBeCloseTo(6);
    expect(t.picked.lowSample).toBe(true);
    expect(rate(0, 0).perHour).toBeNull();
  });
  it("capacity: backlog divided by ships per active hour, withheld on a low sample", () => {
    expect(capacityHours(30, rate(12, 7200))).toBeCloseTo(5);
    expect(capacityHours(30, rate(5, 3600))).toBeNull();
    expect(capacityHours(30, rate(0, 0))).toBeNull();
  });
});

describe("quality, touches, packaging and postage", () => {
  const events = [
    ...fullOrder("1", [0, 1, 2, 3, 4]),
    ...fullOrder("2", [0, 1, 2, 3, 4]),
    ev("order_flagged", "2", at(0), A, { reason_code: "manual" }),
    ev("order_flagged", "3", at(0), null, { reason_code: "out_of_stock", system: true }),
    ev("address_edited", "1", at(1), A),
    ev("label_voided", "1", at(5), A),
    ev("label_generated", "1", at(6), A, { replacement: true, carrier: "USPS", service: "Priority", label_cost: 9, cheapest_rate: 5, suggested_package: "Mailer", chosen_package: "Small Box", shipping_charged: 6 }),
    ev("order_opened", "1", at(20), A),
    ev("order_opened", "1", at(60), B),
  ];
  it("flag rate, reasons, out of stock, address edits, voids and replacements", () => {
    const q = quality(events, null);
    expect(q).toMatchObject({ shippedOrders: 2, flaggedOrders: 2, flagRate: 1, outOfStockFlags: 1, addressEdits: 1, addressEditsPer100: 50, labels: 3, voids: 1, replacements: 1 });
    expect(q.flagsByReason).toEqual({ manual: 1, out_of_stock: 1 });
    expect(q.voidRate).toBeCloseTo(1 / 3);
    // Filtered to a person: system flags drop out.
    expect(quality(events, new Set([A])).outOfStockFlags).toBe(0);
  });
  it("touches per order: average, 3 or more, and why", () => {
    const tl = buildTimelines(events);
    const t = touchesPerOrder(tl.values(), at(-10), at(100));
    expect(t.orders).toBe(2);
    expect(t.average).toBe(2);
    expect(t.threePlus).toBe(1);
    expect(t.threePlusPct).toBe(0.5);
    expect(t.reasons).toEqual({ flag: 0, addressEdit: 1, void: 1 });
  });
  it("package overrides, non-cheapest service with the extra cost, spend by service and shipping margin", () => {
    const p = postage(events, null);
    expect(p.packageOverrides).toBe(1);
    expect(p.packageOverrideRate).toBe(1);
    expect(p.nonCheapest).toBe(1);
    expect(p.nonCheapestRate).toBeCloseTo(1 / 3);
    expect(p.extraCost).toBe(4);
    expect(p.byActor[A]).toMatchObject({ labels: 3, nonCheapest: 1, extraCost: 4 });
    expect(p.spend).toBe(19);
    expect(p.averageCost).toBeCloseTo(19 / 3);
    expect(p.byService["USPS Priority"]).toMatchObject({ labels: 1, spend: 9, average: 9, extraCost: 4, margin: -3 });
    expect(p.margin).toEqual({ total: -3, average: -3, n: 1 });
    expect(postage([], null).margin).toEqual({ total: null, average: null, n: 0 });
  });
});

describe("on-time shipping and aging (business days, New York)", () => {
  it("the deadline is the end of the next business day; weekends are skipped", () => {
    const fri = Date.parse("2026-12-11T20:00:00Z"); // Friday 3 pm
    expect(dayKey(onTimeDeadline(fri))).toBe("2026-12-14"); // Monday
    expect(onTimeDeadline(fri)).toBe(dayStart("2026-12-15") - 1);
    const sat = Date.parse("2026-12-12T15:00:00Z");
    expect(dayKey(onTimeDeadline(sat))).toBe("2026-12-15"); // weekend orders start Monday
    const lateNightMon = Date.parse("2026-12-08T04:30:00Z"); // Monday 11:30 pm New York
    expect(dayKey(onTimeDeadline(lateNightMon))).toBe("2026-12-08");
  });
  it("on-time percent over shipped orders with a known placed time", () => {
    const placed = Date.parse("2026-12-11T20:00:00Z");
    const events = [ev("order_shipped", "1", Date.parse("2026-12-14T21:00:00Z")), ev("order_shipped", "2", Date.parse("2026-12-15T15:00:00Z")), ev("order_shipped", "3", Date.parse("2026-12-14T15:00:00Z"))];
    const tl = buildTimelines(events, facts([["1", placed], ["2", placed], ["3", null]]));
    const r = onTimeShipping(tl.values(), Date.parse("2026-12-01T00:00:00Z"), Date.parse("2026-12-31T00:00:00Z"));
    expect(r).toMatchObject({ shipped: 2, onTime: 1, rate: 0.5 });
    expect(r.late.map((x) => x.orderId)).toEqual(["2"]);
  });
  it("age buckets and the oldest open order", () => {
    const now = Date.parse("2026-12-15T15:00:00Z");
    expect(ageBucket(now - 3_600_000, now)).toBe("under_1");
    expect(ageBucket(now - 30 * 3_600_000, now)).toBe("1_2");
    expect(ageBucket(now - 50 * 3_600_000, now)).toBe("2_3");
    expect(ageBucket(now - 100 * 3_600_000, now)).toBe("over_3");
    const a = aging(
      [
        { orderId: "1", orderName: "#1", status: "picked", isFlagged: false, placedAt: now - 100 * 3_600_000 },
        { orderId: "2", orderName: "#2", status: "preparing_shipment", isFlagged: false, placedAt: now - 3_600_000 },
        { orderId: "3", orderName: "#3", status: "preparing_shipment", isFlagged: false, placedAt: null },
      ],
      now,
    );
    expect(a.buckets).toEqual({ under_1: 1, "1_2": 0, "2_3": 0, over_3: 1 });
    expect(a.oldest).toMatchObject({ orderId: "1" });
    expect(a.oldest!.ageDays).toBeCloseTo(100 / 24);
  });
});

describe("backlog and charts", () => {
  it("open orders per stage at the end of each New York day", () => {
    const d1 = "2026-12-07";
    const events = [
      ev("order_picked", "1", Date.parse("2026-12-07T16:00:00Z")),
      ev("label_generated", "1", Date.parse("2026-12-08T15:00:00Z")),
      ev("order_shipped", "1", Date.parse("2026-12-08T18:00:00Z")),
    ];
    const tl = buildTimelines(events, facts([["1", Date.parse("2026-12-07T13:00:00Z")], ["2", Date.parse("2026-12-08T04:30:00Z")]]));
    const rows = backlogByDay(tl.values(), [d1, "2026-12-08"]);
    // Order 2 was placed Monday 11:30 pm New York: it counts on Monday.
    expect(rows[0]).toMatchObject({ day: d1, picked: 1, waiting_to_pick: 1, total: 2 });
    expect(rows[1]).toMatchObject({ waiting_to_pick: 1, total: 1 });
  });
  it("shipped per day, and the weekday × hour grid in New York time", () => {
    const events = [ev("order_shipped", "1", Date.parse("2026-12-07T15:10:00Z")), ev("order_shipped", "2", Date.parse("2026-12-07T15:40:00Z"), B)];
    expect(shippedByDay(events, ["2026-12-07"], new Set([B]))).toEqual([{ day: "2026-12-07", shipped: 1 }]);
    expect(weekdayHour(Date.parse("2026-12-07T15:10:00Z"))).toEqual({ weekday: 1, hour: 10 });
    expect(weekdayHourGrid(events.map((e) => e.at))[1][10]).toBe(2);
  });
});

describe("production", () => {
  const C = "cycle-1";
  const D = "cycle-2";
  const day = (iso: string) => Date.parse(iso);
  const events = [
    ev("production_created", C, day("2026-12-01T14:00:00Z"), A, { business: "BotanIQals", to_status: "draft" }),
    ev("production_status_changed", C, day("2026-12-02T14:00:00Z"), A, { from_status: "draft", to_status: "planned", business: "BotanIQals" }),
    ev("production_produced", C, day("2026-12-03T14:00:00Z"), B, { business: "BotanIQals", planned_date: "2026-12-03", planned_qty: 100, actual_qty: 90 }),
    ev("batch_created", "000041", day("2026-12-03T14:00:00Z"), B, { product_id: "p1", actual_qty: 90 }),
    ev("production_created", D, day("2026-12-01T14:00:00Z"), A, { business: "MiniLeaf", to_status: "planned" }),
    ev("production_produced", D, day("2026-12-06T14:00:00Z"), A, { business: "MiniLeaf", planned_date: "2026-12-04" }),
    ev("receiving_logged", "r1", day("2026-12-02T14:00:00Z"), B),
    ev("inventory_counted", "c1", day("2026-12-02T15:00:00Z"), A),
  ];
  it("created and produced by person, cycle time, time in status, on-time rate, planned vs actual, batches and units", () => {
    const p = productionMetrics(events, null);
    expect(p).toMatchObject({ created: 2, produced: 2, createdBy: { [A]: 2 }, producedBy: { [A]: 1, [B]: 1 }, batches: 1, unitsProduced: 90, unitsByProduct: { p1: 90 } });
    expect(p.cycle.median).toBe(3.5 * 86400);
    expect(p.timeInStatus.draft.median).toBe(86400);
    expect(p.timeInStatus.planned.n).toBe(2); // until produced
    expect(p.timeInStatus.planned.min).toBe(86400);
    expect(p.onTime).toEqual({ judged: 2, onTime: 1, rate: 0.5 });
    expect(p.variance).toMatchObject({ judged: 1, average: -0.1, plannedTotal: 100, actualTotal: 90 });
    expect(p.receivingBy).toEqual({ [B]: 1 });
    expect(p.countsBy).toEqual({ [A]: 1 });
  });
  it("business switch and employee filter", () => {
    expect(productionMetrics(events, null, new Map(), { business: "MiniLeaf" })).toMatchObject({ created: 1, produced: 1, batches: 0 });
    expect(productionMetrics(events, new Set([B]))).toMatchObject({ created: 0, produced: 1, batches: 1 });
  });
});

describe("tracking health and insights", () => {
  it("complete chains, missing opened and printed, actions with no person, incomplete orders", () => {
    const events = [
      ...fullOrder("1", [0, 1, 2, 3, 4]),
      ev("address_verified", "2", at(1)),
      ev("label_generated", "2", at(2)),
      ev("order_shipped", "2", at(4), null),
    ];
    const h = trackingHealth(buildTimelines(events).values(), events, at(-10), at(10));
    expect(h).toMatchObject({ shipped: 2, complete: 1, completeRate: 0.5, missingOpened: 1, missingPrinted: 1, noActor: 1 });
    expect(h.incomplete).toEqual([{ orderId: "2", missing: ["opened", "printed"] }]);
    expect(trackingBegan(events)).toBe(at(0));
    expect(trackingBegan([])).toBeNull();
  });
  it("rule-based notes name their numbers", () => {
    const events = [...fullOrder("1", [0, 1, 2, 3, 9])];
    const steps = stepDurations(buildTimelines(events, facts([["1", at(-600)]])).values());
    const notes = insights({
      steps,
      bottleneckKey: bottleneck(steps),
      kpis: [
        { label: "Median placed to shipped", comparison: compare(1200, 900), higherIsBetter: false, n: 4 },
        { label: "Orders shipped", comparison: compare(50, 45), higherIsBetter: true, n: 50 },
      ],
      margin: { total: -12.5, average: -2.5, n: 5 },
    });
    expect(notes.map((x) => x.kind)).toEqual(["bottleneck", "slowest_step", "worsened", "negative_margin", "low_sample"]);
    expect(notes[0].text).toBe("Slowest stage: Opened to Shipped (hands-on total), median 9:00 (n = 1).");
    expect(notes[1].text).toContain("Printed to Shipped, median 6:00");
    expect(notes[2].text).toBe("Median placed to shipped got worse by 33% versus the previous period (900 to 1200).");
    expect(notes[3].text).toContain("-$12.50");
    expect(notes[4].text).toContain("Median placed to shipped (n = 4)");
  });
  it("database rows become events", () => {
    const e = eventFromRow({ id: "x", event_type: "order_shipped", subject_type: "order", subject_id: "1", actor_id: null, occurred_at: "2026-12-07T14:00:00Z", source: "backfill", meta: [] });
    expect(e).toEqual({ id: "x", type: "order_shipped", subjectType: "order", subjectId: "1", actorId: null, at: T0, source: "backfill", meta: null });
  });
});
