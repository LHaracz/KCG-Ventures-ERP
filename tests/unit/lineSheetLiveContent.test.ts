// @vitest-environment node
// Line sheet PDFs use each product's current photo and description from
// Marketing Hub > Products (invented data: "Product A", "Store A").
// Pure: resolving photo and description (product value, per-sheet override,
// reset, blank), copy keeps nothing frozen, description truncation, image
// formats and the unsupported-format result. Routes (storage and fetch
// mocked, real migrations in PGlite): the PDF uses the current photo and
// description, photos load through signed URLs, a failed photo is logged and
// reported instead of a silent "No photo", and the pre-flight list renders.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const h = vi.hoisted(() => ({ db: null as unknown, pdfProps: [] as Array<Record<string, unknown>>, signed: [] as string[], failPaths: new Set<string>() }));
vi.mock("@/lib/access/api", () => ({ guardApi: async () => null, callerOf: () => ({ user: { id: "u1" }, access: { isAdmin: true } }) }));
vi.mock("@/lib/retail/routeHelpers", async (orig) => ({ ...(await orig<typeof import("@/lib/retail/routeHelpers")>()), retailDb: () => h.db }));
vi.mock("@/lib/pdf/lineSheetPdf", async (orig) => {
  const real = await orig<typeof import("@/lib/pdf/lineSheetPdf")>();
  return {
    ...real,
    LineSheetPdfDocument: (props: Record<string, unknown>) => {
      h.pdfProps.push(props);
      return real.LineSheetPdfDocument(props as Parameters<typeof real.LineSheetPdfDocument>[0]);
    },
  };
});
vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => createElement("a", { href, ...rest }, children) }));

import {
  copyLine, DESCRIPTION_MAX_LINES, imageFormatOf, pdfDescription, preflight, preflightSummary, resolveLineContent, truncateToLines, validateLineSheet, wrapCount,
  type LineSheetLine, type ProductContent,
} from "@/lib/retail/lineSheets";
import { createLineSheet, duplicateLineSheet, getLineSheet, photoDataUri, setSharpLoaderForTests, type LsDb } from "@/lib/retail/lineSheetService";
import { GET as pdfRoute } from "@/app/api/retail/line-sheets/[sheetId]/pdf/route";
import { GET as checkRoute } from "@/app/api/retail/line-sheets/[sheetId]/check/route";
import { LineSheetPreflightPanel } from "@/components/retail/LineSheetPreflight";
import { asOwner, createAccessDb, migration } from "./helpers/accessDb";
import { pgliteSupabase } from "./helpers/pgliteSupabase";

const PNG = new Uint8Array(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"));
const WEBP = new Uint8Array([...Buffer.from("RIFF"), 0, 0, 0, 0, ...Buffer.from("WEBPVP8 ")]);
const line = (over: Partial<LineSheetLine> = {}): LineSheetLine => ({
  line_number: 1, product_id: "p-a", name: "Product A", description: null, size_text: null, case_pack_text: null, wholesale_price: "6", msrp: "12", photo_asset_id: null, ...over,
});
const product: ProductContent = { product_id: "p-a", formulation_product_id: "fp-a", description: "Fresh mint, small batch.", photo_asset_id: "photo-a", photo_title: "Product A jar" };

describe("resolving photo and description", () => {
  it("uses the product's current values by default", () => {
    expect(resolveLineContent(line(), product)).toEqual({ description: "Fresh mint, small batch.", photo_asset_id: "photo-a", descriptionSource: "product", photoSource: "product" });
  });
  it("a per-sheet override wins; resetting (override off) goes back to the product", () => {
    const o = line({ description: "Only for Store A", description_override: true, photo_asset_id: "photo-b", photo_override: true });
    expect(resolveLineContent(o, product)).toMatchObject({ description: "Only for Store A", photo_asset_id: "photo-b", descriptionSource: "override", photoSource: "override" });
    const reset = { ...o, description_override: false, photo_override: false };
    expect(resolveLineContent(reset, product)).toMatchObject({ description: "Fresh mint, small batch.", photo_asset_id: "photo-a" });
  });
  it("a blank override falls back; a stale copy without the override flag is never used", () => {
    expect(resolveLineContent(line({ description: "   ", description_override: true }), product).description).toBe("Fresh mint, small batch.");
    expect(resolveLineContent(line({ description: "Old text from last year", photo_asset_id: "old-photo" }), product)).toMatchObject({ description: "Fresh mint, small batch.", photo_asset_id: "photo-a" });
    expect(resolveLineContent(line(), null)).toMatchObject({ description: null, photo_asset_id: null, descriptionSource: "none", photoSource: "none" });
    // A line with no product keeps its own text.
    expect(resolveLineContent(line({ product_id: null, description: "Custom bundle" }), product)).toMatchObject({ description: "Custom bundle", descriptionSource: "line" });
  });
  it("validation keeps overrides only with a value; older callers' values count as overrides", () => {
    const base = { name: "Sheet", company_profile_id: "11111111-1111-4111-8111-111111111111", price_basis: "standard", standard_wholesale_percent: "50" };
    const r = validateLineSheet({ ...base, lines: [
      { product_id: "22222222-2222-4222-8222-222222222222", name: "A", description: "", description_override: true },
      { product_id: "22222222-2222-4222-8222-222222222222", name: "B", description: "Own text", description_override: true },
      { product_id: "22222222-2222-4222-8222-222222222222", name: "C", description: "Legacy text" },
    ] });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.lines.map((l) => l.description_override)).toEqual([false, true, true]);
  });
});

describe("copy", () => {
  it("keeps overrides and drops frozen product copies", () => {
    expect(copyLine(line({ description: "Stale copy", photo_asset_id: "old-photo" }))).toMatchObject({ description: null, photo_asset_id: null, description_override: false, photo_override: false });
    expect(copyLine(line({ description: "Mine", description_override: true }))).toMatchObject({ description: "Mine", description_override: true });
    expect(copyLine(line({ product_id: null, description: "Custom" }))).toMatchObject({ description: "Custom" });
  });
});

describe("description truncation", () => {
  it("at most 4 wrapped lines with a trailing ellipsis; short text is unchanged", () => {
    expect(truncateToLines("Short and sweet.", 200, 8)).toBe("Short and sweet.");
    const long = "Fresh mint gum made in small batches with xylitol and natural flavors. ".repeat(12);
    const t = pdfDescription(long, false);
    expect(t.endsWith("…")).toBe(true);
    expect(wrapCount(t, 200, 8)).toBeLessThanOrEqual(DESCRIPTION_MAX_LINES * 2); // width differs; bound is generous here
    const w = 300;
    const cut = truncateToLines(long, w, 8);
    expect(wrapCount(cut, w, 8)).toBeLessThanOrEqual(DESCRIPTION_MAX_LINES);
    expect(truncateToLines("one\ntwo\nthree\nfour\nfive", 300, 8)).toBe("one\ntwo\nthree\nfour…");
    expect(truncateToLines(null, 300, 8)).toBe("");
  });
});

describe("image formats", () => {
  afterEach(() => setSharpLoaderForTests(async () => ((await import("sharp")) as unknown as { default: never }).default));
  it("detects JPG, PNG, WebP, GIF and HEIC from the file's bytes", () => {
    expect(imageFormatOf(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe("jpeg");
    expect(imageFormatOf(PNG)).toBe("png");
    expect(imageFormatOf(WEBP)).toBe("webp");
    expect(imageFormatOf(new Uint8Array(Buffer.from("GIF89a....")))).toBe("gif");
    expect(imageFormatOf(new Uint8Array([0, 0, 0, 24, ...Buffer.from("ftypheic")]))).toBe("heic");
    expect(imageFormatOf(new Uint8Array(Buffer.from("hello")))).toBe("unknown");
  });
  it("JPG and PNG embed even without the image library; others are reported as unsupported", async () => {
    setSharpLoaderForTests(async () => null);
    const png = await photoDataUri(PNG);
    expect("uri" in png && png.uri.startsWith("data:image/png;base64,")).toBe(true);
    expect(await photoDataUri(WEBP)).toEqual({ problem: "unsupported", format: "webp" });
  });
  it("with the image library, photos are downscaled to JPEG", async () => {
    const r = await photoDataUri(PNG);
    expect("uri" in r && r.uri.startsWith("data:image/jpeg;base64,")).toBe(true);
  });
});

describe("pre-flight", () => {
  it("lists products with no photo or description and says so in one line", () => {
    const lines = [line(), line({ line_number: 2, product_id: "p-b", name: "Product B" }), line({ line_number: 3, product_id: "p-c", name: "Product C" })];
    const products = new Map<string, ProductContent>([
      ["p-a", product],
      ["p-b", { product_id: "p-b", formulation_product_id: "fp-b", description: "Spray", photo_asset_id: null, photo_title: null }],
    ]);
    const p = preflight(lines, products);
    expect(p.missingPhoto.map((x) => x.name)).toEqual(["Product B", "Product C"]);
    expect(p.missingDescription.map((x) => x.name)).toEqual(["Product C"]);
    expect(preflightSummary(p)).toBe("2 products have no photo, 1 has no description");
    expect(preflightSummary(preflight([line()], new Map([["p-a", product]])))).toBe("");
    const html = renderToStaticMarkup(createElement(LineSheetPreflightPanel, { check: p }));
    expect(html).toContain("2 products have no photo, 1 has no description. You can still download the PDF.");
    expect(html).toContain('href="/growth/marketing?tab=products"');
    expect(renderToStaticMarkup(createElement(LineSheetPreflightPanel, { check: preflight([line()], new Map([["p-a", product]])) }))).toBe("");
  });
});

// ---- Routes against the real migrations -----------------------------------------------------------
let pg: PGlite;
let biz: string;
let prodA: string;
let prodB: string;
let fpA: string;
const q = async <T>(sql: string, p: unknown[] = []) => (await pg.query<T>(sql, p)).rows;
const asset = async (title: string, path: string, mime = "image/png") =>
  (await q<{ id: string }>(`insert into marketing_assets (title, source, file_path, mime_type, size_bytes, status) values ($1, 'upload', $2, $3, 100, 'ready') returning id`, [title, path, mime]))[0].id;

describe("routes", () => {
  beforeEach(async () => {
    ({ pg } = await createAccessDb());
    await asOwner(pg);
    await pg.exec(`
      alter table products add column if not exists unit text;
      alter table products add column if not exists sale_price_per_unit numeric;
      alter table products add column if not exists deleted_at timestamptz;
      alter table products add column if not exists is_microgreen boolean default false;
    `);
    for (const f of ["formulation.sql", "procurement_suppliers.sql", "retail_invoices.sql", "marketing_sales.sql", "line_sheet_live_product_content.sql"]) await pg.exec(migration(f));
    const client = pgliteSupabase(pg) as unknown as Record<string, unknown>;
    h.signed = [];
    h.failPaths = new Set();
    client.storage = {
      from: (bucket: string) => ({
        createSignedUrl: async (path: string, seconds: number) => {
          h.signed.push(`${bucket}/${path}:${seconds}`);
          return { data: { signedUrl: `https://storage.example.test/sign/${bucket}/${path}?token=t` }, error: null };
        },
        download: async () => {
          throw new Error("private bucket: use signed URLs");
        },
      }),
    };
    h.db = client;
    h.pdfProps = [];
    // Only storage URLs are faked; anything else (the PDF library loads its own files) goes through.
    const realFetch = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!url.startsWith("https://storage.example.test/")) return realFetch(input, init);
      return [...h.failPaths].some((p) => url.includes(p)) ? new Response("nope", { status: 500 }) : new Response(url.includes("webp") ? WEBP : PNG, { status: 200 });
    });
    biz = (await q<{ id: string }>(`select id from company_profiles where display_name = 'BotanIQals'`))[0].id;
    prodA = (await q<{ id: string }>(`insert into products (name, sale_price_per_unit) values ('Product A', 12) returning id`))[0].id;
    prodB = (await q<{ id: string }>(`insert into products (name, sale_price_per_unit) values ('Product B', 9) returning id`))[0].id;
    fpA = (await q<{ id: string }>(`insert into formulation_products (name, product_id, status) values ('Product A', $1, 'active') returning id`, [prodA]))[0].id;
    await q(`insert into formulation_products (name, product_id, status) values ('Product B', $1, 'active')`, [prodB]);
  }, 120_000);
  afterEach(() => vi.unstubAllGlobals());

  const makeSheet = async () =>
    (await createLineSheet(h.db as LsDb, {
      name: "Spring Wholesale", company_profile_id: biz, price_basis: "standard", standard_wholesale_percent: "50",
      // Saved before Marketing Hub had a photo or description (the reported case).
      lines: [{ product_id: prodA, name: "Product A", wholesale_price: "6", msrp: "12" }, { product_id: prodB, name: "Product B", wholesale_price: "4.5", msrp: "9" }],
    }, "Test Admin")).id;
  const ctx = (id: string) => ({ params: Promise.resolve({ sheetId: id }) });
  const req = (id: string, path = "pdf") => new Request(`http://test.local/api/retail/line-sheets/${id}/${path}?disposition=inline`);

  it("a copy made before the photo and description were added uses the current ones, through signed URLs", async () => {
    const original = await makeSheet();
    const copy = (await duplicateLineSheet(h.db as LsDb, original, "Test Admin")).id;
    expect((await getLineSheet(h.db as LsDb, copy)).name).toBe("Spring Wholesale (copy)");
    // Added in Marketing Hub > Products afterwards.
    const photo = await asset("Product A jar", "photos/product-a.png");
    await q(`insert into marketing_product_profiles (formulation_product_id, short_description, primary_asset_id) values ($1, 'Fresh mint, small batch.', $2)`, [fpA, photo]);
    const res = await pdfRoute(req(copy), ctx(copy));
    expect(res.status).toBe(200);
    const props = h.pdfProps.at(-1)!;
    const sheet = props.sheet as { lines: LineSheetLine[] };
    expect(sheet.lines[0]).toMatchObject({ name: "Product A", description: "Fresh mint, small batch.", photo_asset_id: photo, wholesale_price: "6.0000", msrp: "12.0000" }); // saved prices unchanged
    expect((props.photos as Record<string, string>)[photo]).toMatch(/^data:image\//);
    expect(sheet.lines[1]).toMatchObject({ name: "Product B", description: null, photo_asset_id: null });
    expect(h.signed).toEqual(["marketing-assets/photos/product-a.png:120"]);
  });

  it("a photo that fails to load is logged once (product id only) and reported, not silently replaced", async () => {
    const id = await makeSheet();
    const broken = await asset("Product A jar", "photos/broken.png");
    await q(`insert into marketing_product_profiles (formulation_product_id, short_description, primary_asset_id) values ($1, 'Fresh mint', $2)`, [fpA, broken]);
    h.failPaths.add("broken");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      expect((await pdfRoute(req(id), ctx(id))).status).toBe(200);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0][0])).toBe(`[line-sheet] photo not used for product ${prodA}: failed`);
      warn.mockClear();
      const check = await (await checkRoute(req(id, "check"), ctx(id))).json();
      expect(check.photoProblems).toEqual([{ line_number: 1, name: "Product A", product_id: prodA, formulation_product_id: fpA, reason: "failed", format: null }]);
      expect(check.missingPhoto.map((x: { name: string }) => x.name)).toEqual(["Product B"]);
      expect(check.missingDescription.map((x: { name: string }) => x.name)).toEqual(["Product B"]);
      const html = renderToStaticMarkup(createElement(LineSheetPreflightPanel, { check }));
      expect(html).toContain("1 product has no photo, 1 has no description, 1 photo couldn&#x27;t be used");
      expect(html).toContain("the photo couldn&#x27;t be loaded");
    } finally {
      warn.mockRestore();
    }
  });

  it("unsupported formats are reported with their name when the image library can't convert them", async () => {
    setSharpLoaderForTests(async () => null);
    try {
      const id = await makeSheet();
      const webp = await asset("Product A webp", "photos/product-a.webp", "image/webp");
      await q(`insert into marketing_product_profiles (formulation_product_id, short_description, primary_asset_id) values ($1, 'Fresh mint', $2)`, [fpA, webp]);
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const check = await (await checkRoute(req(id, "check"), ctx(id))).json();
      warn.mockRestore();
      expect(check.photoProblems[0]).toMatchObject({ reason: "unsupported", format: "webp" });
      expect(renderToStaticMarkup(createElement(LineSheetPreflightPanel, { check }))).toContain("WebP isn&#x27;t supported, upload a JPG or PNG");
    } finally {
      setSharpLoaderForTests(async () => ((await import("sharp")) as unknown as { default: never }).default);
    }
  });
});
