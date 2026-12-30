// @vitest-environment node
// Product descriptions up to 500 characters (invented data: "Product A",
// "Store A"). Pure: trimming, the 500 limit and its counter, the "…" above
// 500, and the shared constant being the only place the number is defined.
// The PDF prints a full 500-character description with no "…" and shortens
// a longer one; rows with long descriptions break between rows, never
// through one (checked on the rendered pages). The pre-flight warns over 500.
import { describe, expect, it } from "vitest";
import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { renderToBuffer } from "@react-pdf/renderer";
import { readFileSync } from "node:fs";
import { PRODUCT_DESCRIPTION_MAX, isOverLimit, limitCounter, shortenTo, trimmedLength } from "@/lib/descriptionLimit";
import {
  pdfDescription, preflight, preflightSummary,
  type LineSheetLine, type LineSheetWithLines, type ProductContent,
} from "@/lib/retail/lineSheets";
import { LineSheetPdfDocument } from "@/lib/pdf/lineSheetPdf";
import { LineSheetPreflightPanel } from "@/components/retail/LineSheetPreflight";
import { pdfPageTexts } from "./helpers/pdfPages";

const words = (n: number) => {
  // Realistic words, exactly n characters.
  let s = "";
  const pool = ["fresh", "mint", "small", "batch", "gentle", "clean", "daily", "bright", "natural", "smooth"];
  for (let i = 0; s.length < n; i++) s += (s ? " " : "") + pool[i % pool.length];
  return s.slice(0, n).trimEnd().padEnd(n, "x");
};
const D500 = words(500);
const D560 = words(560);

const line = (over: Partial<LineSheetLine> = {}): LineSheetLine => ({
  line_number: 1, product_id: "p-a", name: "Product A", description: null, size_text: "4 oz", case_pack_text: "12 per case", wholesale_price: "6", msrp: "12", photo_asset_id: null, ...over,
});
function sheet(lines: LineSheetLine[], over: Partial<LineSheetWithLines> = {}): LineSheetWithLines {
  return {
    id: "sample", name: "Spring Wholesale", company_profile_id: "biz-a", retailer_id: null, prepared_for: "Store A", price_basis: "standard",
    standard_wholesale_percent: "50", show_margin: false, minimum_order_text: "$150 opening order", lead_time_text: "Ships in 5 business days",
    payment_terms_text: "Net 30", contact_name: "Company A", contact_email: "orders@company-a.example.test", contact_phone: "(555) 010-0100",
    notes: "Samples available on request.",
    company_snapshot: {
      display_name: "Company A", legal_name: "Company A LLC", address_line1: "100 Example Street", address_line2: null, city: "Testville", state: "DE",
      zip: "19700", country: "United States", phone: "(555) 010-0100", email: "orders@company-a.example.test", website: "https://company-a.example.test",
      logo_path: null, accent_color: "#1a472a",
    },
    prices_saved_at: "2026-11-17T15:00:00Z", created_by_name: null, deleted_at: null, last_downloaded_at: null,
    created_at: "2026-11-17T15:00:00Z", updated_at: "2026-11-17T15:00:00Z",
    lines, ...over,
  };
}

// Expands the PDF element tree (function components called with their props) and collects each Text's string.
function pdfTexts(node: ReactNode, out: string[] = []): string[] {
  if (node === null || node === undefined || typeof node === "boolean") return out;
  if (Array.isArray(node)) {
    for (const n of node) pdfTexts(n, out);
    return out;
  }
  if (!isValidElement(node)) return out;
  const el = node as ReactElement<{ children?: ReactNode }>;
  if (typeof el.type === "function") return pdfTexts((el.type as (p: unknown) => ReactNode)(el.props), out);
  if (el.type === "TEXT") {
    const flat: string[] = [];
    const walk = (c: ReactNode) => {
      if (typeof c === "string" || typeof c === "number") flat.push(String(c));
      else if (Array.isArray(c)) c.forEach(walk);
    };
    walk(el.props.children);
    out.push(flat.join("").replace(/\u200b/g, ""));
  }
  pdfTexts(el.props.children, out);
  return out;
}

describe("the 500-character limit", () => {
  it("counts characters after trimming surrounding whitespace", () => {
    expect(trimmedLength("  Fresh mint.  ")).toBe(11);
    expect(trimmedLength(null)).toBe(0);
    expect(isOverLimit(`  ${D500}  `)).toBe(false);
    expect(isOverLimit(D500 + "x")).toBe(true);
    expect(PRODUCT_DESCRIPTION_MAX).toBe(500);
  });
  it("the counter reads \"212 / 500\" with a message at and over the limit", () => {
    expect(limitCounter(words(212))).toMatchObject({ text: "212 / 500", state: "ok", message: null });
    expect(limitCounter(D500)).toMatchObject({ text: "500 / 500", state: "at_limit", message: "Limit reached: 500 characters." });
    expect(limitCounter(D500 + "a")).toMatchObject({ text: "501 / 500", state: "over", message: "1 character over the 500 limit. Shorten it to save." });
    expect(limitCounter(D560).message).toBe("60 characters over the 500 limit. Shorten it to save.");
  });
  it("up to 500 is kept whole; above 500 is the first 500 ending with \"…\"", () => {
    expect(shortenTo("  Fresh mint.  ")).toBe("Fresh mint.");
    expect(shortenTo(D500)).toBe(D500);
    expect(shortenTo(` ${D500}\n`)).toBe(D500);
    const cut = shortenTo(D560);
    expect(cut.endsWith("…")).toBe(true);
    expect(cut.slice(0, -1)).toBe(D560.slice(0, 500).trimEnd());
    expect(pdfDescription(D560)).toBe(cut);
    expect(pdfDescription(null)).toBe("");
  });
});

describe("the PDF", () => {
  it("prints a full 500-character description without \"…\" and a longer one shortened", () => {
    const s = sheet([line({ description: D500 }), line({ line_number: 2, product_id: "p-b", name: "Product B", description: D560 })]);
    const texts = pdfTexts(createElement(LineSheetPdfDocument, { sheet: s, logoDataUri: null, photos: {}, retailerName: null }));
    expect(texts).toContain(D500);
    expect(texts).toContain(`${D560.slice(0, 500).trimEnd()}…`);
    expect(texts.some((t) => t.startsWith(D560.slice(0, 500)) && t.length > 501)).toBe(false);
  });
  it("long descriptions never overlap the next row or split across a page", async () => {
    const lines = Array.from({ length: 14 }, (_, i) =>
      line({ line_number: i + 1, product_id: `p-${i}`, name: `Product ${String.fromCharCode(65 + i)}`, description: i % 3 === 0 ? "Short." : `${D500.slice(0, 490)} end${String.fromCharCode(65 + i)}x` }),
    );
    const s = sheet(lines);
    const pages = await pdfPageTexts(Buffer.from(await renderToBuffer(createElement(LineSheetPdfDocument, { sheet: s, logoDataUri: null, photos: {}, retailerName: null }) as never)));
    expect(pages.length).toBeGreaterThan(1);
    for (const l of lines) {
      const startPage = pages.findIndex((t) => t.includes(`${l.name} `));
      const endText = l.description === "Short." ? "Short." : `end${l.name.slice(-1)}x`;
      expect(pages.findIndex((t) => t.includes(`${l.name} `) && t.includes(endText)), l.name).toBe(startPage);
    }
  }, 60_000);
});

describe("pre-flight", () => {
  it("warns about descriptions over 500 with a link to each product; at 500 there's no warning", () => {
    const content = (id: string, description: string): ProductContent => ({ product_id: id, formulation_product_id: `fp-${id}`, description, photo_asset_id: "photo", photo_title: "Photo" });
    const lines = [line(), line({ line_number: 2, product_id: "p-b", name: "Product B" }), line({ line_number: 3, product_id: "p-c", name: "Product C" })];
    const p = preflight(lines, new Map([["p-a", content("p-a", D560)], ["p-b", content("p-b", ` ${D500} `)], ["p-c", content("p-c", D560 + D560)]]));
    expect(p.longDescription.map((x) => x.name)).toEqual(["Product A", "Product C"]);
    expect(preflightSummary(p)).toBe("2 descriptions are over 500 characters and will be shortened");
    const html = renderToStaticMarkup(createElement(LineSheetPreflightPanel, { check: p }));
    expect(html).toContain("2 descriptions are over 500 characters and will be shortened. You can still download the PDF.");
    const block = html.slice(html.indexOf('data-testid="ls-long-description"'));
    expect((block.match(/href="\/growth\/marketing\?tab=products"/g) ?? []).length).toBe(2);
    expect(block).toContain("Product A");
    expect(block).toContain("Product C");
    const one = preflight([line()], new Map([["p-a", content("p-a", D560)]]));
    expect(preflightSummary(one)).toBe("1 description is over 500 characters and will be shortened");
    // A per-sheet override is what prints, so it's what's checked.
    const overridden = preflight([line({ description: "Short override.", description_override: true } as Partial<LineSheetLine>)], new Map([["p-a", content("p-a", D560)]]));
    expect(overridden.longDescription).toEqual([]);
  });
});

describe("one shared limit", () => {
  it("PRODUCT_DESCRIPTION_MAX is the only place the number is defined", () => {
    const def = readFileSync("src/lib/descriptionLimit.ts", "utf8");
    expect(def).toMatch(/export const PRODUCT_DESCRIPTION_MAX = 500;/);
    // The places that handle product descriptions use the constant, not a number.
    const files = [
      "src/lib/descriptionLimit.ts",
      "src/lib/retail/lineSheets.ts",
      "src/lib/pdf/lineSheetPdf.tsx",
      "src/components/retail/LineSheetPreflight.tsx",
      "src/components/retail/LineSheetBuilder.tsx",
      "src/components/ui/CharCounter.tsx",
      "src/components/growth/MarketingTabs.tsx",
      "src/lib/growth/marketingService.ts",
    ];
    for (const f of files) {
      const src = readFileSync(f, "utf8");
      const hits = src.split("\n").filter((l) => /descri/i.test(l) && /\b(300|500)\b/.test(l) && !/PRODUCT_DESCRIPTION_MAX = 500/.test(l));
      expect(hits, f).toEqual([]);
    }
    expect(readFileSync("src/lib/growth/marketingService.ts", "utf8")).toContain('textField(input, "short_description", PRODUCT_DESCRIPTION_MAX');
  });
});
