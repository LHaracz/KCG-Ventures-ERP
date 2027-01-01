/**
 * The Marketing & Sales sidebar change, applied to an older recorded sidebar:
 * Sales Data, Sales Stats and Retail leave Fulfillment, and a new last
 * BotanIQals group "Marketing & Sales" holds Launch Pipeline, Prospecting,
 * Marketing Hub, Retail, Sales Data and Sales Stats (in that order).
 */
import { ADMIN_GROUP_ITEMS, TOP_ITEMS } from "@/lib/access/catalog";

type Leaf = { href: string; label: string };
export type Section = { title: string; items?: Leaf[]; categories?: Array<{ title: string; items: Leaf[] }> };

export const MARKETING_SALES_ITEMS: Leaf[] = [
  { href: "/growth/launches", label: "Launch Pipeline" },
  { href: "/growth/prospecting", label: "Prospecting" },
  { href: "/growth/marketing", label: "Marketing Hub" },
  { href: "/fulfillment/retail", label: "Retail" },
  { href: "/sales-data", label: "Sales Data" },
  { href: "/stats", label: "Sales Stats" },
];
const MOVED = new Set(["/sales-data", "/stats", "/fulfillment/retail"]);

export function withMarketingSales<T extends Section>(sections: readonly T[]): T[] {
  const out = JSON.parse(JSON.stringify(sections)) as T[];
  const botaniqals = out.find((s) => s.title === "BotanIQals");
  if (!botaniqals?.categories) return out;
  const f = botaniqals.categories.find((c) => c.title === "Fulfillment");
  if (f) f.items = f.items.filter((i) => !MOVED.has(i.href));
  botaniqals.categories.push({ title: "Marketing & Sales", items: MARKETING_SALES_ITEMS.map((i) => ({ ...i })) });
  return out;
}

/**
 * The simplified sidebar (business headers removed): the former BotanIQals
 * groups are top-level groups and the MiniLeaf pages are the last group,
 * "Microgreens". These helpers show a new sidebar in the older recorded shape
 * (href and label only), so the earlier tests keep checking that no item was
 * renamed, removed, reordered or regrouped.
 */
type NewLeaf = { href: string; label: string };
type NewGroup = { key: string; title: string; items: NewLeaf[] };

export const plain = (items: readonly NewLeaf[]): Leaf[] => items.map(({ href, label }) => ({ href, label }));
export const plainLeaf = (item: NewLeaf | null): Leaf | null => (item ? { href: item.href, label: item.label } : null);

/**
 * Pages added after these recordings, left out so the older tests keep
 * checking that nothing else moved. Each has its own test:
 * Lot Traceability (Compliance, after COAs): tests/unit/expiryTrace.test.ts.
 * Ops Metrics (Admin, after Employees, admin only): tests/unit/opsMetrics.ui.test.ts.
 * Business Profiles (Admin, last, admin only): tests/unit/businessProfiles.ui.test.ts.
 */
export const ADDED_LATER = new Set(["/compliance/lot-traceability", "/ops-metrics", "/business-profiles", "/google-workspace", "/activity-log"]);

export function legacySections(sb: { groups: readonly NewGroup[] }): Section[] {
  const out: Section[] = [];
  const botaniqals = sb.groups
    .filter((g) => g.key !== "microgreens" && g.key !== "admin")
    .map((g) => ({ title: g.title, items: plain(g.items.filter((i) => !ADDED_LATER.has(i.href))) }))
    .filter((g) => g.items.length > 0);
  if (botaniqals.length) out.push({ title: "BotanIQals", categories: botaniqals });
  const micro = sb.groups.find((g) => g.key === "microgreens");
  if (micro) out.push({ title: "MiniLeaf", items: plain(micro.items) });
  return out;
}

/**
 * Admin group: Schedule, Alerts and Notification Settings were the top items
 * after Dashboard, and Employees sat on its own below them.
 */
const adminItems = (sb: { groups: readonly NewGroup[] }) => sb.groups.find((g) => g.key === "admin")?.items ?? [];
export const legacyTop = (sb: { top: readonly NewLeaf[]; groups: readonly NewGroup[] }): Leaf[] =>
  plain([...sb.top, ...adminItems(sb).filter((i) => i.href !== "/employees" && !ADDED_LATER.has(i.href))]);
export const legacyEmployees = (sb: { groups: readonly NewGroup[] }): Leaf | null =>
  plainLeaf(adminItems(sb).find((i) => i.href === "/employees") ?? null);
/** The config items in the older shape (top items, and the Employees item). */
export const legacyTopDefs = () => [...TOP_ITEMS, ...ADMIN_GROUP_ITEMS.filter((i) => i.href !== "/employees" && !ADDED_LATER.has(i.href))].map(withoutIcon);
export const legacyEmployeesDef = () => withoutIcon(ADMIN_GROUP_ITEMS.find((i) => i.href === "/employees")!);

/** A whole sidebar in the older recorded shape. */
export function legacySidebar(sb: { top: readonly NewLeaf[]; groups: readonly NewGroup[] }) {
  return { top: legacyTop(sb), employees: legacyEmployees(sb), sections: legacySections(sb) };
}

/**
 * The older role-preview labels ("BotanIQals › Group › Page" / "MiniLeaf ›
 * Page") for new ones ("Group › Page"). The Admin group was not in the
 * preview before (its pages were top items), so it is left out.
 */
export function legacyPreview(labels: string[]): string[] {
  return labels
    .filter((l) => !l.startsWith("Admin › "))
    .map((l) => (l.startsWith("Microgreens › ") ? `MiniLeaf › ${l.slice("Microgreens › ".length)}` : `BotanIQals › ${l}`));
}

/** A config item as recorded before icons and badges were added. */
export function withoutIcon<T extends { icon?: unknown; badges?: unknown; description?: unknown }>(item: T): Omit<T, "icon" | "badges" | "description"> {
  const copy: Record<string, unknown> = { ...item };
  delete copy.icon;
  delete copy.badges;
  delete copy.description;
  return copy as Omit<T, "icon" | "badges" | "description">;
}
