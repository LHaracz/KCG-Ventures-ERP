import { describe, expect, it } from "vitest";
import {
  lineRemaining,
  onOrderByMaterial,
  onOrderFor,
  overReceipt,
  parState,
  poStatusOf,
  receivedLabel,
  receivedPercent,
  reorderCount,
  reorderRows,
  type TrackedLine,
} from "@/lib/poTracking";

const line = (o: Partial<TrackedLine>): TrackedLine => ({
  line_id: "l" + Math.random(),
  po_id: "p1",
  po_number: "BQ-2026-001",
  supplier_name: "Vendor One",
  po_date: "2026-11-01",
  po_status: "open",
  raw_material_id: "m1",
  quantity_ordered: 100,
  quantity_received: 0,
  unit: "g",
  ...o,
});

describe("lines", () => {
  it("remaining is ordered − received, never negative, 0 when closed", () => {
    expect(lineRemaining(line({ quantity_received: 40 }))).toBe(60);
    expect(lineRemaining(line({ quantity_received: 120 }))).toBe(0);
    expect(lineRemaining(line({ po_status: "partially_received", quantity_received: "30" }))).toBe(70);
    for (const s of ["received", "cancelled", "legacy"]) expect(lineRemaining(line({ po_status: s }))).toBe(0);
  });
  it("labels and progress", () => {
    expect(receivedLabel(100, 40, "g")).toBe("40 of 100 g received");
    expect(receivedPercent(100, 40)).toBe(40);
    expect(receivedPercent(100, 140)).toBe(100);
    expect(receivedPercent(100, -5)).toBe(0);
    expect(poStatusOf("weird")).toBe("legacy");
  });
  it("over-receipt warning amount", () => {
    expect(overReceipt({ quantity_ordered: 100, quantity_received: 40 }, 60)).toBeNull();
    expect(overReceipt({ quantity_ordered: 100, quantity_received: 40 }, 70)).toBe(10);
    expect(overReceipt({ quantity_ordered: 100, quantity_received: 40 }, null)).toBeNull();
  });
});

describe("onOrderByMaterial", () => {
  const mats = [
    { id: "m1", unit: "g" },
    { id: "m2", unit: "pcs" },
  ];
  it("sums remaining in the material's unit, converting mass units, after corrections", () => {
    const m = onOrderByMaterial(
      [
        line({ quantity_received: 40 }),
        line({ po_number: "BQ-2026-002", unit: "kg", quantity_ordered: 1, quantity_received: 0.25, po_status: "partially_received", po_date: "2026-11-05" }),
        line({ po_number: "BQ-2026-003", po_status: "received", quantity_received: 100, po_date: "2026-11-09", supplier_name: "Vendor Two" }),
        line({ po_number: "BQ-2026-004", po_status: "cancelled", po_date: "2026-11-20" }),
      ],
      mats,
    );
    const o = onOrderFor(m, "m1");
    expect(o.quantity).toBeCloseTo(60 + 750);
    expect(o.openLines.map((l) => l.po_number)).toEqual(["BQ-2026-001", "BQ-2026-002"]);
    expect(o.lastOrdered).toEqual({ date: "2026-11-09", supplier: "Vendor Two", poNumber: "BQ-2026-003" });
  });
  it("an unconvertible line makes the total unknown; no lines means 0 and no last ordered", () => {
    const m = onOrderByMaterial([line({ raw_material_id: "m2", unit: "g" })], mats);
    expect(onOrderFor(m, "m2").quantity).toBeNull();
    expect(onOrderFor(m, "m1")).toEqual({ quantity: 0, openLines: [], lastOrdered: null });
  });
  it("legacy lines are ignored entirely", () => {
    expect(onOrderFor(onOrderByMaterial([line({ po_status: "legacy" })], mats), "m1").lastOrdered).toBeNull();
  });
});

describe("below par", () => {
  it("states and shortfall", () => {
    expect(parState(10, null, 0)).toEqual({ state: null, shortfall: null });
    expect(parState(10, 0, 0)).toEqual({ state: null, shortfall: null });
    expect(parState(50, 50, 0)).toEqual({ state: null, shortfall: null });
    expect(parState(20, 50, 0)).toEqual({ state: "reorder", shortfall: 30 });
    expect(parState(20, 50, 10)).toEqual({ state: "reorder", shortfall: 20 });
    expect(parState(20, 50, 30)).toEqual({ state: "below_par_on_order", shortfall: null });
    expect(parState(null, 50, null)).toEqual({ state: "reorder", shortfall: 50 });
  });
  it("reorder rows sort by shortfall relative to par; the count matches", () => {
    const mats = [
      { id: "a", name: "A", unit: "g", quantity_on_hand: 90, par_level: 100 },
      { id: "b", name: "B", unit: "g", quantity_on_hand: 1, par_level: 10 },
      { id: "c", name: "C", unit: "g", quantity_on_hand: 0, par_level: 1000 },
      { id: "d", name: "D", unit: "g", quantity_on_hand: 0, par_level: 100 },
      { id: "e", name: "E", unit: "g", quantity_on_hand: 5, par_level: null },
    ];
    const m = onOrderByMaterial([line({ raw_material_id: "c", quantity_ordered: 500 }), line({ raw_material_id: "d", quantity_ordered: 100 })], [
      { id: "c", unit: "g" },
      { id: "d", unit: "g" },
    ]);
    const rows = reorderRows(mats, m);
    expect(rows.map((r) => [r.id, r.shortBy])).toEqual([
      ["b", 9],
      ["c", 500],
      ["a", 10],
    ]);
    expect(reorderCount(mats, m)).toBe(3);
  });
});
