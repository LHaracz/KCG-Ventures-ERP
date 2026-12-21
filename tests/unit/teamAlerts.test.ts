// Team alert emails, pure (invented data: order numbers like #2663,
// "Ingredient A", "Product A", example.test addresses): subjects and the
// X-ERP-Alert header, the flag type (never the typed reason), the hourly cap,
// the notify window, the test throttle, the instant email's content, the
// digest (sections, counts, "New", empty skipped, one per New York day),
// settings validation, safe error text and the cron secret compare.
import { describe, expect, it } from "vitest";
import {
  ALERT_HEADER,
  RECIPIENT_HELP,
  ageLabel,
  baseUrlFrom,
  buildDigest,
  buildFlaggedEmail,
  buildTestEmail,
  flagSubjectKey,
  flagType,
  subjectFor,
  testEmailAllowed,
  underHourlyCap,
  validateSettings,
  withinNotifyWindow,
  type DigestInput,
} from "@/lib/teamAlerts/teamAlerts";
import { cronSecretMatches, safeError } from "@/lib/teamAlerts/server";
import { AUTO_OUT_OF_STOCK_REASON } from "@/lib/flagReasons";
import type { ExpiryItem } from "@/lib/expiry";

const PERSONAL = "Call Jane Q. Sample at (555) 010-4477, 12 Elm Way, Testville DE 19700, jane@example.test";
const NOW = new Date("2026-12-21T12:30:00Z"); // 7:30 AM New York

describe("subjects and headers", () => {
  it("start with [ERP] and the alert type", () => {
    expect(subjectFor("flagged", "#2663")).toBe("[ERP] Flagged order #2663");
    expect(subjectFor("flagged", "2663")).toBe("[ERP] Flagged order #2663");
    expect(subjectFor("digest", 5)).toBe("[ERP] Daily digest, 5 items");
    expect(subjectFor("digest", 1)).toBe("[ERP] Daily digest, 1 item");
    expect(subjectFor("test")).toBe("[ERP] Test email");
    const e = buildFlaggedEmail({ orderNumber: "#2663", orderId: "gid-1", reason: "x", flaggedByFirstName: "Sam", flaggedAt: NOW.toISOString(), baseUrl: "https://erp.example.test" });
    expect(e.headers).toEqual({ [ALERT_HEADER]: "flagged" });
    expect(ALERT_HEADER).toBe("X-ERP-Alert");
    expect(buildTestEmail(null, NOW).headers).toEqual({ "X-ERP-Alert": "test" });
    expect(buildTestEmail(null, NOW).text).toContain("This is a test");
  });
});

describe("flag type", () => {
  it("the automatic out-of-stock reason is \"Out of stock\"; anything else is \"Manual flag\"", () => {
    expect(AUTO_OUT_OF_STOCK_REASON).toBe("Item(s) out of stock");
    expect(flagType("Item(s) out of stock")).toBe("Out of stock");
    expect(flagType(" Item(s) out of stock ")).toBe("Out of stock");
    expect(flagType("Out of stock?")).toBe("Manual flag");
    expect(flagType(PERSONAL)).toBe("Manual flag");
    expect(flagType(null)).toBe("Manual flag");
  });
  it("one subject key per flag event", () => {
    expect(flagSubjectKey("#2663", "2026-12-21T12:00:00Z")).toBe("#2663@2026-12-21T12:00:00.000Z");
    expect(flagSubjectKey("#2663", "2026-12-21T12:00:00Z")).not.toBe(flagSubjectKey("#2663", "2026-12-21T13:00:00Z"));
  });
});

describe("the instant flagged-order email", () => {
  const email = buildFlaggedEmail({ orderNumber: "#2663", orderId: "gid://shopify/Order/1", reason: PERSONAL, flaggedByFirstName: "Sam", flaggedAt: "2026-12-21T15:04:00Z", baseUrl: "https://erp.example.test/" });
  it("shows the order, flag type, first name, New York time and a link", () => {
    expect(email.subject).toBe("[ERP] Flagged order #2663");
    expect(email.text).toContain("Order: #2663");
    expect(email.text).toContain("Flag: Manual flag");
    expect(email.text).toContain("Flagged by: Sam");
    expect(email.text).toContain("12/21/2026, 10:04 AM (New York)");
    expect(email.text).toContain("https://erp.example.test/fulfillments/gid%3A%2F%2Fshopify%2FOrder%2F1");
    expect(email.html).toContain('<html lang="en">');
    expect(email.html).toContain('<th scope="row"');
    expect(email.html).toContain("Open order #2663 in the ERP");
  });
  it("never includes the typed reason or any part of it", () => {
    for (const part of [email.subject, email.text, email.html, JSON.stringify(email.headers)]) {
      for (const bit of ["Jane", "555", "Elm Way", "19700", "jane@example.test", "Call"]) expect(part).not.toContain(bit);
    }
  });
  it("leaves out the name when it isn't stored, and the link when no address is configured", () => {
    const e = buildFlaggedEmail({ orderNumber: "2663", orderId: "1", reason: AUTO_OUT_OF_STOCK_REASON, flaggedByFirstName: null, flaggedAt: NOW.toISOString(), baseUrl: null });
    expect(e.text).not.toContain("Flagged by");
    expect(e.text).toContain("Flag: Out of stock");
    expect(e.html).not.toContain("<a ");
  });
});

describe("limits", () => {
  const now = NOW.getTime();
  it("at most 5 flagged emails per rolling hour", () => {
    const four = [1, 2, 3, 4].map((m) => now - m * 60_000);
    expect(underHourlyCap(four, now)).toBe(true);
    expect(underHourlyCap([...four, now - 59 * 60_000], now)).toBe(false);
    expect(underHourlyCap([...four, now - 61 * 60_000], now)).toBe(true); // the oldest dropped out of the hour
  });
  it("acts only on a flag set in the last 10 minutes", () => {
    expect(withinNotifyWindow(new Date(now - 9 * 60_000).toISOString(), now)).toBe(true);
    expect(withinNotifyWindow(new Date(now - 11 * 60_000).toISOString(), now)).toBe(false);
    expect(withinNotifyWindow(null, now)).toBe(false);
  });
  it("one test email a minute", () => {
    expect(testEmailAllowed(null, now)).toBe(true);
    expect(testEmailAllowed(now - 30_000, now)).toBe(false);
    expect(testEmailAllowed(now - 60_000, now)).toBe(true);
  });
});

describe("the daily digest", () => {
  const lot = (id: string, date: string, daysLeft: number, band: "expired" | "expiring"): ExpiryItem => ({
    kind: "lot", band, daysLeft, date, lot: { lot_id: id, internal_lot_id: `LOT-${id}`, supplier_lot_number: null, material_name: "Ingredient A", expiration_date: date, status: "active" },
  });
  const base = (over: Partial<DigestInput> = {}): DigestInput => ({
    reorder: [{ id: "m1", name: "Ingredient A", unit: "kg", onHand: 1, par: 10, onOrder: 2, shortBy: 7, preferredSupplier: "Supplier A" }],
    expiry: [lot("1", "2026-12-01", -20, "expired"), lot("2", "2027-01-15", 25, "expiring")],
    pastTarget: [{ orderId: "o1", orderNumber: "#2601", placedAt: "2026-12-17T15:00:00Z" }],
    flagged: [
      { orderId: "o2", orderNumber: "#2663", placedAt: "2026-12-20T15:00:00Z", reason: PERSONAL, flaggedAt: "2026-12-21T09:30:00Z" },
      { orderId: "o3", orderNumber: "#2664", placedAt: "2026-12-20T15:00:00Z", reason: AUTO_OUT_OF_STOCK_REASON, flaggedAt: "2026-12-20T12:30:00Z" },
    ],
    sections: { reorder: true, expiry: true, aging: true, flagged: true },
    previousKeys: null,
    now: NOW,
    baseUrl: "https://erp.example.test",
    ...over,
  });
  it("has the sections, a count summary and the right subject", () => {
    const d = buildDigest(base())!;
    expect(d.subject).toBe("[ERP] Daily digest, 6 items");
    expect(d.counts).toEqual({ "Reorder needed": 1, Expired: 1, "Expiring within 90 days": 1, "Orders past the on-time target": 1, "Flagged orders still open": 2 });
    expect(d.text.split("\n").slice(2, 7)).toEqual(["Reorder needed: 1", "Expired: 1", "Expiring within 90 days: 1", "Orders past the on-time target: 1", "Flagged orders still open: 2"]);
    expect(d.text).toContain("Ingredient A | 1 kg | 10 | 2 | 7 kg | Supplier A");
    expect(d.text).toContain("#2601 | 3 days");
    expect(d.text).toContain("#2663 | Manual flag | 3 hours");
    expect(d.text).toContain("#2664 | Out of stock | 24 hours");
    expect(d.headers).toEqual({ "X-ERP-Alert": "digest" });
    expect(d.html).toContain('<th scope="col"');
    expect(d.html).toContain("https://erp.example.test/fulfillments/o2");
  });
  it("uses the flag type only, never the typed reason", () => {
    const d = buildDigest(base())!;
    for (const part of [d.subject, d.text, d.html]) for (const bit of ["Jane", "555", "Elm Way", "jane@example.test"]) expect(part).not.toContain(bit);
    expect(buildFlaggedEmail({ orderNumber: "#2664", orderId: "o3", reason: AUTO_OUT_OF_STOCK_REASON, flaggedByFirstName: null, flaggedAt: NOW.toISOString(), baseUrl: null }).text).toContain("Flag: Out of stock");
  });
  it("marks items new since the last digest", () => {
    const first = buildDigest(base())!;
    expect(first.text).not.toContain("[New]");
    const prev = new Set(first.itemKeys.filter((k) => k !== "reorder:m1"));
    const second = buildDigest(base({ previousKeys: prev, flagged: [...base().flagged, { orderId: "o9", orderNumber: "#2670", placedAt: "2026-12-21T10:00:00Z", reason: "x", flaggedAt: "2026-12-21T11:00:00Z" }] }))!;
    expect(second.text).toContain("New since the last digest: 2");
    expect(second.text).toContain("- [New] Ingredient A | 1 kg");
    expect(second.text).toContain("- [New] #2670 | Manual flag");
    expect(second.text).toContain("- #2663 | Manual flag");
    expect(second.html).toContain(">New</span>");
    // A re-flag after an unflag is a new flag event: new key.
    expect(buildDigest(base({ previousKeys: new Set(first.itemKeys), flagged: [{ ...base().flagged[0], flaggedAt: "2026-12-21T11:59:00Z" }] }))!.text).toContain("[New] #2663");
  });
  it("skips sending when there is nothing to report, and respects the section switches", () => {
    expect(buildDigest(base({ reorder: [], expiry: [], pastTarget: [], flagged: [] }))).toBeNull();
    expect(buildDigest(base({ sections: { reorder: false, expiry: false, aging: false, flagged: false } }))).toBeNull();
    expect(buildDigest(base({ sections: { reorder: true, expiry: false, aging: false, flagged: false } }))!.total).toBe(1);
  });
  it("one digest per New York day", () => {
    expect(buildDigest(base())!.dateKey).toBe("2026-12-21");
    expect(buildDigest(base({ now: new Date("2026-12-22T03:00:00Z") }))!.dateKey).toBe("2026-12-21"); // 10 PM the same New York day
    expect(buildDigest(base({ now: new Date("2026-12-22T05:30:00Z") }))!.dateKey).toBe("2026-12-22");
  });
  it("ages read as hours, then days", () => {
    expect(ageLabel("2026-12-21T11:30:00Z", NOW)).toBe("1 hour");
    expect(ageLabel("2026-12-18T12:30:00Z", NOW)).toBe("3 days");
    expect(ageLabel(null, NOW)).toBe("unknown");
  });
});

describe("settings and server helpers", () => {
  it("validates the recipient; on needs a recipient", () => {
    const d = { recipient_email: "", enabled: false, send_flagged: true, send_reorder: true, send_expiry: true, send_aging: true };
    expect(validateSettings(d)).toEqual({});
    expect(validateSettings({ ...d, enabled: true })).toEqual({ recipient_email: "Add the recipient address before turning team alerts on." });
    expect(validateSettings({ ...d, recipient_email: "team@" })).toEqual({ recipient_email: "Enter a valid email address." });
    expect(validateSettings({ ...d, enabled: true, recipient_email: " team@example.test " })).toEqual({});
    expect(RECIPIENT_HELP).toBe("Use a shared address such as a Google Group so adding people is managed in Google.");
  });
  it("links use ERP_BASE_URL, else the Vercel production domain, else the request origin", () => {
    expect(baseUrlFrom({ ERP_BASE_URL: "https://erp.example.test/" })).toBe("https://erp.example.test");
    expect(baseUrlFrom({ VERCEL_PROJECT_PRODUCTION_URL: "erp.example.test" })).toBe("https://erp.example.test");
    expect(baseUrlFrom({}, "http://localhost:3000")).toBe("http://localhost:3000");
    expect(baseUrlFrom({})).toBeNull();
  });
  it("error text never carries an address", () => {
    expect(safeError(new Error("Rejected recipient team@example.test by policy"))).toBe("Rejected recipient <address> by policy");
    expect(safeError("x".repeat(400)).length).toBe(300);
  });
  it("the cron secret is compared exactly", () => {
    expect(cronSecretMatches("Bearer s3cret-value", "s3cret-value")).toBe(true);
    expect(cronSecretMatches("Bearer s3cret-valuE", "s3cret-value")).toBe(false);
    expect(cronSecretMatches("s3cret-value", "s3cret-value")).toBe(false);
    expect(cronSecretMatches(null, "s3cret-value")).toBe(false);
    expect(cronSecretMatches("Bearer ", undefined)).toBe(false);
    expect(cronSecretMatches("Bearer ", "")).toBe(false);
  });
});
