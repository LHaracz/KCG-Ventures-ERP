"use client";

/**
 * Marketing Hub › Assets: the categorized asset library. Category chips with
 * counts (including Uncategorized), filters kept in the URL (as_*), add
 * several files or links at once with a shared category and tags (each
 * with its own required Name, plus a "Name pattern" helper), rename inline,
 * edit,
 * bulk actions, ingredient tags (the Admin-only "Add from Raw Materials"
 * copies names only), and the in-app viewer.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import {
  assetBulkApi,
  createAssetCategoryApi,
  createLinkAssetApi,
  deleteAssetCategoryApi,
  rawMaterialNamesApi,
  saveIngredientTagApi,
  saveProfileApi,
  signedAssetUrlsApi,
  driveLinkApi,
  tagsFromRawMaterialsApi,
  updateAssetApi,
  type GrowthApiError,
  type MarketingData,
} from "@/lib/growth/client";
import { checkUploadFile, defaultAssetType, makeMissingThumbnails, uploadAsset, type UploadStage } from "@/lib/growth/assetUpload";
import { UPLOAD_ACCEPT, UPLOAD_MIME, needsThumbnail, type FileKind } from "@/lib/growth/fileKinds";
import { applyNamePattern, assetNameError, hasDuplicateName, titleFromFileName } from "@/lib/growth/assetNames";
import { categoryCounts, categoryDeleteBlocker, categoryLabel, categoryNameError, validateAssetCategory } from "@/lib/growth/assetCategories";
import { Badge, Checkbox, Chip, ConfirmDialog, Dialog, ErrorSummary, Select, TextArea, TextField, btn, btnDanger, btnPrimary, card, errorBox, infoBox, input, warnBox } from "./GrowthUi";
import { assetsWithProducts, type AssetX } from "./LibraryNeeds";
import { useUrlParams } from "./useUrlParams";
import { DriveUnavailable } from "./DriveUnavailable";
import { LARGE_DOWNLOAD_BYTES, UNAVAILABLE_MESSAGE } from "@/lib/growth/driveAssets";
import { useAccess } from "@/components/access/AccessProvider";

const PdfViewer = dynamic(() => import("@/components/PdfViewer").then((m) => m.PdfViewer), { ssr: false, loading: () => <p className="p-4 text-xs text-fg">Loading…</p> });

type TabProps = { data: MarketingData; reload: () => Promise<void> };
const touch = "min-h-11";
export const ASSET_TYPES = [
  { value: "photo", label: "Photo" },
  { value: "video", label: "Video" },
  { value: "logo", label: "Logo" },
  { value: "template", label: "Template" },
  { value: "packaging", label: "Packaging" },
  { value: "document", label: "Document" },
  { value: "other", label: "Other" },
];
const BUSINESSES = [
  { value: "botaniqals", label: "BotanIQals" },
  { value: "minileaf", label: "MiniLeaf" },
  { value: "brand", label: "Brand (both)" },
];
export const VIDEO_LINK_HINT = "You can upload MP4 or MOV files up to 1 GB (over 45 MB they're stored in Google Drive), or paste a link for bigger videos.";
export const NO_PREVIEW = "Preview unavailable. Download the original.";
export const CANT_PLAY = "This video can't be played in this browser. It may use HEVC. Download it, or export it as H.264.";
/** HEIC, GIF, MP4 or MOV (they get a badge and a preview or poster), else null. */
export const mediaKind = (a: { source: string; mime_type: string | null }): "heic" | "gif" | "mp4" | "mov" | null => {
  const k = a.source === "upload" ? UPLOAD_MIME[a.mime_type ?? ""]?.kind : undefined;
  return k === "heic" || k === "gif" || k === "mp4" || k === "mov" ? k : null;
};
/** MP4 or MOV: played in a video player, with a duration. */
export const isVideoKind = (k: FileKind | null | undefined) => k === "mp4" || k === "mov";
/** Assets per page on the Assets tab. */
export const PAGE_SIZE = 20;
export const THUMB_STALE_MS = 50 * 60 * 1000;
/** Cache key for a grid image: changes when the asset gets a new thumbnail. */
export const thumbKey = (a: { id: string; poster_path: string | null; preview_path: string | null; file_path: string | null }) => `${a.id}|${a.poster_path ?? a.preview_path ?? a.file_path ?? ""}`;
/** True when the grid can show a picture: a poster or preview JPG, or a browser image. */
export const hasThumb = (a: { source: string; mime_type: string | null; preview_path: string | null; poster_path: string | null }) =>
  a.source === "upload" && (!!a.poster_path || !!a.preview_path || ["image/png", "image/jpeg", "image/webp", "image/gif"].includes(a.mime_type ?? ""));
/** "0:07", "1:05:09". */
export const durationLabel = (sec: number | null | undefined) => {
  if (sec === null || sec === undefined || !Number.isFinite(Number(sec))) return "";
  const t = Math.round(Number(sec));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const x = String(t % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${x}` : `${m}:${x}`;
};
const KIND_BADGE: Record<FileKind, string> = { image: "Image", pdf: "PDF", heic: "HEIC", gif: "GIF", mp4: "MP4", mov: "MOV" };
const sizeLabel = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const label = (list: ReadonlyArray<{ value: string; label: string }>, v: string | null) => list.find((x) => x.value === v)?.label ?? v ?? "—";
const isImage = (a: { source: string; mime_type: string | null }) => a.source === "upload" && (a.mime_type ?? "").startsWith("image/");

/** "Product · Gum Product A" style line: category and tags. */
export function tagLine(data: MarketingData, a: AssetX): string {
  const cat = categoryLabel(data.assetCategories, a.category);
  const tags = data.ingredientTags.filter((t) => a.ingredient_ids.includes(t.id)).map((t) => t.name);
  return [cat, a.is_full_lineup ? "Full lineup" : null, ...a.product_names.filter(Boolean), ...tags, a.context_label].filter(Boolean).join(" · ");
}

// --- Category fields (shared by add, edit and bulk) ---------------------------------------------
export type CategoryValue = { category: string; product_ids: string[]; ingredient_ids: string[]; is_full_lineup: boolean; context_label: string; shot_date: string };
export const emptyCategory = (over: Partial<CategoryValue> = {}): CategoryValue => ({ category: "", product_ids: [], ingredient_ids: [], is_full_lineup: false, context_label: "", shot_date: "", ...over });

export function CategoryFields({ data, value, onChange, errors, onNewTag }: { data: MarketingData; value: CategoryValue; onChange: (v: CategoryValue) => void; errors: Record<string, string>; onNewTag?: (id: string) => void }) {
  const [newTag, setNewTag] = useState("");
  const [tagError, setTagError] = useState<string | null>(null);
  const toggle = (k: "product_ids" | "ingredient_ids", id: string) =>
    onChange({ ...value, [k]: value[k].includes(id) ? value[k].filter((x) => x !== id) : [...value[k], id] });
  const c = value.category;
  const labelFor = c === "market" ? "Event name or location (optional)" : c === "retail" ? "Store name (optional)" : c === "other" ? "What is it? (required)" : "Label (optional)";
  return (
    <div className="space-y-3">
      <fieldset>
        <legend className="mb-1 text-xs font-medium">Category</legend>
        <div className="flex flex-wrap gap-2">
          {data.assetCategories.map(({ key: k, label: l }) => (
            <label key={k} className={`flex items-center gap-2 rounded-md border px-3 text-sm ${touch} ${c === k ? "border-emerald-500 bg-emerald-50" : "border-line-strong"}`}>
              <input type="radio" name="asset-category" checked={c === k} onChange={() => onChange({ ...value, category: k })} /> {l}
            </label>
          ))}
          {data.assetCategories.length === 0 && <p className="text-xs">No categories yet. Add one with Manage categories.</p>}
        </div>
        {errors.category && <p className="mt-1 text-xs text-danger-700">{errors.category}</p>}
      </fieldset>
      <fieldset>
        <legend className="mb-1 text-xs font-medium">
          Products {c === "product" ? "(exactly one)" : c === "group_product" ? "(two or more, or Full lineup)" : "(optional)"}
        </legend>
        <ul className="flex max-h-40 flex-wrap gap-2 overflow-y-auto">
          {data.products.map((p) => (
            <li key={p.id}>
              <label className={`flex items-center gap-2 rounded-md border border-line-strong px-2 text-sm ${touch}`}>
                <input type="checkbox" checked={value.product_ids.includes(p.id)} onChange={() => toggle("product_ids", p.id)} /> {p.name}
              </label>
            </li>
          ))}
        </ul>
        {c === "group_product" && <Checkbox name="full-lineup" label="Full lineup" checked={value.is_full_lineup} onChange={(v) => onChange({ ...value, is_full_lineup: v })} />}
        {errors.products && <p className="mt-1 text-xs text-danger-700">{errors.products}</p>}
      </fieldset>
      {(c === "ingredient" || value.ingredient_ids.length > 0) && (
        <fieldset>
          <legend className="mb-1 text-xs font-medium">Ingredient tags {c === "ingredient" ? "(at least one)" : ""}</legend>
          <ul className="flex flex-wrap gap-2">
            {data.ingredientTags.filter((t) => !t.archived_at || value.ingredient_ids.includes(t.id)).map((t) => (
              <li key={t.id}>
                <label className={`flex items-center gap-2 rounded-md border border-line-strong px-2 text-sm ${touch}`}>
                  <input type="checkbox" checked={value.ingredient_ids.includes(t.id)} onChange={() => toggle("ingredient_ids", t.id)} /> {t.name}
                </label>
              </li>
            ))}
          </ul>
          {onNewTag && (
            <div className="mt-2 flex flex-wrap items-end gap-2">
              <input aria-label="New tag" placeholder="New tag" value={newTag} onChange={(e) => setNewTag(e.target.value)} className={`${input} w-48`} />
              <button
                type="button"
                className={btn}
                onClick={async () => {
                  setTagError(null);
                  try {
                    const r = await saveIngredientTagApi(null, { name: newTag });
                    setNewTag("");
                    onNewTag(r.id);
                    onChange({ ...value, ingredient_ids: [...value.ingredient_ids, r.id] });
                  } catch (e) {
                    setTagError((e as Error).message);
                  }
                }}
              >
                New tag
              </button>
              {tagError && <span className="text-xs text-danger-700">{tagError}</span>}
            </div>
          )}
          {errors.ingredients && <p className="mt-1 text-xs text-danger-700">{errors.ingredients}</p>}
        </fieldset>
      )}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <TextField name="ctx-label" label={labelFor} value={value.context_label} onChange={(x) => onChange({ ...value, context_label: x })} error={errors.context_label} />
        <TextField name="shot-date" label="Shot date (optional)" type="date" value={value.shot_date} onChange={(x) => onChange({ ...value, shot_date: x })} error={errors.shot_date} />
      </div>
    </div>
  );
}

const clientErrors = (data: MarketingData, v: CategoryValue, requireCategory = true) =>
  validateAssetCategory({
    category: v.category,
    productIds: v.product_ids,
    ingredientIds: v.ingredient_ids,
    isFullLineup: v.is_full_lineup,
    contextLabel: v.context_label,
    requireCategory,
    known: data.assetCategories.map((c) => c.key),
  });

// --- The tab ----------------------------------------------------------------------------------------
export function AssetsTab({ data, reload }: TabProps) {
  const url = useUrlParams();
  const isAdmin = !!useAccess().me?.isAdmin;
  const f = {
    cat: url.get("as_cat"),
    product: url.get("as_product"),
    tag: url.get("as_tag"),
    type: url.get("as_type"),
    business: url.get("as_business"),
    status: url.get("as_status", "active"),
    source: url.get("as_source"),
    q: url.get("as_q"),
  };
  const all = useMemo(() => assetsWithProducts(data), [data]);
  const visibleByStatus = all.filter((a) => (f.status === "active" ? a.status !== "archived" : f.status === "all" || a.status === f.status));
  const counts = categoryCounts(visibleByStatus, data.assetCategories.map((c) => c.key));
  const [managing, setManaging] = useState(false);
  const rows = visibleByStatus.filter((a) => {
    if (f.cat === "uncategorized" ? !!a.category : f.cat && a.category !== f.cat) return false;
    if (f.product && !a.product_ids.includes(f.product)) return false;
    if (f.tag && !a.ingredient_ids.includes(f.tag)) return false;
    if (f.type && a.asset_type !== f.type) return false;
    if (f.business && a.business !== f.business) return false;
    if (f.source && a.source !== f.source) return false;
    const q = f.q.trim().toLowerCase();
    if (q && ![a.title, a.file_path ?? "", a.url ?? "", a.context_label ?? "", a.notes ?? ""].some((s) => s.toLowerCase().includes(q))) return false;
    return true;
  });
  const [selected, setSelected] = useState<string[]>([]);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<AssetX | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [bulk, setBulk] = useState<"category" | null>(null);
  const [tagsOpen, setTagsOpen] = useState(false);
  const [viewing, setViewing] = useState<{ asset: AssetX; url: string | null; poster?: string | null; playFailed?: boolean; unavailable?: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<string | null>(null);
  // Pages of 20 (back to page 1 whenever a filter changes).
  const sig = JSON.stringify(f);
  const [pg, setPg] = useState({ n: 1, sig });
  const pageCount = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const page = Math.min(pg.sig === sig ? pg.n : 1, pageCount);
  const pageRows = rows.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const gridTop = useRef<HTMLDivElement | null>(null);
  const goTo = (n: number) => {
    setPg({ n, sig });
    gridTop.current?.scrollIntoView?.({ block: "start" });
  };
  // Thumbnail links: fetched only for the page on screen, kept while you
  // browse (and re-fetched after about 50 minutes, before they expire), so the
  // browser reuses images it already has instead of downloading them again.
  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  const thumbCache = useRef<Record<string, { url: string; at: number }>>({});
  const [thumbRetry, setThumbRetry] = useState(0);
  const pageThumbKeys = pageRows.filter(hasThumb).map(thumbKey).join(",");
  useEffect(() => {
    const want = pageThumbKeys ? pageThumbKeys.split(",") : [];
    const now = Date.now();
    const missing = want.filter((k) => {
      const t = thumbCache.current[k];
      return !t || now - t.at > THUMB_STALE_MS;
    });
    if (!missing.length) return;
    let live = true;
    void signedAssetUrlsApi(missing.map((k) => k.split("|")[0]), false, "thumb")
      .then((r) => {
        const at = Date.now();
        const add: Record<string, string> = {};
        for (const k of missing) {
          const u = r.urls[k.split("|")[0]];
          if (u) {
            thumbCache.current[k] = { url: u, at };
            add[k] = u;
          }
        }
        if (live) setThumbs((s) => ({ ...s, ...add }));
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [pageThumbKeys, thumbRetry]);
  const thumbFailed = (k: string) => {
    delete thumbCache.current[k];
    setThumbs((s) => {
      const next = { ...s };
      delete next[k];
      return next;
    });
    setThumbRetry((n) => n + 1);
  };
  // Older photos without a small thumbnail.
  const missingThumbs = data.assets.filter(needsThumbnail);
  const [thumbJob, setThumbJob] = useState<{ done: number; total: number } | null>(null);
  const makeThumbs = async () => {
    setError(null);
    setReport(null);
    setThumbJob({ done: 0, total: missingThumbs.length });
    const r = await makeMissingThumbnails(missingThumbs, (done, total) => setThumbJob({ done, total }));
    setThumbJob(null);
    setReport(`Made ${r.made} thumbnail${r.made === 1 ? "" : "s"}.${r.failed.length ? ` Couldn't make: ${r.failed.join(", ")}.` : ""}`);
    await reload();
  };
  const act = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
      await reload();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const open = async (a: AssetX, download: boolean, variant: "original" | "preview" = "original") => {
    if (a.source === "link") {
      window.open(a.url!, "_blank", "noopener");
      return;
    }
    try {
      const kind = mediaKind(a);
      if (!download && kind === "heic") {
        // Browsers other than Safari can't show HEIC: show the JPG preview.
        const u = a.preview_path ? (await signedAssetUrlsApi([a.id], false, "preview")).urls[a.id] ?? null : null;
        setViewing({ asset: a, url: u });
        return;
      }
      if (!download && isVideoKind(kind)) {
        const [o, p] = await Promise.all([signedAssetUrlsApi([a.id]), a.poster_path ? signedAssetUrlsApi([a.id], false, "thumb") : Promise.resolve({ urls: {} as Record<string, string> })]);
        setViewing({ asset: a, url: o.urls[a.id] ?? null, poster: p.urls[a.id] ?? null, unavailable: !!o.drive_unavailable });
        return;
      }
      const r = await signedAssetUrlsApi([a.id], download, variant);
      if (r.drive_unavailable) {
        // A Drive-stored original while Google isn't connected: the poster and a message, never a broken page.
        if (download) throw new Error(UNAVAILABLE_MESSAGE);
        const p = a.poster_path ? (await signedAssetUrlsApi([a.id], false, "thumb")).urls[a.id] ?? null : null;
        setViewing({ asset: a, url: null, poster: p, unavailable: true });
        return;
      }
      const u = r.urls[a.id];
      if (!u) throw new Error("Could not open the file.");
      if (download) {
        const link = document.createElement("a");
        link.href = u;
        link.click();
      } else if (a.mime_type === "application/pdf") setViewing({ asset: a, url: URL.createObjectURL(await (await fetch(u)).blob()) });
      else setViewing({ asset: a, url: u });
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const chip = (k: string, text: string, n: number) => (
    <button
      key={k || "all"}
      type="button"
      onClick={() => url.set({ as_cat: k || null })}
      className={`rounded-full border px-3 text-xs font-medium ${touch} ${f.cat === k ? "border-emerald-600 bg-emerald-50" : "border-line-strong bg-surface"}`}
      aria-pressed={f.cat === k}
      data-testid={`cat-chip-${k || "all"}`}
    >
      {text} ({n})
    </button>
  );
  return (
    <section className="space-y-3">
      {error && <p className={errorBox} role="alert">{error}</p>}
      {report && <p className={warnBox}>{report}</p>}
      <div className="flex flex-wrap gap-2" data-testid="category-chips">
        {chip("", "All", counts.all)}
        {data.assetCategories.map((c) => chip(c.key, c.label, counts[c.key] ?? 0))}
        {chip("uncategorized", "Uncategorized", counts.uncategorized)}
        <button type="button" className={`${btn} ${touch}`} onClick={() => setManaging(true)} data-testid="manage-categories">Manage categories</button>
      </div>
      {counts.uncategorized > 0 && f.cat !== "uncategorized" && (
        <p className={infoBox}>
          {counts.uncategorized} asset{counts.uncategorized === 1 ? " has" : "s have"} no category yet.{" "}
          <button type="button" className="font-medium underline" onClick={() => url.set({ as_cat: "uncategorized" })}>Sort these</button>
        </p>
      )}
      <div className="flex flex-wrap items-end gap-2">
        <input aria-label="Search assets" placeholder="Search name, label or notes" value={f.q} onChange={(e) => url.set({ as_q: e.target.value })} className={`${input} w-56`} />
        <select aria-label="Product" value={f.product} onChange={(e) => url.set({ as_product: e.target.value })} className={`${input} w-40`}><option value="">All products</option>{data.products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
        <select aria-label="Ingredient tag" value={f.tag} onChange={(e) => url.set({ as_tag: e.target.value })} className={`${input} w-40`}><option value="">All ingredients</option>{data.ingredientTags.filter((t) => !t.archived_at).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select>
        <select aria-label="Type" value={f.type} onChange={(e) => url.set({ as_type: e.target.value })} className={`${input} w-32`}><option value="">All types</option>{ASSET_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}</select>
        <select aria-label="Business" value={f.business} onChange={(e) => url.set({ as_business: e.target.value })} className={`${input} w-36`}><option value="">All businesses</option>{BUSINESSES.map((b) => <option key={b.value} value={b.value}>{b.label}</option>)}</select>
        <select aria-label="Status" value={f.status} onChange={(e) => url.set({ as_status: e.target.value === "active" ? null : e.target.value })} className={`${input} w-36`}>
          <option value="active">Draft and ready</option><option value="draft">Draft</option><option value="ready">Ready</option><option value="archived">Archived</option><option value="all">All</option>
        </select>
        <select aria-label="Source" value={f.source} onChange={(e) => url.set({ as_source: e.target.value })} className={`${input} w-32`}><option value="">Any source</option><option value="upload">Upload</option><option value="link">Link</option></select>
        <button type="button" className={`${btn} ${touch}`} onClick={() => setTagsOpen(true)}>Manage ingredient tags</button>
        <button type="button" className={`${btnPrimary} ${touch} ml-auto`} onClick={() => setAdding(true)}>Add assets</button>
      </div>
      {selected.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-md border border-line-strong bg-surface-muted p-2 text-sm" data-testid="asset-bulk">
          <span className="font-medium">{selected.length} selected</span>
          <button type="button" className={btn} onClick={() => setBulk("category")}>Set category and tags</button>
          <button type="button" className={btn} onClick={() => act(() => assetBulkApi({ ids: selected, action: "set_status", status: "ready" }))}>Mark ready</button>
          <button type="button" className={btn} onClick={() => act(() => assetBulkApi({ ids: selected, action: "set_status", status: "draft" }))}>Mark draft</button>
          <button type="button" className={btn} onClick={() => act(async () => { await assetBulkApi({ ids: selected, action: "archive" }); setSelected([]); })}>Archive</button>
          <button type="button" className={btn} onClick={() => setSelected([])}>Clear</button>
        </div>
      )}
      {missingThumbs.length > 0 && (
        <p className={infoBox} data-testid="make-thumbnails">
          {thumbJob ? (
            <>Making thumbnails {thumbJob.done} of {thumbJob.total}… Keep this tab open.</>
          ) : (
            <>
              {missingThumbs.length} older photo{missingThumbs.length === 1 ? " has" : "s have"} no small thumbnail yet, so the grid loads the full-size file{missingThumbs.length === 1 ? "" : "s"}.{" "}
              <button type="button" className="font-medium underline" onClick={() => void makeThumbs()}>Make thumbnails</button>
            </>
          )}
        </p>
      )}
      <div ref={gridTop} />
      {rows.length === 0 ? (
        <p className="rounded-md border border-dashed border-line-strong p-6 text-center text-sm">No assets match.</p>
      ) : (
        <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3" data-testid="assets-grid">
          {pageRows.map((a) => (
            <li key={a.id} className={`${card} space-y-2`} data-testid="asset-card">
              <div className="flex items-start gap-2">
                <input type="checkbox" aria-label={`Select ${a.title}`} checked={selected.includes(a.id)} onChange={() => setSelected((s) => (s.includes(a.id) ? s.filter((x) => x !== a.id) : [...s, a.id]))} className="mt-1 h-5 w-5" />
                <button type="button" onClick={() => open(a, false)} className="block w-full" aria-label={`Open ${a.title}`}>
                  {thumbs[thumbKey(a)] ? (
                    // eslint-disable-next-line @next/next/no-img-element -- signed URL from private storage
                    <img
                      src={thumbs[thumbKey(a)]}
                      alt={a.title}
                      loading="lazy"
                      decoding="async"
                      width={400}
                      height={288}
                      onError={() => thumbFailed(thumbKey(a))}
                      className="h-36 w-full rounded object-cover"
                    />
                  ) : mediaKind(a) && !a.poster_path && !a.preview_path ? (
                    <div className="flex h-36 w-full flex-col items-center justify-center gap-1 rounded bg-surface-strong p-2 text-center text-xs text-fg" data-testid="asset-placeholder">
                      <span>{NO_PREVIEW}</span>
                      {isVideoKind(mediaKind(a)) && <span className="text-[11px]">This browser couldn&apos;t read a frame from the video.</span>}
                    </div>
                  ) : (
                    <div className="flex h-36 w-full items-center justify-center rounded bg-surface-strong text-xs">{a.source === "link" ? "Link" : a.mime_type === "application/pdf" ? "PDF" : "File"}</div>
                  )}
                </button>
              </div>
              <div>
                {renaming === a.id ? (
                  <RenameAsset asset={a} assets={data.assets} onDone={(saved) => { setRenaming(null); if (saved) void reload(); }} />
                ) : (
                  <p className="font-medium" data-testid="asset-name">{a.title}</p>
                )}
                <p className="text-xs" data-testid="asset-tag-line">{tagLine(data, a)}</p>
                <p className="text-xs">{label(ASSET_TYPES, a.asset_type)} · {label(BUSINESSES, a.business)}{a.shot_date ? ` · Shot ${a.shot_date}` : ""}</p>
                <div className="mt-1 flex flex-wrap gap-1">
                  <Chip tone={a.status === "ready" ? "green" : a.status === "archived" ? "zinc" : "amber"}>{a.status === "ready" ? "Ready" : a.status === "archived" ? "Archived" : "Draft"}</Chip>
                  {!a.category && <Badge tone="amber">Uncategorized</Badge>}
                  {mediaKind(a) && <Badge tone="zinc">{KIND_BADGE[mediaKind(a)!]}{isVideoKind(mediaKind(a)) && a.duration_seconds !== null ? ` · ${durationLabel(a.duration_seconds)}` : ""}</Badge>}
                  {mediaKind(a) && !a.poster_path && !a.preview_path && <Badge tone="amber">No preview</Badge>}
                  {a.project_url && <a href={a.project_url} target="_blank" rel="noopener noreferrer" className="text-xs underline">Editing project</a>}
                </div>
              </div>
              <div className="flex flex-wrap gap-1">
                <button type="button" className={btn} onClick={() => open(a, false)}>Open</button>
                {a.source === "upload" && <button type="button" className={btn} onClick={() => open(a, true)}>Download</button>}
                {a.status === "draft" && <button type="button" className={btn} onClick={() => act(() => updateAssetApi(a.id, { status: "ready" }))}>Mark ready</button>}
                {isImage(a) && a.product_ids.length === 1 && a.status !== "archived" && (
                  <button
                    type="button"
                    className={btn}
                    onClick={() => {
                      const pid = a.product_ids[0];
                      const profile = data.profiles.find((p) => p.formulation_product_id === pid);
                      void act(() => saveProfileApi(pid, { ...(profile ?? {}), primary_asset_id: a.id }));
                    }}
                  >
                    Set as primary photo
                  </button>
                )}
                <button type="button" className={btn} onClick={() => setRenaming(a.id)}>Rename</button>
                <button type="button" className={btn} onClick={() => setEditing(a)}>Edit</button>
                <button type="button" className={btn} onClick={() => act(() => updateAssetApi(a.id, { status: a.status === "archived" ? "draft" : "archived" }))}>{a.status === "archived" ? "Restore" : "Archive"}</button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {rows.length > PAGE_SIZE && (
        <nav className="flex flex-wrap items-center justify-center gap-2 text-sm text-fg" aria-label="Asset pages" data-testid="asset-pages">
          <button type="button" className={btn} onClick={() => goTo(page - 1)} disabled={page <= 1}>Previous</button>
          <span>
            {(page - 1) * PAGE_SIZE + 1}–{Math.min(page * PAGE_SIZE, rows.length)} of {rows.length} · Page {page} of {pageCount}
          </span>
          <button type="button" className={btn} onClick={() => goTo(page + 1)} disabled={page >= pageCount}>Next</button>
        </nav>
      )}
      {adding && <AddAssetsDialog data={data} onClose={() => setAdding(false)} onDone={() => { setAdding(false); void reload(); }} reload={reload} />}
      {editing && <EditAssetDialog data={data} asset={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); void reload(); }} reload={reload} />}
      {bulk && (
        <BulkCategoryDialog
          data={data}
          ids={selected}
          onClose={() => setBulk(null)}
          onDone={(msg) => {
            setBulk(null);
            setReport(msg);
            setSelected([]);
            void reload();
          }}
          reload={reload}
        />
      )}
      {managing && (
        <ManageCategoriesDialog
          data={data}
          reload={reload}
          onClose={() => setManaging(false)}
          onDeleted={(key) => {
            if (f.cat === key) url.set({ as_cat: null });
          }}
        />
      )}
      {tagsOpen && <IngredientTagsDialog data={data} reload={reload} onClose={() => setTagsOpen(false)} />}
      {viewing && (
        <Dialog title={viewing.asset.title} onClose={() => { if (viewing.asset.mime_type === "application/pdf" && viewing.url) URL.revokeObjectURL(viewing.url); setViewing(null); }} wide>
          <div className="mb-2 flex items-center gap-2 text-sm text-fg">
            {renaming === `view:${viewing.asset.id}` ? (
              <RenameAsset
                asset={viewing.asset}
                assets={data.assets}
                onDone={(saved, title) => {
                  setRenaming(null);
                  if (saved && title) {
                    setViewing((v) => (v ? { ...v, asset: { ...v.asset, title } } : v));
                    void reload();
                  }
                }}
              />
            ) : (
              <button type="button" className={btn} onClick={() => setRenaming(`view:${viewing.asset.id}`)}>Rename</button>
            )}
          </div>
          {mediaKind(viewing.asset) && (
            <div className="mb-2 flex flex-wrap items-center gap-2 text-sm text-fg">
              {mediaKind(viewing.asset) === "heic" && <Badge tone="zinc">Original: HEIC</Badge>}
              <button type="button" className={btn} onClick={() => open(viewing.asset, true)}>Download original</button>
              {mediaKind(viewing.asset) === "heic" && viewing.asset.preview_path && <button type="button" className={btn} onClick={() => open(viewing.asset, true, "preview")}>Download JPG</button>}
              {viewing.asset.storage_provider === "drive" && <Badge tone="zinc">Stored in Google Drive</Badge>}
              {viewing.asset.storage_provider === "drive" && isAdmin && (
                <button
                  type="button"
                  className={btn}
                  onClick={() =>
                    void driveLinkApi(viewing.asset.id)
                      .then((r) => window.open(r.url, "_blank", "noopener"))
                      .catch((e: Error) => setError(e.message))
                  }
                >
                  Open in Drive
                </button>
              )}
              {viewing.asset.storage_provider === "drive" && (viewing.asset.size_bytes ?? 0) > LARGE_DOWNLOAD_BYTES && (
                <span className="text-xs" data-testid="large-download-note">
                  Large file: the download may stop on a slow connection.{isAdmin ? " Open in Drive to download it from Google." : ""}
                </span>
              )}
            </div>
          )}
          {viewing.unavailable ? (
            <DriveUnavailable poster={viewing.poster} title={viewing.asset.title} />
          ) : !viewing.url ? (
            <div className="flex h-48 items-center justify-center rounded bg-surface-strong text-sm text-fg" data-testid="viewer-placeholder">{NO_PREVIEW}</div>
          ) : viewing.asset.mime_type === "application/pdf" ? (
            <div className="h-[70vh] overflow-hidden rounded border border-line"><PdfViewer fileUrl={viewing.url} /></div>
          ) : isVideoKind(mediaKind(viewing.asset)) ? (
            viewing.playFailed ? (
              <p className={warnBox} role="alert">{CANT_PLAY}</p>
            ) : (
              <video
                src={viewing.url}
                poster={viewing.poster ?? undefined}
                controls
                playsInline
                preload="metadata"
                className="max-h-[70vh] w-full"
                onError={() => setViewing((v) => (v ? { ...v, playFailed: true } : v))}
              />
            )
          ) : (
            // eslint-disable-next-line @next/next/no-img-element -- short-lived signed URL from private storage (GIFs animate)
            <img src={viewing.url} alt={viewing.asset.title} className="max-h-[70vh] w-full object-contain" />
          )}
        </Dialog>
      )}
    </section>
  );
}

// --- Add several at once ------------------------------------------------------------------------------
type Pending = {
  key: string;
  file: File | null;
  url: string;
  title: string;
  asset_type: string;
  checked: boolean;
  kind: FileKind | null;
  state: "waiting" | UploadStage | "done" | "error";
  progress?: number;
  previewFailed?: boolean;
  error?: string;
};
let seq = 0;

/** Inline rename: Enter or leaving the field saves, Escape cancels. Same rules as adding (1 to 200 characters). */
export function RenameAsset({ asset, assets, onDone }: { asset: { id: string; title: string }; assets: ReadonlyArray<{ id: string; title: string; status: string }>; onDone: (saved: boolean, title?: string) => void }) {
  const [value, setValue] = useState(asset.title);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const finished = useRef(false);
  const save = async () => {
    if (finished.current || busy) return;
    const t = value.trim();
    if (t === asset.title) {
      finished.current = true;
      onDone(false);
      return;
    }
    const err = assetNameError(t);
    if (err) return setError(err);
    setBusy(true);
    try {
      await updateAssetApi(asset.id, { title: t });
      finished.current = true;
      onDone(true, t);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <div className="w-full">
      <input
        aria-label="Name"
        autoFocus
        value={value}
        maxLength={250}
        disabled={busy}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => { setValue(e.target.value); setError(null); }}
        onKeyDown={(e) => {
          if (e.key === "Enter") { e.preventDefault(); void save(); }
          if (e.key === "Escape") { e.preventDefault(); finished.current = true; onDone(false); }
        }}
        onBlur={() => void save()}
        className={`${input} w-full`}
      />
      {error && <p className="text-xs text-danger-700" role="alert">{error}</p>}
      {!error && hasDuplicateName(assets, value, asset.id) && <p className="text-xs text-warning-800">Another asset has this name</p>}
    </div>
  );
}

export function AddAssetsDialog({ data, onClose, onDone, reload }: { data: MarketingData; onClose: () => void; onDone: () => void; reload: () => Promise<void> }) {
  const [cat, setCat] = useState<CategoryValue>(emptyCategory());
  const [business, setBusiness] = useState("botaniqals");
  const [projectUrl, setProjectUrl] = useState("");
  const [notes, setNotes] = useState("");
  const [items, setItems] = useState<Pending[]>([]);
  const [link, setLink] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const addFiles = async (list: FileList | null) => {
    const bad: string[] = [];
    const next: Pending[] = [];
    for (const f of Array.from(list ?? [])) {
      const c = await checkUploadFile(f);
      if (!c.ok) bad.push(`${f.name}: ${c.error}`);
      else next.push({ key: `f${++seq}`, file: f, url: "", title: titleFromFileName(f.name), asset_type: defaultAssetType(c.file.kind), checked: true, kind: c.file.kind, state: "waiting" });
    }
    setFileError(bad.length ? bad.join(" ") : null);
    setItems((s) => [...s, ...next]);
  };
  const addLink = () => {
    const u = link.trim();
    if (!/^https?:\/\/\S+$/i.test(u)) {
      setFileError("Paste a full link starting with http:// or https://.");
      return;
    }
    setFileError(null);
    setItems((s) => [...s, { key: `l${++seq}`, file: null, url: u, title: "", asset_type: "video", checked: true, kind: null, state: "waiting" }]);
    setLink("");
  };
  const setItem = (k: string, patch: Partial<Pending>) => setItems((s) => s.map((x) => (x.key === k ? { ...x, ...patch } : x)));
  const [pattern, setPattern] = useState("");
  const [nameErrors, setNameErrors] = useState<Record<string, string>>({});
  const open = items.filter((i) => i.state !== "done");
  const patternRows = open.filter((i) => i.checked);
  const patternNames = pattern.trim() ? applyNamePattern(pattern, patternRows.length) : [];
  const applyPattern = () => {
    const names = new Map(patternRows.map((r, i) => [r.key, patternNames[i]]));
    setItems((s) => s.map((x) => (names.has(x.key) ? { ...x, title: names.get(x.key)! } : x)));
    setNameErrors({});
  };
  const [summary, setSummary] = useState<string | null>(null);
  const saveOne = async (it: Pending) => {
    setItem(it.key, { state: it.file ? "converting" : "saving", error: undefined, progress: undefined });
    const meta = {
        title: it.title.trim(),
        asset_type: it.asset_type,
        business,
        project_url: projectUrl || null,
        notes: notes || null,
        category: cat.category,
        product_ids: cat.product_ids,
        ingredient_ids: cat.ingredient_ids,
        is_full_lineup: cat.is_full_lineup,
        context_label: cat.context_label || null,
        shot_date: cat.shot_date || null,
      };
      try {
        if (it.file) {
          const r = await uploadAsset(it.file, meta, {
            onStage: (stage) => setItem(it.key, { state: stage }),
            onProgress: (f) => setItem(it.key, { progress: f }),
          });
          setItem(it.key, { state: "done", previewFailed: r.previewFailed });
        } else {
          await createLinkAssetApi({ ...meta, url: it.url });
          setItem(it.key, { state: "done" });
        }
        return true;
      } catch (e) {
        setItem(it.key, { state: "error", error: (e as Error).message });
        return false;
      }
  };
  /** Checks the shared fields and names, then saves: up to three uploads at a time (previews are made one at a time). */
  const saveAll = async (only?: Pending) => {
    const errs = clientErrors(data, cat);
    const nErrs: Record<string, string> = {};
    const todo = only ? [only] : open;
    for (const it of todo) {
      const e = assetNameError(it.title);
      if (e) nErrs[it.key] = e;
    }
    setErrors(errs);
    setNameErrors(nErrs);
    if (Object.keys(errs).length || Object.keys(nErrs).length) return;
    setBusy(true);
    setSummary(null);
    const queue = [...todo];
    const failed: string[] = [];
    let saved = 0;
    const worker = async () => {
      for (let it = queue.shift(); it; it = queue.shift()) {
        if (await saveOne(it)) saved++;
        else failed.push(it.title.trim() || (it.file ? it.file.name : it.url));
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    setBusy(false);
    if (todo.length > 1 || failed.length) setSummary(`Saved ${saved} of ${todo.length}.${failed.length ? ` Not saved: ${failed.join(", ")}.` : ""}`);
  };
  const done = items.length > 0 && items.every((i) => i.state === "done");
  return (
    <Dialog title="Add assets" onClose={done ? onDone : onClose} wide>
      <div className="space-y-4 text-fg">
        <div className={`${card} space-y-2`}>
          <p className="text-xs font-semibold">1. Files and links</p>
          <input type="file" multiple accept={UPLOAD_ACCEPT} aria-label="Files" onChange={(e) => { const files = e.target.files; void addFiles(files).then(() => { e.target.value = ""; }); }} className="text-sm" />
          <p className="text-[11px]">PNG, JPG, WebP, PDF or HEIC up to 25 MB; GIF, MP4 or MOV up to 1 GB (over 45 MB they&apos;re stored in Google Drive). Files are private and open through the ERP.</p>
          <div className="flex flex-wrap items-end gap-2">
            <input aria-label="Paste a link" placeholder="https://" value={link} onChange={(e) => setLink(e.target.value)} className={`${input} w-72`} />
            <button type="button" className={btn} onClick={addLink}>Add link</button>
          </div>
          <p className="text-[11px]">{VIDEO_LINK_HINT}</p>
          {fileError && <p className="text-xs text-danger-700">{fileError}</p>}
        </div>
        <div className={`${card} space-y-2`}>
          <p className="text-xs font-semibold">2. Category and tags (applied to every item)</p>
          <CategoryFields data={data} value={cat} onChange={setCat} errors={errors} onNewTag={() => void reload()} />
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Select name="aa-business" label="Business" value={business} onChange={setBusiness} options={BUSINESSES} />
            <TextField name="aa-project" label="Editing project link (optional)" value={projectUrl} onChange={setProjectUrl} placeholder="https://" />
          </div>
          <TextArea name="aa-notes" label="Notes" value={notes} onChange={setNotes} rows={2} />
        </div>
        <div className="space-y-1">
          <p className="text-xs font-semibold">3. Name each item ({items.length})</p>
          {open.length > 1 && (
            <div className="flex flex-wrap items-end gap-2 rounded-md border border-line p-2" data-testid="name-pattern">
              <label className="text-xs">
                Name pattern
                <input aria-label="Name pattern" placeholder="Gum flat lay {n}" value={pattern} onChange={(e) => setPattern(e.target.value)} className={`${input} ml-2 w-56`} />
              </label>
              <button type="button" className={btn} onClick={applyPattern} disabled={!pattern.trim() || patternRows.length === 0}>Apply to {patternRows.length} checked</button>
              {patternNames.length > 0 && <p className="w-full text-[11px]" data-testid="name-pattern-preview">Preview: {patternNames.slice(0, 3).join(", ")}{patternNames.length > 3 ? ", …" : ""}</p>}
            </div>
          )}
          {items.length === 0 ? (
            <p className="text-xs">Nothing added yet.</p>
          ) : (
            <table className="min-w-full text-left text-xs" data-testid="add-assets-table">
              <thead className="bg-surface-muted"><tr>{["", "Item", "Kind", "Name", "Type", "Status", ""].map((h, i) => <th key={i} className="px-2 py-1 font-semibold">{h}</th>)}</tr></thead>
              <tbody>
                {items.map((it) => (
                  <tr key={it.key} className="border-t border-line-soft align-top">
                    <td className="px-2 py-1">{it.state !== "done" && <input type="checkbox" aria-label="Include in name pattern" checked={it.checked} onChange={() => setItem(it.key, { checked: !it.checked })} />}</td>
                    <td className="max-w-40 truncate px-2 py-1">{it.file ? it.file.name : it.url}</td>
                    <td className="whitespace-nowrap px-2 py-1" data-testid="add-kind">{it.file && it.kind ? `${KIND_BADGE[it.kind]} · ${sizeLabel(it.file.size)}` : "Link"}</td>
                    <td className="px-2 py-1">
                      <input
                        aria-label="Name"
                        required
                        placeholder={it.file ? "" : "Name this link"}
                        value={it.title}
                        onFocus={(e) => e.currentTarget.select()}
                        onChange={(e) => { setItem(it.key, { title: e.target.value }); setNameErrors((n) => ({ ...n, [it.key]: "" })); }}
                        className={`${input} w-48`}
                        disabled={it.state === "done"}
                      />
                      {nameErrors[it.key] && <p className="text-xs text-danger-700" role="alert">{nameErrors[it.key]}</p>}
                      {!nameErrors[it.key] && it.state !== "done" && hasDuplicateName(data.assets, it.title) && <p className="text-xs text-warning-800">Another asset has this name</p>}
                    </td>
                    <td className="px-2 py-1">
                      <select aria-label="Type" value={it.asset_type} onChange={(e) => setItem(it.key, { asset_type: e.target.value })} className={`${input} w-28`} disabled={it.state === "done"}>
                        {ASSET_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
                      </select>
                    </td>
                    <td className="px-2 py-1">
                      <span data-testid="add-status">
                        {it.state === "waiting" && "Waiting"}
                        {it.state === "converting" && (it.kind === "heic" || it.kind === "gif" || isVideoKind(it.kind) ? "Making preview…" : "Checking…")}
                        {it.state === "uploading" && `Uploading${it.progress !== undefined ? ` ${Math.round(it.progress * 100)}%` : "…"}`}
                        {it.state === "saving" && "Saving…"}
                        {it.state === "done" && <span className="text-success-800">{it.previewFailed ? "Saved (no preview)" : "Saved"}</span>}
                        {it.state === "error" && <span className="text-danger-700">{it.error}</span>}
                      </span>
                      {it.state === "uploading" && it.progress !== undefined && (
                        <span className="mt-1 block h-1.5 w-24 overflow-hidden rounded bg-surface-stronger" aria-hidden="true"><span className="block h-full bg-emerald-700" style={{ width: `${Math.round(it.progress * 100)}%` }} /></span>
                      )}
                      {it.state === "error" && <button type="button" className={`${btn} mt-1`} onClick={() => void saveAll(it)} disabled={busy}>Retry</button>}
                    </td>
                    <td className="px-2 py-1">{it.state !== "done" && <button type="button" className={btn} onClick={() => setItems((s) => s.filter((x) => x.key !== it.key))} aria-label="Remove">✕</button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {busy && <p className="text-xs">Saving {items.filter((i) => i.state === "done").length} of {items.length}…</p>}
          {summary && !busy && <p className="text-xs" data-testid="add-summary">{summary}</p>}
        </div>
        <div className="flex justify-end gap-2">
          {done ? (
            <button type="button" className={btnPrimary} onClick={onDone}>Done</button>
          ) : (
            <>
              <button type="button" className={btn} onClick={items.some((i) => i.state === "done") ? onDone : onClose}>Close</button>
              <button type="button" className={btnPrimary} onClick={() => void saveAll()} disabled={busy || items.length === 0}>{busy ? "Saving…" : `Save ${items.filter((i) => i.state !== "done").length}`}</button>
            </>
          )}
        </div>
      </div>
    </Dialog>
  );
}

// --- Edit one asset -------------------------------------------------------------------------------------
function EditAssetDialog({ data, asset, onClose, onSaved, reload }: { data: MarketingData; asset: AssetX; onClose: () => void; onSaved: () => void; reload: () => Promise<void> }) {
  const [v, setV] = useState({ title: asset.title, asset_type: asset.asset_type, business: asset.business as string, status: asset.status as string, url: asset.url ?? "", project_url: asset.project_url ?? "", notes: asset.notes ?? "" });
  const [cat, setCat] = useState<CategoryValue>(
    emptyCategory({ category: asset.category ?? "", product_ids: asset.product_ids, ingredient_ids: asset.ingredient_ids, is_full_lineup: !!asset.is_full_lineup, context_label: asset.context_label ?? "", shot_date: asset.shot_date ?? "" }),
  );
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<string | null>(null);
  const set = (k: keyof typeof v) => (x: string) => setV((s) => ({ ...s, [k]: x }));
  const save = async () => {
    const errs = clientErrors(data, cat, !!asset.category || !!cat.category);
    const nameErr = assetNameError(v.title);
    if (nameErr) errs.title = nameErr;
    setErrors(errs);
    if (Object.keys(errs).length) return;
    try {
      await updateAssetApi(asset.id, {
        ...v,
        category: cat.category || null,
        product_ids: cat.product_ids,
        ingredient_ids: cat.ingredient_ids,
        is_full_lineup: cat.is_full_lineup,
        context_label: cat.context_label || null,
        shot_date: cat.shot_date || null,
      });
      if (v.status !== asset.status) await updateAssetApi(asset.id, { status: v.status });
      onSaved();
    } catch (e) {
      setMessage((e as Error).message);
      setErrors((e as GrowthApiError).fields ?? {});
    }
  };
  return (
    <Dialog title="Edit asset" onClose={onClose} wide>
      <div className="space-y-3 text-fg">
        <ErrorSummary message={message} errors={errors} />
        {!asset.category && <p className={infoBox}>This asset has no category yet. Choose one to sort it.</p>}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <TextField name="ea-title" label="Name" value={v.title} onChange={set("title")} required error={errors.title} hint={hasDuplicateName(data.assets, v.title, asset.id) ? "Another asset has this name" : undefined} />
          <Select name="ea-type" label="Type" value={v.asset_type} onChange={set("asset_type")} options={ASSET_TYPES} />
          <Select name="ea-business" label="Business" value={v.business} onChange={set("business")} options={BUSINESSES} />
          <Select name="ea-status" label="Status" value={v.status} onChange={set("status")} options={[{ value: "draft", label: "Draft" }, { value: "ready", label: "Ready" }, { value: "archived", label: "Archived" }]} />
        </div>
        {asset.source === "link" && <TextField name="ea-url" label="Link" value={v.url} onChange={set("url")} error={errors.url} hint={VIDEO_LINK_HINT} />}
        <CategoryFields data={data} value={cat} onChange={setCat} errors={errors} onNewTag={() => void reload()} />
        <TextField name="ea-project" label="Editing project link (optional)" value={v.project_url} onChange={set("project_url")} placeholder="https://" error={errors.project_url} />
        <TextArea name="ea-notes" label="Notes" value={v.notes} onChange={set("notes")} rows={2} error={errors.notes} />
        <div className="flex justify-end gap-2">
          <button type="button" className={btn} onClick={onClose}>Cancel</button>
          <button type="button" className={btnPrimary} onClick={save}>Save</button>
        </div>
      </div>
    </Dialog>
  );
}

// --- Bulk: set category and tags ---------------------------------------------------------------------------
function BulkCategoryDialog({ data, ids, onClose, onDone, reload }: { data: MarketingData; ids: string[]; onClose: () => void; onDone: (msg: string) => void; reload: () => Promise<void> }) {
  const [cat, setCat] = useState<CategoryValue>(emptyCategory());
  const [replaceTags, setReplaceTags] = useState(true);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<string | null>(null);
  return (
    <Dialog title={`Set category and tags (${ids.length} assets)`} onClose={onClose} wide>
      <div className="space-y-3 text-fg">
        <ErrorSummary message={message} errors={errors} />
        <CategoryFields data={data} value={cat} onChange={setCat} errors={errors} onNewTag={() => void reload()} />
        <Checkbox name="bulk-replace" label="Replace each asset's product and ingredient tags with these" checked={replaceTags} onChange={setReplaceTags} />
        <p className="text-[11px]">Assets that don&apos;t meet the category&apos;s rule are left unchanged and listed.</p>
        <div className="flex justify-end gap-2">
          <button type="button" className={btn} onClick={onClose}>Cancel</button>
          <button
            type="button"
            className={btnPrimary}
            onClick={async () => {
              if (!cat.category) {
                setErrors({ category: "Choose a category." });
                return;
              }
              try {
                const body: Record<string, unknown> = { ids, action: "set_category", category: cat.category, is_full_lineup: cat.is_full_lineup, context_label: cat.context_label || null };
                if (replaceTags) Object.assign(body, { product_ids: cat.product_ids, ingredient_ids: cat.ingredient_ids });
                const r = await assetBulkApi(body);
                onDone(r.failed.length ? `Updated ${r.updated}. Not changed: ${r.failed.map((f) => `${f.title} (${f.error})`).join("; ")}` : `Updated ${r.updated} asset${r.updated === 1 ? "" : "s"}.`);
              } catch (e) {
                setMessage((e as Error).message);
                setErrors((e as GrowthApiError).fields ?? {});
              }
            }}
          >
            Apply
          </button>
        </div>
      </div>
    </Dialog>
  );
}

// --- Ingredient tags ----------------------------------------------------------------------------------------
function IngredientTagsDialog({ data, reload, onClose }: { data: MarketingData; reload: () => Promise<void>; onClose: () => void }) {
  const [name, setName] = useState("");
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [rawOpen, setRawOpen] = useState(false);
  const run = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
      await reload();
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    }
  };
  return (
    <Dialog title="Ingredient tags" onClose={onClose} wide>
      <div className="space-y-3 text-fg">
        {error && <p className={errorBox}>{error}</p>}
        <div className="flex flex-wrap items-end gap-2">
          <TextField name="tag-new" label="New tag" value={name} onChange={setName} />
          <button type="button" className={btnPrimary} onClick={async () => { if (await run(() => saveIngredientTagApi(null, { name }))) setName(""); }}>Add</button>
          {data.is_admin && <button type="button" className={btn} onClick={() => setRawOpen(true)}>Add from Raw Materials</button>}
        </div>
        <ul className="divide-y divide-line-soft rounded-md border border-line" data-testid="ingredient-tags">
          {data.ingredientTags.map((t) => (
            <li key={t.id} className={`flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm ${t.archived_at ? "opacity-60" : ""}`}>
              {editing?.id === t.id ? (
                <input aria-label="Tag name" value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} className={`${input} w-64`} />
              ) : (
                <span>{t.name} {t.archived_at && <Badge>Archived</Badge>}</span>
              )}
              <span className="flex gap-1">
                {editing?.id === t.id ? (
                  <>
                    <button type="button" className={btnPrimary} onClick={async () => { if (await run(() => saveIngredientTagApi(t.id, { name: editing.name }))) setEditing(null); }}>Save</button>
                    <button type="button" className={btn} onClick={() => setEditing(null)}>Cancel</button>
                  </>
                ) : (
                  <>
                    {!t.archived_at && <button type="button" className={btn} onClick={() => setEditing({ id: t.id, name: t.name })}>Rename</button>}
                    <button type="button" className={btn} onClick={() => run(() => saveIngredientTagApi(t.id, t.archived_at ? { restore: true } : { archive: true }))}>{t.archived_at ? "Restore" : "Archive"}</button>
                  </>
                )}
              </span>
            </li>
          ))}
        </ul>
        {rawOpen && data.is_admin && <RawMaterialsDialog data={data} onClose={() => setRawOpen(false)} onDone={async () => { setRawOpen(false); await reload(); }} />}
      </div>
    </Dialog>
  );
}

/** Admin only: names of raw materials (never quantities, costs or suppliers), copied into tags. */
function RawMaterialsDialog({ data, onClose, onDone }: { data: MarketingData; onClose: () => void; onDone: () => void }) {
  const [names, setNames] = useState<string[] | null>(null);
  const [sel, setSel] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const have = new Set(data.ingredientTags.filter((t) => !t.archived_at).map((t) => t.name.toLowerCase()));
  useEffect(() => {
    let cancelled = false;
    void rawMaterialNamesApi()
      .then((r) => !cancelled && setNames(r.names))
      .catch((e: Error) => !cancelled && setError(e.message));
    return () => {
      cancelled = true;
    };
  }, []);
  return (
    <ConfirmDialog
      title="Add tags from Raw Materials"
      confirmLabel={`Add ${sel.length || ""}`.trim()}
      busy={false}
      error={error}
      onClose={onClose}
      onConfirm={async () => {
        try {
          await tagsFromRawMaterialsApi(sel);
          onDone();
        } catch (e) {
          setError((e as Error).message);
        }
      }}
    >
      <p className="text-xs">Names only. Tags are copies and don&apos;t stay linked to Raw Materials.</p>
      {!names && !error && <p className="text-xs">Loading…</p>}
      {names && (
        <ul className="max-h-72 space-y-0.5 overflow-y-auto rounded-md border border-line p-1" data-testid="raw-material-names">
          {names.map((n) => {
            const exists = have.has(n.toLowerCase());
            return (
              <li key={n}>
                <label className={`flex items-center gap-2 text-sm ${touch} ${exists ? "opacity-60" : ""}`}>
                  <input type="checkbox" disabled={exists} checked={sel.includes(n)} onChange={() => setSel((s) => (s.includes(n) ? s.filter((x) => x !== n) : [...s, n]))} /> {n}
                  {exists && <span className="text-xs">(already a tag)</span>}
                </label>
              </li>
            );
          })}
        </ul>
      )}
    </ConfirmDialog>
  );
}

// --- Asset categories --------------------------------------------------------------------------
/**
 * Add categories, and delete one once no asset uses it (archived assets
 * count). The six built-ins can be deleted too when empty; their rules
 * (for example Product needing one product) go with them.
 */
export function ManageCategoriesDialog({ data, reload, onClose, onDeleted }: { data: MarketingData; reload: () => Promise<void>; onClose: () => void; onDeleted?: (key: string) => void }) {
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<{ key: string; label: string } | null>(null);
  const add = async () => {
    const err = categoryNameError(name, data.assetCategories);
    if (err) return setError(err);
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const r = await createAssetCategoryApi(name.trim().replace(/\s+/g, " "));
      setName("");
      setMessage(`Added ${r.category.label}.`);
      await reload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const remove = async (key: string) => {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const r = await deleteAssetCategoryApi(key);
      setConfirm(null);
      setMessage(`Deleted ${r.deleted}.`);
      onDeleted?.(key);
      await reload();
    } catch (e) {
      setError((e as Error).message);
      setConfirm(null);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog title="Asset categories" onClose={onClose} wide>
      <div className="space-y-3 text-sm text-fg" data-testid="manage-categories-dialog">
        {error && <p className={errorBox} role="alert">{error}</p>}
        {message && <p className={infoBox} role="status">{message}</p>}
        <div className="flex flex-wrap items-end gap-2">
          <label className="text-xs">
            New category
            <input
              aria-label="New category name"
              placeholder="Production"
              value={name}
              maxLength={80}
              onChange={(e) => { setName(e.target.value); setError(null); }}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void add(); } }}
              className={`${input} ml-2 w-56`}
            />
          </label>
          <button type="button" className={btnPrimary} onClick={() => void add()} disabled={busy || !name.trim()}>Add category</button>
        </div>
        <p className="text-[11px]">A category can be deleted once no asset is in it, archived assets included. Move assets with Edit or &quot;Set category and tags&quot; first.</p>
        <table className="min-w-full text-left text-xs">
          <thead className="bg-surface-muted"><tr><th className="px-2 py-1 font-semibold">Category</th><th className="px-2 py-1 font-semibold">Assets</th><th className="px-2 py-1 font-semibold" /></tr></thead>
          <tbody>
            {data.assetCategories.map((c) => {
              const inUse = data.assets.filter((a) => a.category === c.key);
              const archived = inUse.filter((a) => a.status === "archived").length;
              const blocker = categoryDeleteBlocker(c.key, data.assets);
              return (
                <tr key={c.key} className="border-t border-line-soft align-top" data-testid="category-row">
                  <td className="px-2 py-1 font-medium">{c.label}</td>
                  <td className="px-2 py-1">{inUse.length}{archived ? ` (${archived} archived)` : ""}</td>
                  <td className="px-2 py-1 text-right">
                    {confirm?.key === c.key ? (
                      <span className="inline-flex items-center gap-1">
                        Delete {c.label}?
                        <button type="button" className={btn} onClick={() => setConfirm(null)} disabled={busy}>Keep</button>
                        <button type="button" className={btnDanger} onClick={() => void remove(c.key)} disabled={busy}>Delete</button>
                      </span>
                    ) : (
                      <button type="button" className={btn} onClick={() => setConfirm(c)} disabled={busy || !!blocker} title={blocker ?? `Delete ${c.label}`} aria-label={`Delete ${c.label}`}>Delete</button>
                    )}
                    {blocker && <p className="mt-1 text-[11px]">{blocker}</p>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <div className="flex justify-end"><button type="button" className={btn} onClick={onClose}>Done</button></div>
      </div>
    </Dialog>
  );
}
