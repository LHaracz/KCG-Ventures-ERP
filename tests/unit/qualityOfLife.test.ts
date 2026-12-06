// Quality-of-life pass, pure parts: tab title composer, copy text, dirty
// detection, remembered filters and page sizes, and error reference codes
// with the sanitized log line. Invented data only.
import { describe, expect, it } from "vitest";
import { composeTitle, countText, logEntryTitle, orderTitle, poTitle, sidebarBadgeTotal, titleFromPath } from "@/lib/pageTitle";
import { copyTextFor } from "@/lib/clipboard";
import { isDirty, isGuardedLinkClick } from "@/lib/dirty";
import { pageSizeOptions, parseStored, readStorage, restoredSummary, shouldRestore, storageKey, toStored, writeStorage, type FilterSpec } from "@/lib/persistedFilters";
import { CODE_RE, cleanPath, codeFromDigest, logLine, parseClientError, randomCode, sanitizeMessage } from "@/lib/errorReport";

const sidebar = {
  top: [{ key: "dash", label: "Dashboard", href: "/" }],
  groups: [
    {
      key: "f",
      label: "Fulfillment",
      items: [
        { key: "ful", label: "Fulfillments", href: "/fulfillments", badges: ["pickList"] },
        { key: "pick", label: "Pick List", href: "/fulfillments/pick-list", badges: ["pickList", "readyToShip"] },
        { key: "po", label: "Purchase Orders", href: "/inventory/purchase-orders" },
      ],
    },
  ],
} as never;

describe("tab title composer", () => {
  it("adds the badge total, caps at 99+, and leaves it out at 0", () => {
    expect(composeTitle("Fulfillments", 0)).toBe("Fulfillments · KCG Ventures ERP");
    expect(composeTitle("Fulfillments", 7)).toBe("(7) Fulfillments · KCG Ventures ERP");
    expect(composeTitle("Fulfillments", 140)).toBe("(99+) Fulfillments · KCG Ventures ERP");
    expect(composeTitle(null, 3)).toBe("(3) KCG Ventures ERP");
    expect(countText(-2)).toBeNull();
    expect(countText(99)).toBe("99");
  });
  it("sums each sidebar badge the person sees once", () => {
    expect(sidebarBadgeTotal(sidebar, { pickList: 4, readyToShip: 2, reorder: 50 } as never)).toBe(6);
    expect(sidebarBadgeTotal(null, { pickList: 2 } as never)).toBe(0);
  });
  it("names the page from the sidebar, longest match first", () => {
    expect(titleFromPath("/", sidebar)).toBe("Dashboard");
    expect(titleFromPath("/fulfillments/pick-list", sidebar)).toBe("Pick List");
    expect(titleFromPath("/fulfillments/abc?x=1", sidebar)).toBe("Fulfillments");
    expect(titleFromPath("/nowhere", sidebar)).toBeNull();
  });
  it("detail labels keep only record numbers", () => {
    expect(orderTitle("#2663")).toBe("Order #2663 · Fulfillments");
    expect(orderTitle(null)).toBe("Order · Fulfillments");
    expect(poTitle("PO-0042")).toBe("PO-0042 · Purchase Orders");
    expect(logEntryTitle(12, "Receiving Log")).toBe("Entry 12 · Receiving Log");
    expect(orderTitle("pat@example.test")).not.toContain("@");
  });
});

describe("copy text", () => {
  it("copies what is shown, trimmed, with whitespace collapsed", () => {
    expect(copyTextFor("  #2663 ")).toBe("#2663");
    expect(copyTextFor("1Z 999\n AA1")).toBe("1Z 999 AA1");
    expect(copyTextFor(42)).toBe("42");
    expect(copyTextFor(null)).toBe("");
  });
});

describe("dirty detection", () => {
  it("ignores key order and treats blank, null and undefined alike", () => {
    expect(isDirty({ a: 1, b: "" }, { b: null, a: 1 })).toBe(false);
    expect(isDirty({ a: 1, note: undefined }, { a: 1 })).toBe(false);
    expect(isDirty({ a: 2 }, { a: 1 })).toBe(true);
    expect(isDirty([{ x: "1" }], [{ x: "1" }, { x: "2" }])).toBe(true);
  });
  it("only guards plain same-tab clicks to another page of this site", () => {
    const e = { button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, defaultPrevented: false };
    const here = { origin: "https://erp.test", pathname: "/inventory", search: "" };
    const a = (href: string, extra: Partial<{ target: string; hasDownload: boolean }> = {}) => ({ href, target: "", hasDownload: false, ...extra });
    expect(isGuardedLinkClick(e, a("https://erp.test/fulfillments"), here)).toBe(true);
    expect(isGuardedLinkClick({ ...e, ctrlKey: true }, a("https://erp.test/fulfillments"), here)).toBe(false);
    expect(isGuardedLinkClick(e, a("https://erp.test/fulfillments", { target: "_blank" }), here)).toBe(false);
    expect(isGuardedLinkClick(e, a("https://other.test/x"), here)).toBe(false);
    expect(isGuardedLinkClick(e, a("https://erp.test/inventory#notes"), here)).toBe(false);
    expect(isGuardedLinkClick(e, a("https://erp.test/file.pdf", { hasDownload: true }), here)).toBe(false);
  });
});

describe("remembered filters", () => {
  const spec = {
    status: { default: "all", allowed: ["all", "open", "closed"], label: (v: string) => `Status ${v}` },
    size: { default: "50", allowed: ["25", "50", "100"], label: (v: string) => `${v} rows per page` },
    q: { default: "" },
    page: { default: "1" },
  } satisfies FilterSpec;

  it("stores only non-default switches, filters, sort and page size: never search text or page", () => {
    expect(toStored({ status: "open", size: "50", q: "secret words", page: "3" }, spec)).toEqual({ status: "open" });
    expect(parseStored(JSON.stringify({ status: "closed", size: "100", q: "x", page: "2" }), spec)).toEqual({ status: "closed", size: "100" });
  });
  it("ignores invalid or broken stored values", () => {
    expect(parseStored(JSON.stringify({ status: "deleted", size: "7" }), spec)).toBeNull();
    expect(parseStored("{not json", spec)).toBeNull();
    expect(parseStored(JSON.stringify(["open"]), spec)).toBeNull();
  });
  it("restores only when the address has none of the filters (explicit parameters win)", () => {
    expect(shouldRestore(new URLSearchParams(""), spec)).toBe(true);
    expect(shouldRestore(new URLSearchParams("tab=x"), spec)).toBe(true);
    expect(shouldRestore(new URLSearchParams("status=open"), spec)).toBe(false);
  });
  it("is keyed per user and page, summarizes what came back, and survives storage errors", () => {
    expect(storageKey("u1", "purchase-orders")).toBe("kcg.filters.u1.purchase-orders");
    expect(restoredSummary({ status: "open", size: "100" }, spec)).toBe("Status open, 100 rows per page");
    const broken = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("full");
      },
      removeItem: () => {
        throw new Error("blocked");
      },
    };
    expect(readStorage(broken, "k")).toBeNull();
    expect(() => writeStorage(broken, "k", { status: "open" })).not.toThrow();
  });
  it("page size options are 25 / 50 / 100 plus the table's own default", () => {
    expect(pageSizeOptions(50)).toEqual([25, 50, 100]);
    expect(pageSizeOptions(20)).toEqual([20, 25, 50, 100]);
  });
});

describe("error reference codes and the log line", () => {
  it("server errors use the first 8 characters of the digest; browser errors get a random code", () => {
    expect(codeFromDigest("3f9a2c71b0-extra")).toBe("3F9A2C71");
    expect(codeFromDigest("abc")).toBeNull();
    expect(codeFromDigest(undefined)).toBeNull();
    expect(randomCode()).toMatch(CODE_RE);
    expect(randomCode(() => 0)).toBe("AAAAAAAA");
  });
  it("sanitizes emails, long numbers, tokens, query strings and control characters", () => {
    const m = sanitizeMessage("Failed for pat@example.test order 123456 token eyJhbGciOi.eyJzdWIi.c2lnbmF0dXJl key sk_live_abcdefghij at /x?secret=1\nnext\u0007line");
    expect(m).not.toMatch(/@|123456|eyJ|sk_live|secret=|\n|\u0007/);
    expect(m).toContain("[email]");
    expect(m).toContain("[n]");
    expect(m).toContain("[token]");
    expect(sanitizeMessage("x".repeat(500)).length).toBeLessThanOrEqual(200);
    expect(cleanPath("/orders/5?email=a@b.test#top")).toBe("/orders/5");
  });
  it("accepts exactly code, path and message", () => {
    const ok = { code: "AB12CD34", path: "/orders", message: "Oops" };
    expect(parseClientError(ok)).toEqual(ok);
    expect(parseClientError({ ...ok, extra: 1 })).toBeNull();
    expect(parseClientError({ code: "AB12", path: "/orders", message: "x" })).toBeNull();
    expect(parseClientError({ ...ok, code: "AB12-D34" })).toBeNull();
    expect(parseClientError({ ...ok, path: "/orders?x=1" })).toBeNull();
    expect(parseClientError({ ...ok, path: "orders" })).toBeNull();
    expect(parseClientError({ ...ok, path: `/${"a".repeat(130)}` })).toBeNull();
    expect(parseClientError({ ...ok, message: "m".repeat(201) })).toBeNull();
    expect(parseClientError([ok])).toBeNull();
    expect(parseClientError(null)).toBeNull();
  });
  it("writes one line with a sanitized path and message", () => {
    const line = logLine({ code: "AB12CD34", path: "/fulfillments/987654321", message: "Bad\nthing for pat@example.test" });
    expect(line).toBe("client-error code=AB12CD34 path=/fulfillments/[n] message=Bad thing for [email]");
    expect(line.split("\n")).toHaveLength(1);
  });
});
