// @vitest-environment node
// Line sheet page breaks come from the real rendered layout (react-pdf to a
// buffer, then the text on each page with pdfjs). Invented products and text.
// A sheet that fits is one page; rows never split across pages; the Terms and
// Contact box is one block that follows the last row when it fits and
// otherwise moves whole to the next page; continuation pages repeat the
// table header under a "(continued)" heading.
import { beforeAll, describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToBuffer } from "@react-pdf/renderer";
import sharp from "sharp";
import { LineSheetPdfDocument } from "@/lib/pdf/lineSheetPdf";
import type { LineSheetLine, LineSheetWithLines } from "@/lib/retail/lineSheets";
import { pdfPageTexts } from "./helpers/pdfPages";

const POOL = ["fresh", "mint", "small", "batch", "gentle", "clean", "daily", "bright", "natural", "smooth"];
/** About n characters of plain words, ending with a unique marker so the end of each description can be found. */
const desc = (n: number, marker: string) => {
  let s = "";
  for (let i = 0; s.length < n - marker.length - 1; i++) s += (s ? " " : "") + POOL[i % POOL.length];
  return `${s.slice(0, n - marker.length - 1).trimEnd()} ${marker}`;
};
const LETTERS = "ABCDEFGHIJKLMNOPQRST";
let photo = "";

function sheet(lens: number[], over: Partial<LineSheetWithLines> = {}, withPhotos = true): { s: LineSheetWithLines; photos: Record<string, string> } {
  const lines: LineSheetLine[] = lens.map((n, i) => ({
    line_number: i + 1,
    product_id: `p-${i}`,
    name: `Product ${LETTERS[i]}`,
    description: desc(n, `end${LETTERS[i]}x`),
    size_text: "4 oz",
    case_pack_text: "12 per case",
    wholesale_price: "6",
    msrp: "12",
    photo_asset_id: withPhotos ? `ph-${i}` : null,
  }));
  const s = {
    id: "sample", name: "Spring Wholesale", company_profile_id: "biz-a", retailer_id: null, prepared_for: "Store A", price_basis: "standard",
    standard_wholesale_percent: "50", show_margin: false, minimum_order_text: "$150 opening order", lead_time_text: "Ships in 5 business days",
    payment_terms_text: "Net 30", contact_name: "Company A", contact_email: "orders@company-a.example.test", contact_phone: "(555) 010-0100", notes: null,
    company_snapshot: {
      display_name: "Company A", legal_name: "Company A LLC", address_line1: "100 Example Street", address_line2: null, city: "Testville", state: "DE",
      zip: "19700", country: "United States", phone: "(555) 010-0100", email: "orders@company-a.example.test", website: "https://company-a.example.test",
      logo_path: null, accent_color: "#1a472a",
    },
    prices_saved_at: "2026-11-17T15:00:00Z", created_by_name: null, deleted_at: null, last_downloaded_at: null,
    created_at: "2026-11-17T15:00:00Z", updated_at: "2026-11-17T15:00:00Z",
    lines, ...over,
  } as LineSheetWithLines;
  return { s, photos: withPhotos ? Object.fromEntries(lines.map((l) => [l.photo_asset_id!, photo])) : {} };
}
async function render(lens: number[], over: Partial<LineSheetWithLines> = {}, withPhotos = true) {
  const { s, photos } = sheet(lens, over, withPhotos);
  const buf = Buffer.from(await renderToBuffer(createElement(LineSheetPdfDocument, { sheet: s, logoDataUri: null, photos, retailerName: null }) as never));
  return pdfPageTexts(buf);
}
/** The page (0-based) each product's name and the end of its description are on; they must match (no split row). */
function rowPages(pages: string[], count: number) {
  return Array.from({ length: count }, (_, i) => {
    const start = pages.findIndex((t) => t.includes(`Product ${LETTERS[i]} `));
    const end = pages.findIndex((t) => t.includes(`end${LETTERS[i]}x`));
    expect(start, `Product ${LETTERS[i]} starts and ends on the same page`).toBe(end);
    expect(start).toBeGreaterThanOrEqual(0);
    return start;
  });
}
// The box's headings are letter-spaced in the PDF, so the extracted text reads "T E R M S".
const TERMS_PARTS = ["T E R M S", "Minimum order", "$150 opening order", "Payment terms", "Net 30", "C O N T A C T", "Prices in USD"];
const termsPage = (pages: string[]) => {
  const where = TERMS_PARTS.map((t) => pages.findIndex((p) => p.includes(t)));
  expect(new Set(where).size, "the Terms box is whole, on one page").toBe(1);
  return where[0];
};

beforeAll(async () => {
  const png = await sharp({ create: { width: 200, height: 200, channels: 3, background: "#88aa88" } }).png().toBuffer();
  photo = `data:image/png;base64,${png.toString("base64")}`;
});

describe("line sheet page breaks", () => {
  it("five products with 250 to 400 character descriptions and photos fit on one page, with the Terms box and footer", async () => {
    const pages = await render([250, 290, 330, 370, 400]);
    expect(pages).toHaveLength(1);
    expect(rowPages(pages, 5)).toEqual([0, 0, 0, 0, 0]);
    expect(termsPage(pages)).toBe(0);
    expect(pages[0]).toContain("Company A LLC · Wholesale line sheet");
    expect(pages[0]).toContain("Page 1 of 1");
    expect(pages[0]).not.toContain("(continued)");
  }, 60_000);

  it("five products with 500 character descriptions need two pages; no row splits and the Terms box stays whole", async () => {
    const pages = await render([500, 500, 500, 500, 500]);
    expect(pages).toHaveLength(2);
    const rows = rowPages(pages, 5); // each row whole, on one page
    expect(rows[0]).toBe(0);
    expect(rows).toEqual([...rows].sort()); // in order
    expect(termsPage(pages)).toBe(1);
    expect(pages[1]).toContain("(continued)");
    expect(pages[1]).toContain("Page 2 of 2");
    // The table header repeats only if rows continue onto page 2.
    expect(pages[1].includes("PRODUCT WHOLESALE MSRP")).toBe(rows.includes(1));
  }, 60_000);

  it("a single product is one page", async () => {
    const pages = await render([300]);
    expect(pages).toHaveLength(1);
    expect(rowPages(pages, 1)).toEqual([0]);
    expect(termsPage(pages)).toBe(0);
  }, 60_000);

  it("ten short products break between rows only, and the continuation page repeats the header", async () => {
    const pages = await render(Array.from({ length: 10 }, () => 60));
    expect(pages.length).toBe(2);
    const rows = rowPages(pages, 10);
    expect(rows).toEqual([...rows].sort());
    expect(rows.filter((p) => p === 0).length).toBeGreaterThanOrEqual(6);
    expect(pages[1]).toContain("Wholesale line sheet · Spring Wholesale (continued)");
    expect(pages[1]).toContain("PRODUCT WHOLESALE MSRP");
    expect(termsPage(pages)).toBe(1);
  }, 60_000);

  it("when the last row fits but the Terms box doesn't, the box moves alone (with its heading) to the next page", async () => {
    // Without notes the box fits under the last row: one page.
    const fits = await render([500, 500, 500, 500, 200], { prepared_for: "" }, false);
    expect(fits).toHaveLength(1);
    expect(termsPage(fits)).toBe(0);
    // Longer notes make the box too tall for the space left: it moves alone, the rows stay.
    const notes = "Samples available on request. ".repeat(6).trim();
    const pages = await render([500, 500, 500, 500, 200], { notes, prepared_for: "" }, false);
    expect(pages).toHaveLength(2);
    expect(rowPages(pages, 5)).toEqual([0, 0, 0, 0, 0]);
    expect(termsPage(pages)).toBe(1);
    expect(pages[1]).toContain(notes);
    // Only the Terms box: no product rows and no empty table header on that page.
    expect(pages[1]).not.toMatch(/Product [A-E] /);
    expect(pages[1]).not.toContain("PRODUCT WHOLESALE MSRP");
    expect(pages[1]).toContain("(continued)");
    expect(pages[1]).toContain("Page 2 of 2");
  }, 60_000);
});
