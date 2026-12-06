/**
 * Browser tab titles: "(n) {Page name} · KCG Ventures ERP". n is the sum of
 * the count badges this person sees in the sidebar (capped at "99+"), left
 * out when 0. Page names come from the sidebar; detail pages pass a specific
 * label built with the helpers below, which keep only record numbers (never
 * customer names or other personal data). Pure.
 */
import type { NavBadgeKey, Sidebar } from "@/lib/access/catalog";
import type { NavBadgeCounts } from "@/lib/navBadges";

export const APP_TITLE = "KCG Ventures ERP";

export function countText(n: number): string | null {
  if (!Number.isFinite(n) || n <= 0) return null;
  return n > 99 ? "99+" : String(Math.floor(n));
}

export function composeTitle(base: string | null | undefined, count: number): string {
  const name = (base ?? "").trim();
  const head = name ? `${name} · ${APP_TITLE}` : APP_TITLE;
  const c = countText(count);
  return c ? `(${c}) ${head}` : head;
}

/** The badges this person sees in the sidebar, each counted once. */
export function sidebarBadgeTotal(sidebar: Pick<Sidebar, "top" | "groups"> | null | undefined, counts: NavBadgeCounts): number {
  if (!sidebar) return 0;
  const keys = new Set<NavBadgeKey>();
  for (const item of [...sidebar.top, ...sidebar.groups.flatMap((g) => g.items)]) for (const k of item.badges ?? []) keys.add(k);
  let total = 0;
  for (const k of keys) total += Math.max(0, Number(counts[k] ?? 0) || 0);
  return total;
}

/** The sidebar label for a path: exact match first, then the longest parent page; "/" is the Dashboard. */
export function titleFromPath(pathname: string | null | undefined, sidebar: Pick<Sidebar, "top" | "groups"> | null | undefined): string | null {
  const path = (pathname ?? "/").split(/[?#]/)[0].replace(/\/+$/, "") || "/";
  if (path === "/") return "Dashboard";
  const leaves = sidebar ? [...sidebar.top, ...sidebar.groups.flatMap((g) => g.items)] : [];
  let best: { href: string; label: string } | null = null;
  for (const l of leaves) {
    if (l.href === "/") continue;
    if (path === l.href || path.startsWith(`${l.href}/`)) {
      if (!best || l.href.length > best.href.length) best = l;
    }
  }
  return best?.label ?? null;
}

/** Only the record number survives (letters, digits, "#", "-", "_", "."). */
const recordNumber = (s: string | null | undefined) => String(s ?? "").replace(/[^A-Za-z0-9#._-]/g, "").slice(0, 40);

/** "Order #2663 · Fulfillments". */
export function orderTitle(orderName: string | null | undefined): string {
  const n = recordNumber(orderName).replace(/^#+/, "");
  return n ? `Order #${n} · Fulfillments` : "Order · Fulfillments";
}
/** "BQ-2026-001 · Purchase Orders". */
export const poTitle = (poNumber: string | null | undefined) => (recordNumber(poNumber) ? `${recordNumber(poNumber)} · Purchase Orders` : "Purchase Orders");
/** "Entry 42 · Receiving Log" (or the log's name). */
export const logEntryTitle = (entryNumber: number | string | null | undefined, logName = "Logs") =>
  recordNumber(String(entryNumber ?? "")) ? `Entry ${recordNumber(String(entryNumber))} · ${logName.replace(/[^\w &/-]/g, "").slice(0, 40)}` : logName;
