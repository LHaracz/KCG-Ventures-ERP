/**
 * Line sheets (Admin only; the routes check). Server code with the service
 * role. A saved line sheet keeps a copy of the business letterhead and each
 * line's prices; they change only when the builder asks to refresh them.
 * Photos and descriptions are read live from each product's Marketing Hub
 * profile when the PDF is made (a line may override them). Photos come from
 * the private marketing-assets bucket through short-lived signed URLs, on
 * the server only.
 */
import { chooseDocumentSource, documentEmail, profileForCompany, resolveProfiles, type DocumentProfile, type ProfilesSource } from "@/lib/businessProfiles/profile";
import { createElement } from "react";
import { renderToBuffer } from "@react-pdf/renderer";
import { downloadCompanyLogoBytes } from "@/lib/companyLogoStorage";
import { LineSheetPdfDocument } from "@/lib/pdf/lineSheetPdf";
import { loadRetailBootstrap, RetailError, type RetailBootstrap } from "./service";
import { BUSINESS_COLUMNS, type Business } from "./types";
import {
  copyLine,
  imageFormatOf,
  PDF_NATIVE_FORMATS,
  preflight,
  validateLineSheet,
  withLiveContent,
  withProfileContact,
  type ImageFormat,
  type LineSheet,
  type LineSheetCompany,
  type LineSheetLine,
  type LineSheetPreflight,
  type LineSheetWithLines,
  type PhotoProblem,
  type ProductContent,
} from "./lineSheets";

// The retail Db type has no storage; line sheets also read photos.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type LsDb = any;

const SHEET_COLUMNS =
  "id, name, company_profile_id, retailer_id, prepared_for, price_basis, standard_wholesale_percent, show_margin, minimum_order_text, lead_time_text, payment_terms_text, contact_name, contact_email, contact_phone, notes, company_snapshot, prices_saved_at, created_by_name, deleted_at, last_downloaded_at, created_at, updated_at";
const LINE_COLUMNS = "line_number, product_id, name, description, size_text, case_pack_text, wholesale_price, msrp, photo_asset_id, description_override, photo_override";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function fail(error: { message?: string } | null, message: string): never {
  const msg = error?.message ?? "";
  if (/at most 60 products/.test(msg)) throw new RetailError("A line sheet can have at most 60 products.", 400);
  if (/check constraint|violates/.test(msg)) throw new RetailError(`Some details are not valid (${msg.replace(/^.*constraint "([^"]+)".*$/, "$1")}).`, 400);
  throw new Error(msg ? `${message} (${msg})` : message);
}
const idOrThrow = (id: unknown, what: string): string => {
  if (typeof id !== "string" || !UUID.test(id)) throw new RetailError(`Unknown ${what}.`, 404);
  return id;
};

/**
 * The letterhead a line sheet keeps: the business's profile (Business
 * Profiles) once it is complete, the company profile before. Logo and accent
 * color stay with the company profile.
 */
export function companySnapshot(b: Business, profile?: DocumentProfile | null): LineSheetCompany {
  const source = chooseDocumentSource(profile);
  if (source.kind === "profile") {
    const p = source.profile;
    return {
      display_name: p.brand_name!,
      legal_name: p.legal_name!,
      address_line1: p.address_line1,
      address_line2: p.address_line2,
      city: p.city,
      state: p.state,
      zip: p.zip,
      country: p.country,
      phone: p.phone,
      email: documentEmail(p, "line_sheet"),
      website: p.website,
      logo_path: b.logo_path,
      accent_color: b.accent_color,
    };
  }
  return {
    display_name: b.display_name,
    legal_name: b.legal_name,
    address_line1: b.address_line1,
    address_line2: b.address_line2,
    city: b.city,
    state: b.state,
    zip: b.zip,
    country: b.country,
    phone: b.phone,
    email: b.email,
    website: b.website,
    logo_path: b.logo_path,
    accent_color: b.accent_color,
  };
}

export type ProductMarketing = ProductContent;
export type LineSheetBuilderData = RetailBootstrap & {
  prices: Array<{ retailer_id: string; product_id: string; wholesale_price: string | number | null; msrp: string | number | null }>;
  marketing: ProductMarketing[];
  riskyWords: string[];
};

/**
 * Each product's current photo and description from Marketing Hub > Products
 * (the profile's primary photo and short description, or tagline). Products
 * link to Marketing Hub through their Formulation product.
 */
export async function loadProductContent(db: LsDb): Promise<Map<string, ProductContent>> {
  const [fps, profiles, assets] = await Promise.all([
    db.from("formulation_products").select("id, product_id, deleted_at"),
    db.from("marketing_product_profiles").select("formulation_product_id, short_description, tagline, primary_asset_id"),
    db.from("marketing_assets").select("id, title, status, source, mime_type"),
  ]);
  for (const r of [fps, profiles, assets]) if (r.error) fail(r.error, "Could not load product photos and descriptions.");
  const assetById = new Map((assets.data ?? []).map((a: { id: string }) => [a.id, a]));
  const out = new Map<string, ProductContent>();
  for (const fp of (fps.data ?? []) as Array<{ id: string; product_id: string | null; deleted_at: string | null }>) {
    if (!fp.product_id || fp.deleted_at || out.has(fp.product_id)) continue;
    const prof = (profiles.data ?? []).find((p: { formulation_product_id: string }) => p.formulation_product_id === fp.id) as
      | { short_description: string | null; tagline: string | null; primary_asset_id: string | null }
      | undefined;
    const a = prof?.primary_asset_id ? (assetById.get(prof.primary_asset_id) as { id: string; title: string; status: string; source: string; mime_type: string | null } | undefined) : undefined;
    const usable = a && a.status !== "archived" && a.source === "upload" && (a.mime_type ?? "").startsWith("image/");
    const desc = prof?.short_description?.trim() || prof?.tagline?.trim() || null;
    out.set(fp.product_id, { product_id: fp.product_id, formulation_product_id: fp.id, description: desc, photo_asset_id: usable ? a!.id : null, photo_title: usable ? a!.title : null });
  }
  return out;
}

/** Everything the builder needs: retail data, every price list, marketing copy and primary photos by product. */
export async function loadLineSheetBuilder(db: LsDb, profiles?: ProfilesSource): Promise<LineSheetBuilderData> {
  const [boot, prices, content, words] = await Promise.all([
    loadRetailBootstrap(db, profiles),
    db.from("retailer_prices").select("retailer_id, product_id, wholesale_price, msrp"),
    loadProductContent(db),
    db.from("risky_words").select("phrase, archived_at"),
  ]);
  for (const r of [prices, words]) if (r.error) fail(r.error, "Could not load line sheet data.");
  return {
    ...boot,
    prices: prices.data ?? [],
    marketing: [...content.values()].filter((m) => m.description || m.photo_asset_id),
    riskyWords: ((words.data ?? []) as Array<{ phrase: string; archived_at: string | null }>).filter((w) => !w.archived_at).map((w) => w.phrase),
  };
}

export type LineSheetListRow = Pick<LineSheet, "id" | "name" | "company_profile_id" | "retailer_id" | "prepared_for" | "price_basis" | "standard_wholesale_percent" | "created_at" | "deleted_at" | "last_downloaded_at" | "prices_saved_at"> & {
  business_name: string;
  retailer_name: string | null;
  product_count: number;
};

export async function listLineSheets(db: LsDb, opts: { deleted?: boolean } = {}): Promise<LineSheetListRow[]> {
  const [s, l, b, r] = await Promise.all([
    db.from("line_sheets").select(SHEET_COLUMNS),
    db.from("line_sheet_lines").select("line_sheet_id"),
    db.from("company_profiles").select("id, display_name"),
    db.from("retailers").select("id, name"),
  ]);
  for (const x of [s, l, b, r]) if (x.error) fail(x.error, "Could not load line sheets.");
  const counts = new Map<string, number>();
  for (const row of (l.data ?? []) as Array<{ line_sheet_id: string }>) counts.set(row.line_sheet_id, (counts.get(row.line_sheet_id) ?? 0) + 1);
  return ((s.data ?? []) as LineSheet[])
    .filter((x) => !!x.deleted_at === !!opts.deleted)
    .map((x) => ({
      id: x.id,
      name: x.name,
      company_profile_id: x.company_profile_id,
      retailer_id: x.retailer_id,
      prepared_for: x.prepared_for,
      price_basis: x.price_basis,
      standard_wholesale_percent: x.standard_wholesale_percent,
      created_at: x.created_at,
      deleted_at: x.deleted_at,
      last_downloaded_at: x.last_downloaded_at,
      prices_saved_at: x.prices_saved_at,
      business_name: (b.data ?? []).find((y: { id: string }) => y.id === x.company_profile_id)?.display_name ?? "",
      retailer_name: (r.data ?? []).find((y: { id: string }) => y.id === x.retailer_id)?.name ?? null,
      product_count: counts.get(x.id) ?? 0,
    }))
    .sort((a, b2) => (a.created_at < b2.created_at ? 1 : -1));
}

export async function getLineSheet(db: LsDb, id: unknown): Promise<LineSheetWithLines> {
  const sid = idOrThrow(id, "line sheet");
  const { data, error } = await db.from("line_sheets").select(SHEET_COLUMNS).eq("id", sid).maybeSingle();
  if (error) fail(error, "Could not load the line sheet.");
  if (!data) throw new RetailError("Unknown line sheet.", 404);
  const { data: lines, error: le } = await db.from("line_sheet_lines").select(LINE_COLUMNS).eq("line_sheet_id", sid).order("line_number", { ascending: true });
  if (le) fail(le, "Could not load the line sheet.");
  return { ...data, lines: lines ?? [] };
}

/** Validates and checks every reference; returns the row values and lines. */
async function prepare(db: LsDb, input: Record<string, unknown>, profiles?: ProfilesSource) {
  const v = validateLineSheet(input);
  if (!v.ok) throw new RetailError("Some fields are missing or not valid.", 400, v.errors);
  const { sheet, lines } = v.value;
  const { data: biz } = await db.from("company_profiles").select(BUSINESS_COLUMNS).eq("id", sheet.company_profile_id).maybeSingle();
  if (!biz || biz.archived_at) throw new RetailError("Choose a business.", 400, { company_profile_id: "Choose a business." });
  if (sheet.retailer_id) {
    const { data: r } = await db.from("retailers").select("id").eq("id", sheet.retailer_id).maybeSingle();
    if (!r) throw new RetailError("Choose a retailer from the list.", 400, { retailer_id: "Choose a retailer from the list." });
  }
  const productIds = [...new Set(lines.map((l) => l.product_id).filter((x): x is string => !!x))];
  if (productIds.length) {
    const { data } = await db.from("products").select("id").in("id", productIds);
    if ((data ?? []).length !== productIds.length) throw new RetailError("A product on this line sheet no longer exists.", 400);
  }
  const photoIds = [...new Set(lines.map((l) => l.photo_asset_id).filter((x): x is string => !!x))];
  if (photoIds.length) {
    const { data } = await db.from("marketing_assets").select("id, source, mime_type").in("id", photoIds);
    const ok = (data ?? []).filter((a: { source: string; mime_type: string | null }) => a.source === "upload" && (a.mime_type ?? "").startsWith("image/"));
    if (ok.length !== photoIds.length) throw new RetailError("A photo on this line sheet isn't an uploaded image.", 400);
  }
  return { sheet, lines, company: companySnapshot(biz as Business, profileForCompany(await resolveProfiles(profiles), sheet.company_profile_id)) };
}

async function writeLines(db: LsDb, sheetId: string, lines: LineSheetLine[]) {
  const del = await db.from("line_sheet_lines").delete().eq("line_sheet_id", sheetId);
  if (del.error) fail(del.error, "Could not save the products.");
  if (!lines.length) return;
  const ins = await db.from("line_sheet_lines").insert(lines.map((l) => ({ ...l, line_sheet_id: sheetId })));
  if (ins.error) fail(ins.error, "Could not save the products.");
}

export async function createLineSheet(db: LsDb, input: Record<string, unknown>, actor: string | null, profiles?: ProfilesSource): Promise<{ id: string }> {
  const { sheet, lines, company } = await prepare(db, input, profiles);
  const { data, error } = await db
    .from("line_sheets")
    .insert({ ...sheet, company_snapshot: company, prices_saved_at: new Date().toISOString(), created_by_name: actor })
    .select("id")
    .single();
  if (error) fail(error, "Could not save the line sheet.");
  await writeLines(db, data.id, lines);
  return { id: data.id };
}

/**
 * Saves edits. The letterhead and the "prices saved" date are refreshed
 * only with { refresh_prices: true } (the builder's Refresh prices, which
 * also re-reads the prices) or when the business changes.
 */
export async function updateLineSheet(db: LsDb, id: unknown, input: Record<string, unknown>, profiles?: ProfilesSource): Promise<{ id: string }> {
  const current = await getLineSheet(db, id);
  if (current.deleted_at) throw new RetailError("Restore this line sheet before editing it.", 400);
  const { sheet, lines, company } = await prepare(db, input, profiles);
  const refresh = input.refresh_prices === true || sheet.company_profile_id !== current.company_profile_id;
  const patch: Record<string, unknown> = { ...sheet };
  if (refresh) Object.assign(patch, { company_snapshot: company, prices_saved_at: new Date().toISOString() });
  const { error } = await db.from("line_sheets").update(patch).eq("id", current.id);
  if (error) fail(error, "Could not save the line sheet.");
  await writeLines(db, current.id, lines);
  return { id: current.id };
}

/**
 * A copy with the same products, saved prices (and their date) and any
 * per-line overrides. Photos and descriptions are not frozen: the copy reads
 * them live from the products like any other line sheet.
 */
export async function duplicateLineSheet(db: LsDb, id: unknown, actor: string | null): Promise<{ id: string }> {
  const s = await getLineSheet(db, id);
  const { id: _id, lines, created_at: _c, updated_at: _u, deleted_at: _d, last_downloaded_at: _l, created_by_name: _b, ...rest } = s;
  void _id; void _c; void _u; void _d; void _l; void _b;
  const name = `${s.name} (copy)`.slice(0, 200);
  const { data, error } = await db.from("line_sheets").insert({ ...rest, name, created_by_name: actor }).select("id").single();
  if (error) fail(error, "Could not copy the line sheet.");
  await writeLines(db, data.id, lines.map((l) => copyLine(l)));
  return { id: data.id };
}

export async function setLineSheetDeleted(db: LsDb, id: unknown, deleted: boolean) {
  const sid = idOrThrow(id, "line sheet");
  const { data, error } = await db.from("line_sheets").update({ deleted_at: deleted ? new Date().toISOString() : null }).eq("id", sid).select("id").maybeSingle();
  if (error) fail(error, "Could not update the line sheet.");
  if (!data) throw new RetailError("Unknown line sheet.", 404);
}

export async function markLineSheetDownloaded(db: LsDb, id: string) {
  await db.from("line_sheets").update({ last_downloaded_at: new Date().toISOString() }).eq("id", id);
}

/** An unsaved line sheet for Preview PDF: validated, with the current letterhead. */
export async function buildPreviewLineSheet(db: LsDb, input: Record<string, unknown>, existingId: unknown, profiles?: ProfilesSource): Promise<LineSheetWithLines> {
  const { sheet, lines, company } = await prepare(db, input, profiles);
  let saved: LineSheet | null = null;
  if (existingId) saved = await getLineSheet(db, existingId);
  const keep = saved && input.refresh_prices !== true && saved.company_profile_id === sheet.company_profile_id;
  const now = new Date().toISOString();
  return {
    ...sheet,
    id: saved?.id ?? "preview",
    company_snapshot: keep ? saved!.company_snapshot : company,
    prices_saved_at: keep ? saved!.prices_saved_at : now,
    created_by_name: null,
    deleted_at: null,
    last_downloaded_at: null,
    created_at: saved?.created_at ?? now,
    updated_at: now,
    lines,
  };
}

// ---- PDF ----------------------------------------------------------------------------------------
const PHOTO_MAX_PX = 800;
const PHOTO_BUCKET = "marketing-assets";
const SIGNED_URL_SECONDS = 120;
const PHOTO_FETCH_MS = 15_000;

type SharpLike = (b: Buffer) => { rotate: () => { resize: (o: object) => { jpeg: (o: object) => { toBuffer: () => Promise<Buffer> } } } };
let sharpLoader: () => Promise<SharpLike | null> = async () => {
  try {
    return ((await import("sharp")) as unknown as { default: SharpLike }).default;
  } catch {
    return null;
  }
};
/** Tests swap the image library (or remove it) here. */
export function setSharpLoaderForTests(fn: () => Promise<SharpLike | null>) {
  sharpLoader = fn;
}

export type PhotoResult = { uri: string } | { problem: "unsupported" | "failed"; format: ImageFormat | null };

/**
 * A photo as a data URI the PDF can embed: turned upright, at most 800 px,
 * JPEG. JPG and PNG are used as they are if the image library is missing;
 * WebP, GIF and HEIC need it, and anything it can't read is "unsupported".
 */
export async function photoDataUri(bytes: Uint8Array): Promise<PhotoResult> {
  const format = imageFormatOf(bytes);
  const sharp = await sharpLoader();
  if (sharp) {
    try {
      const out = await sharp(Buffer.from(bytes)).rotate().resize({ width: PHOTO_MAX_PX, height: PHOTO_MAX_PX, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 82 }).toBuffer();
      return { uri: `data:image/jpeg;base64,${out.toString("base64")}` };
    } catch {
      // Falls through: JPG and PNG can still be used as they are.
    }
  }
  if (PDF_NATIVE_FORMATS.has(format)) return { uri: `data:image/${format};base64,${Buffer.from(bytes).toString("base64")}` };
  return { problem: "unsupported", format };
}

/**
 * Loads each photo through a short-lived signed URL (the bucket is private).
 * A photo that exists but can't be used is reported, with one server
 * warning naming the product (never "No photo" in silence).
 */
export async function loadPhotos(db: LsDb, lines: LineSheetLine[]): Promise<{ photos: Record<string, string>; problems: PhotoProblem[] }> {
  const ids = [...new Set(lines.map((l) => l.photo_asset_id).filter((x): x is string => !!x))];
  const photos: Record<string, string> = {};
  const failedAssets = new Map<string, { reason: "unsupported" | "failed"; format: ImageFormat | null }>();
  if (!ids.length) return { photos, problems: [] };
  const { data, error } = await db.from("marketing_assets").select("id, file_path, mime_type, source").in("id", ids);
  const rows = ((error ? [] : data) ?? []) as Array<{ id: string; file_path: string | null; mime_type: string | null; source: string }>;
  for (const id of ids) if (!rows.some((r) => r.id === id)) failedAssets.set(id, { reason: "failed", format: null });
  await Promise.all(
    rows.map(async (a) => {
      if (a.source !== "upload" || !a.file_path) {
        failedAssets.set(a.id, { reason: "failed", format: null });
        return;
      }
      try {
        const signed = await db.storage.from(PHOTO_BUCKET).createSignedUrl(a.file_path, SIGNED_URL_SECONDS);
        const url = signed?.data?.signedUrl;
        if (signed?.error || !url) throw new Error("no signed URL");
        const res = await fetch(url, { signal: AbortSignal.timeout(PHOTO_FETCH_MS) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const r = await photoDataUri(new Uint8Array(await res.arrayBuffer()));
        if ("uri" in r) photos[a.id] = r.uri;
        else failedAssets.set(a.id, { reason: r.problem, format: r.format });
      } catch {
        failedAssets.set(a.id, { reason: "failed", format: null });
      }
    }),
  );
  const problems: PhotoProblem[] = [];
  const warned = new Set<string>();
  for (const l of lines) {
    const f = l.photo_asset_id ? failedAssets.get(l.photo_asset_id) : undefined;
    if (!f) continue;
    problems.push({ line_number: l.line_number, name: l.name, product_id: l.product_id, formulation_product_id: null, reason: f.reason, format: f.format });
    const key = l.product_id ?? `line-${l.line_number}`;
    if (!warned.has(key)) {
      warned.add(key);
      console.warn(`[line-sheet] photo not used for product ${l.product_id ?? "(no product)"}: ${f.reason}${f.format ? ` (${f.format})` : ""}`);
    }
  }
  return { photos, problems };
}

/** The sheet with every line's photo and description as they print now. */
export async function withLiveProductContent(db: LsDb, sheet: LineSheetWithLines): Promise<{ sheet: LineSheetWithLines; content: Map<string, ProductContent> }> {
  const content = await loadProductContent(db);
  return { sheet: { ...sheet, lines: withLiveContent(sheet.lines, content) }, content };
}

/** Pre-flight for the line sheet screen: missing photos and descriptions, and photos that can't be used. */
export async function checkLineSheet(db: LsDb, raw: LineSheetWithLines): Promise<LineSheetPreflight> {
  const { sheet, content } = await withLiveProductContent(db, raw);
  const { problems } = await loadPhotos(db, sheet.lines);
  const fpOf = (pid: string | null) => (pid ? content.get(pid)?.formulation_product_id ?? null : null);
  return preflight(raw.lines, content, problems.map((p) => ({ ...p, formulation_product_id: fpOf(p.product_id) })));
}

export async function renderLineSheetPdf(
  db: LsDb,
  raw: LineSheetWithLines,
  opts: { retailerName?: string | null; loadLogo?: boolean; profiles?: ProfilesSource } = {},
): Promise<Buffer> {
  let logo: string | null = null;
  if (raw.company_snapshot.logo_path && opts.loadLogo !== false) {
    try {
      const l = await downloadCompanyLogoBytes(raw.company_snapshot.logo_path);
      if (l) logo = `data:${l.mimeType};base64,${Buffer.from(l.bytes).toString("base64")}`;
    } catch {
      logo = null;
    }
  }
  // A blank Contact on the sheet uses the business profile's primary contact (once the profile is complete).
  const { sheet } = await withLiveProductContent(db, withProfileContact(raw, profileForCompany(await resolveProfiles(opts.profiles), raw.company_profile_id)));
  const { photos } = await loadPhotos(db, sheet.lines);
  const doc = createElement(LineSheetPdfDocument, { sheet, logoDataUri: logo, photos, retailerName: opts.retailerName ?? null });
  return renderToBuffer(doc as unknown as Parameters<typeof renderToBuffer>[0]);
}

export async function retailerNameOf(db: LsDb, id: string | null): Promise<string | null> {
  if (!id) return null;
  const { data } = await db.from("retailers").select("name").eq("id", id).maybeSingle();
  return data?.name ?? null;
}
