/**
 * Global search (Ctrl+K), pure parts: which groups a person may search,
 * matching (every word in any order, via the shared matcher; order numbers
 * with or without "#"), grouping and limits, and the highlight split. The
 * server route (src/app/api/search/route.ts) and the dialog
 * (src/components/GlobalSearch.tsx) both use these.
 */
import { buildSidebar, hasAnyFeature, hasFeature, type AccessSummary, type FeatureKey, type NavIconName } from "@/lib/access/catalog";
import { matchesWordsInAnyOrder } from "@/lib/listFilters";

export const SEARCH_MIN_LENGTH = 2;
export const PER_GROUP = 6;
export const TOTAL_LIMIT = 40;

/** Fixed group order. */
export const SEARCH_GROUPS = ["pages", "orders", "products", "ingredients", "suppliers", "purchase_orders", "lots_batches", "sops", "retailers"] as const;
export type SearchGroup = (typeof SEARCH_GROUPS)[number];

export const GROUP_LABELS: Record<SearchGroup, string> = {
  pages: "Pages",
  orders: "Orders",
  products: "Products",
  ingredients: "Ingredients",
  suppliers: "Suppliers",
  purchase_orders: "Purchase orders",
  lots_batches: "Lots and batches",
  sops: "SOPs",
  retailers: "Retailers",
};

/** The same lucide set as the sidebar. */
export const GROUP_ICONS: Record<SearchGroup, NavIconName> = {
  pages: "LayoutDashboard",
  orders: "PackageOpen",
  products: "ListTree",
  ingredients: "Boxes",
  suppliers: "Truck",
  purchase_orders: "ShoppingCart",
  lots_batches: "Waypoints",
  sops: "FileText",
  retailers: "Store",
};

/** One result: only these four fields ever leave the server. */
export type SearchResult = { type: SearchGroup; label: string; secondary: string; href: string; icon?: NavIconName };

/**
 * Which groups a person may search: the same features as the pages the
 * results open. Customer data (orders) needs Fulfillments; supplier data
 * needs Procurement; retailers are admin-only like the Retail pages.
 */
export function searchableGroups(access: AccessSummary | null): Set<SearchGroup> {
  const out = new Set<SearchGroup>(["pages"]);
  const has = (k: FeatureKey) => hasFeature(access, k);
  if (has("fulfillment.orders")) out.add("orders");
  if (has("production.products_bom")) out.add("products");
  if (hasAnyFeature(access, ["inventory.raw_materials", "inventory.purchase_orders"])) out.add("ingredients");
  if (has("inventory.purchase_orders")) {
    out.add("suppliers");
    out.add("purchase_orders");
  }
  if (hasAnyFeature(access, ["compliance.logs", "inventory.finished_products"])) out.add("lots_batches");
  if (has("compliance.sops")) out.add("sops");
  if (!!access?.active && access.isAdmin) out.add("retailers");
  return out;
}

/** "#2663", " 2663 " → "2663". */
export const normalizeOrderNumber = (s: string | null | undefined) => String(s ?? "").trim().replace(/^#+\s*/, "");

/** The query with a leading "#" dropped from each word, so order numbers match either way. */
export const searchQuery = (q: string) =>
  q
    .trim()
    .split(/\s+/)
    .map((w) => w.replace(/^#+/, ""))
    .filter(Boolean)
    .join(" ");

/** Every word of the query in any order (case- and accent-insensitive), "#" ignored. */
export function matches(text: string | null | undefined, q: string): boolean {
  const query = searchQuery(q);
  if (!query) return false;
  return matchesWordsInAnyOrder(String(text ?? "").replace(/#/g, " "), query);
}

/** "Jane Doe" → "Jane D." (first name and last initial only). */
export function firstNameLastInitial(name: string | null | undefined): string | null {
  const parts = String(name ?? "").trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return null;
  return parts.length === 1 ? parts[0] : `${parts[0]} ${parts[parts.length - 1][0].toUpperCase()}.`;
}

/** Fixed group order, at most PER_GROUP per group and TOTAL_LIMIT overall; only the four fields. */
export function groupAndLimit(results: SearchResult[]): SearchResult[] {
  const out: SearchResult[] = [];
  for (const g of SEARCH_GROUPS) {
    for (const r of results.filter((x) => x.type === g).slice(0, PER_GROUP)) {
      if (out.length >= TOTAL_LIMIT) return out;
      out.push({ type: r.type, label: r.label, secondary: r.secondary, href: r.href });
    }
  }
  return out;
}

/** The person's visible pages, in sidebar order (secondary = the group). */
export function pageEntries(access: AccessSummary | null): Array<SearchResult & { icon: NavIconName }> {
  const sb = buildSidebar(access);
  return [
    ...sb.top.map((p) => ({ type: "pages" as const, label: p.label, secondary: "", href: p.href, icon: p.icon })),
    ...sb.groups.flatMap((g) => g.items.map((p) => ({ type: "pages" as const, label: p.label, secondary: g.title, href: p.href, icon: p.icon }))),
  ];
}

export function pageResults(access: AccessSummary | null, q: string): SearchResult[] {
  return pageEntries(access).filter((p) => matches(`${p.label} ${p.secondary}`, q));
}

/** Splits text into parts, marking the ones that match a query word (for bold). */
export function highlightParts(text: string, q: string): Array<{ text: string; hit: boolean }> {
  const words = searchQuery(q)
    .toLowerCase()
    .split(" ")
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);
  if (!words.length || !text) return [{ text, hit: false }];
  const lower = text.toLowerCase();
  const marks = new Array<boolean>(text.length).fill(false);
  for (const w of words) {
    let i = lower.indexOf(w);
    while (i !== -1) {
      for (let k = i; k < i + w.length; k++) marks[k] = true;
      i = lower.indexOf(w, i + w.length);
    }
  }
  const parts: Array<{ text: string; hit: boolean }> = [];
  for (let i = 0; i < text.length; i++) {
    const last = parts[parts.length - 1];
    if (last && last.hit === marks[i]) last.text += text[i];
    else parts.push({ text: text[i], hit: marks[i] });
  }
  return parts;
}
