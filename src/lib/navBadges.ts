/**
 * Sidebar count badges, config-driven. A sidebar item lists badge keys in
 * the catalog (src/lib/access/catalog.ts, `badges: [...]`); this file says
 * what each key counts, which feature it needs, its color style, and how it
 * reads to screen readers. Adding a badge later is one entry here plus the
 * key on the item.
 */
import type { FeatureKey, NavBadgeKey } from "@/lib/access/catalog";
import { queueCounts, type QueueOrder } from "@/lib/orderQueues";

export type { NavBadgeKey };
export type NavBadgeTone = "neutral" | "danger";
export type NavBadgeCounts = Partial<Record<NavBadgeKey, number>>;

export const NAV_BADGES: Record<NavBadgeKey, { feature: FeatureKey; tone: NavBadgeTone; describe: string }> = {
  pickList: { feature: "fulfillment.pick_list", tone: "neutral", describe: "waiting to be picked" },
  readyToShip: { feature: "fulfillment.orders", tone: "neutral", describe: "ready to ship" },
  flagged: { feature: "fulfillment.orders", tone: "danger", describe: "flagged" },
};

/** The counts for the badges whose feature the caller holds (the rest are left out). */
export function badgeCountsFor(orders: QueueOrder[], holds: (feature: FeatureKey) => boolean): NavBadgeCounts {
  const all = queueCounts(orders);
  const out: NavBadgeCounts = {};
  for (const key of Object.keys(NAV_BADGES) as NavBadgeKey[]) {
    if (holds(NAV_BADGES[key].feature)) out[key] = all[key];
  }
  return out;
}

/** "99+" above 99; null when there is nothing to show (0 or unknown). */
export function badgeText(n: number | null | undefined): string | null {
  if (n == null || !Number.isFinite(n) || n <= 0) return null;
  return n > 99 ? "99+" : String(Math.floor(n));
}

/** The link's accessible name with its counts, e.g. "Fulfillments, 3 ready to ship, 2 flagged". */
export function badgeAccessibleName(label: string, keys: readonly NavBadgeKey[] | undefined, counts: NavBadgeCounts): string {
  const parts = (keys ?? [])
    .map((k) => {
      const text = badgeText(counts[k]);
      return text ? `${text} ${NAV_BADGES[k].describe}` : null;
    })
    .filter(Boolean);
  return parts.length ? `${label}, ${parts.join(", ")}` : label;
}

/** Pages that change the counts fire this after they load, so the sidebar refetches at once. */
export const NAV_BADGES_REFRESH_EVENT = "kcg:nav-badges-refresh";

export function requestNavBadgesRefresh() {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(NAV_BADGES_REFRESH_EVENT));
}
