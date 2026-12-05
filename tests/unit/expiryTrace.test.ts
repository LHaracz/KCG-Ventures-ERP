import { describe, expect, it } from "vitest";
import { daysLeft, daysLeftLabel, defaultBatchExpiry, expLabel, expiryBand, expiryCounts, expiryItems, isPastDate } from "@/lib/expiry";
import { EXPIRY_WARNING_DAYS } from "@/lib/expiryConfig";
import { API_RULES, PAGE_RULES, buildSidebar, type AccessSummary } from "@/lib/access/catalog";
import { CSV_BOM, csvCell, normalizeOrderName, traceCsv, traceGaps, traceSummary, type TraceResult } from "@/lib/lotTrace";

describe("expiry default", () => {
  it("adds shelf_life_days with plain day math, across month and year ends", () => {
    expect(defaultBatchExpiry("2026-03-15", 730)).toBe("2028-03-14");
    expect(defaultBatchExpiry("2026-01-31", 30)).toBe("2026-03-02");
    expect(defaultBatchExpiry("2027-12-31", 60)).toBe("2028-02-29");
    expect(defaultBatchExpiry("2026-03-15", null)).toBeNull();
    expect(defaultBatchExpiry("2026-03-15", 0)).toBeNull();
    expect(defaultBatchExpiry(null, 365)).toBeNull();
  });
});

describe("bands and days left", () => {
  const today = "2026-12-05";
  it("expired before today, expiring through the window, nothing after", () => {
    expect(EXPIRY_WARNING_DAYS).toBe(90);
    expect(daysLeft("2026-12-04", today)).toBe(-1);
    expect(expiryBand("2026-12-04", today)).toBe("expired");
    expect(expiryBand("2026-12-05", today)).toBe("expiring");
    expect(expiryBand("2027-03-05", today)).toBe("expiring"); // 90 days
    expect(expiryBand("2027-03-06", today)).toBeNull();
    expect(expiryBand(null, today)).toBeNull();
    expect(daysLeftLabel(0)).toBe("Expires today");
    expect(daysLeftLabel(-3)).toBe("Expired 3 days ago");
    expect(daysLeftLabel(1)).toBe("1 day left");
    expect(expLabel("2027-03-31")).toBe("Exp Mar 2027");
    expect(isPastDate("2026-12-04", today)).toBe(true);
    expect(isPastDate("2026-12-05", today)).toBe(false);
  });
  it("items: active lots and batches with stock only, soonest first", () => {
    const items = expiryItems(
      [
        { lot_id: "a", internal_lot_id: "RM-1", supplier_lot_number: null, material_name: "A", expiration_date: "2026-12-20", status: "active" },
        { lot_id: "b", internal_lot_id: "RM-2", supplier_lot_number: null, material_name: "B", expiration_date: "2026-11-01", status: "used_up" },
        { lot_id: "c", internal_lot_id: "RM-3", supplier_lot_number: null, material_name: "C", expiration_date: null, status: "active" },
      ],
      [
        { id: "x", batch_code: "000041", product_name: "P", expiration_date: "2026-12-01", remaining_qty: 4 },
        { id: "y", batch_code: "000042", product_name: "P", expiration_date: "2026-12-01", remaining_qty: 0 },
      ],
      today,
    );
    expect(items.map((i) => [i.kind, i.band, i.daysLeft])).toEqual([
      ["batch", "expired", -4],
      ["lot", "expiring", 15],
    ]);
    expect(expiryCounts(items)).toEqual({ expired: 1, expiring: 1 });
  });
});

const base = { retail: { rows: [], matched_count: 0, ambiguous_count: 0, visible: false } };
const order = (o: Partial<TraceResult["orders"][number]>) => ({
  order_id: "1",
  order_name: "#1001",
  status: "fulfilled",
  ship_date: "2026-11-09",
  tracking_number: "T1",
  tracking_url: null,
  units: 3,
  batches: [{ batch_code: "000041", qty: 3 }],
  ...o,
});

describe("trace assembly", () => {
  it("found: summary counts lots, batches, orders and shipped units", () => {
    const t: TraceResult = {
      kind: "lot",
      lot: { lot_id: "l", internal_lot_id: "RM-1", supplier_lot_number: "S-1" } as never,
      lots: [],
      batches: [{ batch_id: "b", batch_code: "000041", lot_usage_recorded: true } as never],
      orders: [order({}), order({ order_id: "2", order_name: "#1002", status: "label_printed", units: 2 })],
      ...base,
    };
    expect(traceSummary(t)).toEqual({ lots: 1, batches: 1, orders: 2, unitsShipped: 3, unitsToOrders: 5 });
    expect(traceGaps(t)).toEqual([]);
  });
  it("partial and not recorded: gaps are stated, never filled in", () => {
    const t: TraceResult = {
      kind: "batch",
      batch: { batch_id: "b", batch_code: "000041", lot_usage_recorded: true } as never,
      batches: [{ batch_id: "b", batch_code: "000041", lot_usage_recorded: true } as never],
      lots: [
        { raw_material_id: "m1", material_name: "Ingredient A", material_unit: "g", quantity_used: 5, recorded: true, lot_id: "l1", supplier_lot_number: null },
        { raw_material_id: "m2", material_name: "Ingredient B", material_unit: "g", quantity_used: null, recorded: false },
      ],
      orders: [],
      ...base,
    };
    expect(traceGaps(t)).toEqual(["Lot not recorded for Ingredient B.", "No lot number from the supplier for 1 lot."]);
    expect(traceSummary(t).lots).toBe(1);
    const old: TraceResult = { ...t, batch: { ...t.batch, lot_usage_recorded: false }, batches: [{ ...t.batch, lot_usage_recorded: false }], lots: [] };
    expect(traceGaps(old)).toEqual(["Lot usage not recorded for batch 000041."]);
  });
});

describe("CSV", () => {
  it("formula-safe cells, quoting, BOM, Not available fallbacks, retail section by option", () => {
    expect(csvCell("=SUM(A1)")).toBe("'=SUM(A1)");
    expect(csvCell("+1 555")).toBe("'+1 555");
    expect(csvCell("-5")).toBe("'-5");
    expect(csvCell("@x")).toBe("'@x");
    expect(csvCell('a,"b"')).toBe('"a,""b"""');
    expect(normalizeOrderName("  #1001 ")).toBe("1001");
    expect(normalizeOrderName("#")).toBeNull();
    const t: TraceResult = {
      kind: "lot",
      lot: {} as never,
      lots: [],
      batches: [],
      orders: [order({}), order({ order_id: "2", order_name: "#1002", ship_date: null, tracking_number: null })],
      retail: { rows: [{ order_name: "#1001", invoice_number: "INV-1", invoice_date: "2026-11-10", retailer: "Store One" }], matched_count: 1, ambiguous_count: 0, visible: true },
    };
    const customers = new Map([["1001", { state: "found" as const, name: "=Test Person", email: "test@example.test", city: "Testville", province: "DE", country: "US" }]]);
    const csv = traceCsv(t, customers, { includeRetail: false });
    expect(csv.startsWith(CSV_BOM)).toBe(true);
    const lines = csv.slice(1).trim().split("\r\n");
    expect(lines).toEqual([
      "Order number,Customer,Email,City,State,Ship date,Tracking,Batch",
      "#1001,'=Test Person,test@example.test,Testville,DE,2026-11-09,T1,000041",
      "#1002,Not available,Not available,Not available,Not available,,,000041",
    ]);
    expect(traceCsv(t, customers, { includeRetail: true })).toContain("INV-1,Store One,2026-11-10,#1001");
  });
});

describe("Lot Traceability in the sidebar and catalog", () => {
  it("is in Compliance after COAs, with an icon, for Logs holders only; the customers route needs the fulfillment feature", () => {
    const compliance = (features: string[]) =>
      buildSidebar({ active: true, isAdmin: false, features: new Set(features) } as AccessSummary).groups.find((g) => g.title === "Compliance")?.items ?? [];
    expect(compliance(["compliance.logs", "compliance.coas"]).map((i) => [i.label, i.icon])).toEqual([
      ["Logs", "ScrollText"],
      ["COAs", "BadgeCheck"],
      ["Lot Traceability", "Waypoints"],
    ]);
    expect(compliance(["compliance.coas"]).map((i) => i.label)).toEqual(["COAs"]);
    expect(PAGE_RULES["/compliance/lot-traceability"]).toEqual({ kind: "feature", features: ["compliance.logs"] });
    expect(API_RULES["/api/trace/customers"]).toEqual({ kind: "feature", features: ["fulfillment.orders"] });
  });
});
