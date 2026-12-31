// Nightly backup (pure): the table allowlist and its guard (a new table in
// the migrations or the code that is in neither list fails this test), the
// exclusion of secrets and customer personal data (invented rows), CSV
// exactness, manifest checksums, retention selection, restore order and
// the stale rule. Invented data only.
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { EXCLUDED_COLUMNS, EXCLUDED_TABLES, INCLUDED_TABLES, JSON_KEEP, exclusionList } from "@/lib/backup/tables";
import {
  KEEP_DAILY_DAYS,
  backupFileName,
  backupFolder,
  csvField,
  csvLine,
  csvPage,
  documentFileName,
  exportColumns,
  isStale,
  isSunday,
  manifest,
  parseCsv,
  restoreOrder,
  retentionDeletes,
  sha256Hex,
} from "@/lib/backup/pure";

const root = join(__dirname, "..", "..");

/** Every table the migrations create in public, plus every table the code reads; views left out. */
function knownTables(): string[] {
  const tables = new Set<string>();
  const views = new Set<string>();
  for (const f of readdirSync(join(root, "supabase-migrations")).filter((x) => x.endsWith(".sql"))) {
    const sql = readFileSync(join(root, "supabase-migrations", f), "utf8");
    for (const m of sql.matchAll(/create table (?:if not exists )?((?:[a-z_]+\.)?[a-z_0-9]+)/gi)) {
      const n = m[1].toLowerCase();
      if (n.includes(".") && !n.startsWith("public.")) continue;
      tables.add(n.replace(/^public\./, ""));
    }
    for (const m of sql.matchAll(/create (?:or replace )?(?:materialized )?view (?:if not exists )?(?:public\.)?([a-z_0-9]+)/gi)) views.add(m[1].toLowerCase());
  }
  const walk = (dir: string) => {
    for (const e of readdirSync(dir)) {
      const p = join(dir, e);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(ts|tsx)$/.test(e)) for (const m of readFileSync(p, "utf8").matchAll(/(?<!storage)\.from\("([a-z_0-9]+)"\)/g)) tables.add(m[1]);
    }
  };
  walk(join(root, "src"));
  return [...tables].filter((t) => !views.has(t)).sort();
}

describe("the allowlist", () => {
  it("lists every known table exactly once, as included or excluded (add new tables to src/lib/backup/tables.ts)", () => {
    const included = new Set(INCLUDED_TABLES);
    const excluded = new Set(EXCLUDED_TABLES.map((t) => t.table));
    const missing = knownTables().filter((t) => !included.has(t) && !excluded.has(t));
    expect(missing, `Not in the backup allowlist or the exclusions: ${missing.join(", ")}`).toEqual([]);
    expect([...included].filter((t) => excluded.has(t))).toEqual([]);
    expect(INCLUDED_TABLES.length).toBe(included.size); // no duplicates
  });
  it("the guard catches a new unlisted table", () => {
    const included = new Set(INCLUDED_TABLES);
    const excluded = new Set(EXCLUDED_TABLES.map((t) => t.table));
    const withNew = [...knownTables(), "brand_new_table"];
    expect(withNew.filter((t) => !included.has(t) && !excluded.has(t))).toEqual(["brand_new_table"]);
  });
  it("secrets are never included; excluded columns belong to included tables", () => {
    for (const t of ["google_connection", "shopify_auth_tokens"]) expect(INCLUDED_TABLES).not.toContain(t);
    for (const c of EXCLUDED_COLUMNS) expect(INCLUDED_TABLES).toContain(c.table);
    for (const j of JSON_KEEP) expect(INCLUDED_TABLES).toContain(j.table);
    const listed = exclusionList().map((x) => (x.column ? `${x.table}.${x.column.split(" ")[0]}` : x.table));
    for (const x of ["google_connection", "shopify_auth_tokens", "orders.customer_email", "orders.customer_name", "orders.billing_name", "team_alert_settings.recipient_email", "employee_accounts.email", "fulfillment_orders_cache.payload"])
      expect(listed).toContain(x);
  });
});

describe("customer personal data never reaches the CSV", () => {
  it("orders, the orders cache, address checks, labels and sign-in emails", () => {
    const orders = csvPage(
      "orders",
      ["id", "shopify_order_id", "order_name", "created_at", "financial_status", "customer_email", "customer_name", "billing_name", "total"],
      [{ id: "o1", shopify_order_id: "9001", order_name: "#1042", created_at: "2026-12-30T15:00:00Z", financial_status: "paid", customer_email: "jane@example.test", customer_name: "Jane Q. Sample", billing_name: "Jane Sample", total: 24.5 }],
      true,
    );
    expect(orders).toBe("id,shopify_order_id,order_name,created_at,financial_status,total\r\no1,9001,#1042,2026-12-30T15:00:00Z,paid,24.5\r\n");
    const cache = csvPage(
      "fulfillment_orders_cache",
      ["shopify_order_id", "payload", "source"],
      [{ shopify_order_id: "9001", source: "live", payload: { orderId: "9001", name: "#1042", createdAt: "2026-12-30", customerName: "Jane Q. Sample", shippingAddress: { address1: "12 Example Way", phone: "(555) 010-4477" }, email: "jane@example.test", totalPrice: 24.5, lineItems: [{ name: "Mint Rinse", quantity: 1 }] } }],
      true,
    );
    const addr = csvPage("order_address_verification", ["id", "shopify_order_id", "status", "address_verification_details", "accepted_address"], [{ id: "v1", shopify_order_id: "9001", status: "ok", address_verification_details: { street: "12 Example Way" }, accepted_address: "12 Example Way" }], true);
    const label = csvPage("fulfillment_log", ["id", "shopify_order_id", "tracking_number", "label_url"], [{ id: "f1", shopify_order_id: "9001", tracking_number: "TRACK-1", label_url: "https://labels.example.test/jane-sample.png" }], true);
    const acct = csvPage("employee_accounts", ["id", "user_id", "email", "first_name", "last_name"], [{ id: "a1", user_id: "u1", email: "pat@example.test", first_name: "Pat", last_name: "Example" }], true);
    const all = orders + cache + addr + label + acct;
    for (const bad of ["jane@example.test", "Jane Q. Sample", "Jane Sample", "12 Example Way", "555", "jane-sample", "pat@example.test", "customerName", "shippingAddress"]) expect(all).not.toContain(bad);
    expect(cache).toContain("Mint Rinse");
    expect(cache).toContain('""name"":""#1042""');
    expect(acct).toContain("Pat,Example");
    expect(exportColumns("team_alert_settings", ["id", "enabled", "recipient_email"])).toEqual(["id", "enabled"]);
  });
});

describe("CSV exactness", () => {
  it("commas, quotes, newlines, nulls, empty strings, JSON, numbers and booleans round-trip", () => {
    const values = ["plain", "a,b", 'say "hi"', "line1\nline2", "crlf\r\nend", null, "", " padded ", 0, -1.25, true, false, { k: [1, "x"] }, "=SUM(A1)"];
    const line = csvLine(values);
    expect(line).toBe('plain,"a,b","say ""hi""","line1\nline2","crlf\r\nend",,""," padded ",0,-1.25,true,false,"{""k"":[1,""x""]}",=SUM(A1)\r\n');
    const [back] = parseCsv(line);
    expect(back).toEqual(["plain", "a,b", 'say "hi"', "line1\nline2", "crlf\r\nend", null, "", " padded ", "0", "-1.25", "true", "false", '{"k":[1,"x"]}', "=SUM(A1)"]);
    expect(csvField(undefined)).toBe("");
    expect(parseCsv("a,\r\n")).toEqual([["a", null]]);
  });
});

describe("manifest", () => {
  it("records each table's row count and the SHA-256 of its CSV, the exclusions and both time zones", () => {
    const csv = csvPage("suppliers", ["id", "name"], [{ id: "s1", name: "Example Supply" }], true);
    const m = manifest({
      runId: "r1", day: "2026-12-31", startedAt: "2026-12-31T07:30:00.000Z", finishedAt: "2026-12-31T07:31:00.000Z", appVersion: "0.1.0", commit: null,
      tables: [{ table: "suppliers", rows: 1, sha256: sha256Hex(csv), columns: ["id", "name"], file: "tables/suppliers.csv" }],
      restoreOrder: ["suppliers"], excluded: exclusionList(), unlistedTables: ["mystery"], storageObjects: 3,
    });
    expect(m.tables[0].sha256).toBe(createHash("sha256").update(csv).digest("hex"));
    expect(m.started_new_york).toContain("2:30:00 AM");
    expect(m.excluded.length).toBe(exclusionList().length);
    expect(m.unlisted_tables_not_exported).toEqual(["mystery"]);
    expect(m.migration_version).toBe("nightly_backups.sql");
  });
});

describe("retention", () => {
  const b = (id: string, date: string) => ({ id, date });
  it(`keeps ${KEEP_DAILY_DAYS} days, and the first backup of each month for 12 months`, () => {
    const today = "2026-12-31";
    const backups = [
      b("d1", "2026-12-31"), b("d2", "2026-12-02"), b("d3", "2026-12-01"),
      b("n1", "2026-11-30"), b("n0", "2026-11-01"), // Nov 1 is the month's first
      b("o1", "2026-10-15"), b("o0", "2026-10-03"),
      b("old0", "2025-12-01"), b("old1", "2025-12-20"), // a year ago: the first goes too
      b("j0", "2026-01-05"), b("j1", "2026-01-06"),
    ];
    expect(retentionDeletes(backups, today).sort()).toEqual(["j1", "n1", "o1", "old0", "old1"].sort());
  });
  it("only the backups it's given are ever considered", () => {
    expect(retentionDeletes([], "2026-12-31")).toEqual([]);
    expect(retentionDeletes([b("x", "2020-01-01")], "2026-12-31")).toEqual(["x"]);
  });
});

describe("restore order and names", () => {
  it("parents before children, cycles at the end", () => {
    const order = restoreOrder(["invoice_lines", "invoices", "retailers", "a", "b"], [
      { child: "invoice_lines", parent: "invoices" },
      { child: "invoices", parent: "retailers" },
      { child: "a", parent: "b" },
      { child: "b", parent: "a" },
    ]);
    expect(order.indexOf("retailers")).toBeLessThan(order.indexOf("invoices"));
    expect(order.indexOf("invoices")).toBeLessThan(order.indexOf("invoice_lines"));
    expect(order.slice(-2)).toEqual(["a", "b"]);
  });
  it("file and folder names", () => {
    expect(backupFileName("2026-12-31")).toBe("erp-backup-2026-12-31.zip");
    expect(backupFolder("2026-12-31")).toEqual(["KCG ERP", "Backups", "2026", "12"]);
    expect(documentFileName("receiving/2026/COA #12 (lot A).pdf")).toBe("receiving - 2026 - COA 12 lot A .pdf");
    expect(documentFileName("receiving/2026/COA #12 (lot A).pdf")).toMatch(/^[A-Za-z0-9 ._-]+$/);
    expect(isSunday("2027-01-03")).toBe(true);
    expect(isSunday("2026-12-31")).toBe(false);
  });
});

describe("stale", () => {
  const now = Date.parse("2026-12-31T20:00:00Z");
  it("on and no success for more than 36 hours", () => {
    expect(isStale({ enabled: true, last_success_at: "2026-12-30T07:00:00Z", enabled_at: null }, now)).toBe(true);
    expect(isStale({ enabled: true, last_success_at: "2026-12-30T09:00:00Z", enabled_at: null }, now)).toBe(false);
    expect(isStale({ enabled: false, last_success_at: "2026-01-01T00:00:00Z", enabled_at: null }, now)).toBe(false);
    expect(isStale({ enabled: true, last_success_at: null, enabled_at: "2026-12-31T10:00:00Z" }, now)).toBe(false);
    expect(isStale({ enabled: true, last_success_at: null, enabled_at: "2026-12-29T10:00:00Z" }, now)).toBe(true);
  });
});
