// @vitest-environment node
// Product descriptions up to 300 characters (invented data: "Product A",
// "Store A"). Pure: trimming, the 300 limit and its counter, the "…" above
// 300, and row height growing with the description (short rows stay photo
// height). The PDF prints a full 300-character description with no "…" and
// shortens a longer one; rows with long descriptions still break between
// rows (the rendered page count matches the planned one). The pre-flight
// warns about descriptions over 300 with a link to each product.
import { describe, expect, it } from "vitest";
import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { renderToBuffer } from "@react-pdf/renderer";
import { DESCRIPTION_MAX, isOverLimit, limitCounter, shortenTo, trimmedLength } from "@/lib/descriptionLimit";
import {
  LS, lineRowHeight, paginateLineSheet, pdfDescription, preflight, preflightSummary, productColumnWidth, wrapWordsCount,
  type LineSheetLine, type LineSheetWithLines, type ProductContent,
} from "@/lib/retail/lineSheets";
import { LineSheetPdfDocument } from "@/lib/pdf/lineSheetPdf";
import { LineSheetPreflightPanel } from "@/components/retail/LineSheetPreflight";

const words = (n: number) => {
  // Realistic words, exactly n characters.
  let s = "";
  const pool = ["fresh", "mint", "small", "batch", "gentle", "clean", "daily", "bright", "natural", "smooth"];
  for (let i = 0; s.length < n; i++) s += (s ? " " : "") + pool[i % pool.length];
  return s.slice(0, n).trimEnd().padEnd(n, "x");
};
const D300 = words(300);
const D360 = words(360);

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

describe("the 300-character limit", () => {
  it("counts characters after trimming surrounding whitespace", () => {
    expect(trimmedLength("  Fresh mint.  ")).toBe(11);
    expect(trimmedLength(null)).toBe(0);
    expect(isOverLimit(`  ${D300}  `)).toBe(false);
    expect(isOverLimit(D300 + "x")).toBe(true);
    expect(DESCRIPTION_MAX).toBe(300);
  });
  it("the counter reads \"212 / 300\" with a message at and over the limit", () => {
    expect(limitCounter(words(212))).toMatchObject({ text: "212 / 300", state: "ok", message: null });
    expect(limitCounter(D300)).toMatchObject({ text: "300 / 300", state: "at_limit", message: "Limit reached: 300 characters." });
    expect(limitCounter(D300 + "a")).toMatchObject({ text: "301 / 300", state: "over", message: "1 character over the 300 limit. Shorten it to save." });
    expect(limitCounter(D360).message).toBe("60 characters over the 300 limit. Shorten it to save.");
  });
  it("up to 300 is kept whole; above 300 is the first 300 ending with \"…\"", () => {
    expect(shortenTo("  Fresh mint.  ")).toBe("Fresh mint.");
    expect(shortenTo(D300)).toBe(D300);
    expect(shortenTo(` ${D300}\n`)).toBe(D300);
    const cut = shortenTo(D360);
    expect(cut.endsWith("…")).toBe(true);
    expect(cut.slice(0, -1)).toBe(D360.slice(0, 300).trimEnd());
    expect(pdfDescription(D360)).toBe(cut);
    expect(pdfDescription(null)).toBe("");
  });
});

describe("row height", () => {
  const w = productColumnWidth(false) - 10;
  it("a short description stays photo height; 300 characters grows the row; longer text is capped at the 300 shown", () => {
    const short = lineRowHeight(line({ description: "Fresh mint, small batch." }), false);
    expect(short).toBe(LS.photo + LS.rowPad);
    const full = lineRowHeight(line({ description: D300 }), false);
    expect(full).toBeGreaterThan(short);
    expect(lineRowHeight(line({ description: D360 }), false)).toBe(lineRowHeight(line({ description: pdfDescription(D360) }), false));
    expect(wrapWordsCount(D300, w, 8)).toBeGreaterThan(4); // the old 4-line cap is gone
    expect(lineRowHeight(line({ description: D300 }), true)).toBeGreaterThanOrEqual(full); // narrower column with Margin
  });
  it("word wrapping never counts fewer lines than a plain character count", () => {
    const perLine = Math.floor(w / (8 * LS.avgChar));
    expect(wrapWordsCount(D300, w, 8)).toBeGreaterThanOrEqual(Math.ceil(300 / perLine));
    expect(wrapWordsCount("x".repeat(perLine * 3), w, 8)).toBe(3);
    expect(wrapWordsCount("one\ntwo", w, 8)).toBe(2);
  });
});

describe("the PDF", () => {
  it("prints a full 300-character description without \"…\" and a longer one shortened", () => {
    const s = sheet([line({ description: D300 }), line({ line_number: 2, product_id: "p-b", name: "Product B", description: D360 })]);
    const texts = pdfTexts(createElement(LineSheetPdfDocument, { sheet: s, logoDataUri: null, photos: {}, retailerName: null }));
    expect(texts).toContain(D300);
    expect(texts).toContain(`${D360.slice(0, 300).trimEnd()}…`);
    expect(texts.some((t) => t.startsWith(D360.slice(0, 300)) && t.length > 301)).toBe(false);
  });
  it("rows with long descriptions break between rows: the rendered pages match the plan", async () => {
    const lines = Array.from({ length: 14 }, (_, i) => line({ line_number: i + 1, product_id: `p-${i}`, name: `Product ${String.fromCharCode(65 + i)}`, description: i % 3 === 0 ? "Short." : D300 }));
    const s = sheet(lines);
    const planned = paginateLineSheet(s, lines, "Store A").length;
    expect(planned).toBeGreaterThan(1);
    const pdf = Buffer.from(await renderToBuffer(createElement(LineSheetPdfDocument, { sheet: s, logoDataUri: null, photos: {}, retailerName: null }) as never)).toString("latin1");
    expect((pdf.match(/\/Type \/Page\b/g) ?? []).length).toBe(planned);
  }, 60_000);
});

describe("pre-flight", () => {
  it("warns about descriptions over 300 with a link to each product; at 300 there's no warning", () => {
    const content = (id: string, description: string): ProductContent => ({ product_id: id, formulation_product_id: `fp-${id}`, description, photo_asset_id: "photo", photo_title: "Photo" });
    const lines = [line(), line({ line_number: 2, product_id: "p-b", name: "Product B" }), line({ line_number: 3, product_id: "p-c", name: "Product C" })];
    const p = preflight(lines, new Map([["p-a", content("p-a", D360)], ["p-b", content("p-b", ` ${D300} `)], ["p-c", content("p-c", D360 + D360)]]));
    expect(p.longDescription.map((x) => x.name)).toEqual(["Product A", "Product C"]);
    expect(preflightSummary(p)).toBe("2 descriptions are over 300 characters and will be shortened");
    const html = renderToStaticMarkup(createElement(LineSheetPreflightPanel, { check: p }));
    expect(html).toContain("2 descriptions are over 300 characters and will be shortened. You can still download the PDF.");
    const block = html.slice(html.indexOf('data-testid="ls-long-description"'));
    expect((block.match(/href="\/growth\/marketing\?tab=products"/g) ?? []).length).toBe(2);
    expect(block).toContain("Product A");
    expect(block).toContain("Product C");
    const one = preflight([line()], new Map([["p-a", content("p-a", D360)]]));
    expect(preflightSummary(one)).toBe("1 description is over 300 characters and will be shortened");
    // A per-sheet override is what prints, so it's what's checked.
    const overridden = preflight([line({ description: "Short override.", description_override: true } as Partial<LineSheetLine>)], new Map([["p-a", content("p-a", D360)]]));
    expect(overridden.longDescription).toEqual([]);
  });
});
