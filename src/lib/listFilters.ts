/**
 * Small list helpers for tables (pure, tested): word search in any order,
 * natural name ordering, pagination with page numbers, and the Products &
 * BOM business filter.
 */

const fold = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();

/** Every word of the query appears somewhere in the text, in any order, ignoring case and accents. */
export function matchesWordsInAnyOrder(text: string | null | undefined, query: string): boolean {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = fold(text ?? "");
  return words.every((w) => hay.includes(w));
}

const collator = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
/** Case-insensitive natural order ("Jar 2" before "Jar 10"). */
export const naturalCompare = (a: string, b: string) => collator.compare(a, b);

/** One page of `size` (default 50): 1-based page clamped to the range, and the slice bounds. */
export function paginate(total: number, page: number, size = 50) {
  const pages = Math.max(1, Math.ceil(total / size));
  const p = Math.min(Math.max(1, Math.floor(page) || 1), pages);
  const from = total === 0 ? 0 : (p - 1) * size;
  const to = Math.min(total, p * size);
  return { page: p, pages, from, to };
}

/** Page buttons with ellipses: 1 … 4 5 6 … 12. */
export function pageNumbers(page: number, pages: number): Array<number | "…"> {
  if (pages <= 7) return Array.from({ length: pages }, (_, i) => i + 1);
  const out: Array<number | "…"> = [1];
  const start = Math.max(2, page - 1);
  const end = Math.min(pages - 1, page + 1);
  if (start > 2) out.push("…");
  for (let i = start; i <= end; i++) out.push(i);
  if (end < pages - 1) out.push("…");
  out.push(pages);
  return out;
}

export type Business = "all" | "botaniqals" | "minileaf";
export const businessFromParam = (v: string | null | undefined): Business => (v === "botaniqals" || v === "minileaf" ? v : "all");

/** MiniLeaf = is_microgreen true; BotanIQals = false or blank. */
export const businessOf = (p: { is_microgreen: boolean | null | undefined }): "botaniqals" | "minileaf" => (p.is_microgreen === true ? "minileaf" : "botaniqals");

export function filterProductsByBusiness<T extends { is_microgreen: boolean | null | undefined }>(products: readonly T[], business: Business): T[] {
  return business === "all" ? [...products] : products.filter((p) => businessOf(p) === business);
}

export function businessCounts(products: ReadonlyArray<{ is_microgreen: boolean | null | undefined }>) {
  const minileaf = products.filter((p) => p.is_microgreen === true).length;
  return { all: products.length, botaniqals: products.length - minileaf, minileaf };
}
