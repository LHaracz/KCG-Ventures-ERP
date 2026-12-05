/**
 * The Marketing & Sales sidebar change, applied to an older recorded sidebar:
 * Sales Data, Sales Stats and Retail leave Fulfillment, and a new last
 * BotanIQals group "Marketing & Sales" holds Launch Pipeline, Prospecting,
 * Marketing Hub, Retail, Sales Data and Sales Stats (in that order).
 */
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

export function legacySections(sb: { groups: readonly NewGroup[] }): Section[] {
  const out: Section[] = [];
  const botaniqals = sb.groups.filter((g) => g.key !== "microgreens").map((g) => ({ title: g.title, items: plain(g.items) }));
  if (botaniqals.length) out.push({ title: "BotanIQals", categories: botaniqals });
  const micro = sb.groups.find((g) => g.key === "microgreens");
  if (micro) out.push({ title: "MiniLeaf", items: plain(micro.items) });
  return out;
}

/** A whole sidebar in the older recorded shape. */
export function legacySidebar(sb: { top: readonly NewLeaf[]; employees: NewLeaf | null; groups: readonly NewGroup[] }) {
  return { top: plain(sb.top), employees: plainLeaf(sb.employees), sections: legacySections(sb) };
}

/** The older role-preview label ("BotanIQals › Group › Page" / "MiniLeaf › Page") for a new one ("Group › Page"). */
export function legacyPreview(labels: string[]): string[] {
  return labels.map((l) => (l.startsWith("Microgreens › ") ? `MiniLeaf › ${l.slice("Microgreens › ".length)}` : `BotanIQals › ${l}`));
}

/** A config item as recorded before icons and badges were added. */
export function withoutIcon<T extends { icon?: unknown; badges?: unknown }>(item: T): Omit<T, "icon" | "badges"> {
  const copy: Record<string, unknown> = { ...item };
  delete copy.icon;
  delete copy.badges;
  return copy as Omit<T, "icon" | "badges">;
}
