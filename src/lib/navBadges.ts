/**
 * Sidebar count badges, config-driven. A sidebar item lists badge keys in
 * the catalog (src/lib/access/catalog.ts, `badges: [...]`); this file says
 * what each key counts, which feature it needs, its color style, and how it
 * reads to screen readers. Adding a badge later is one entry here plus the
 * key on the item.
 */
import { NAV_BADGE_FEATURES, type FeatureKey, type NavBadgeKey } from "@/lib/access/catalog";
import { queueCounts, type QueueOrder } from "@/lib/orderQueues";

export type { NavBadgeKey };
export type NavBadgeTone = "neutral" | "danger";
export type NavBadgeCounts = Partial<Record<NavBadgeKey, number>>;

/** `features`: the caller needs any one of them. `source`: what the count is read from. */
export type NavBadgeSource = "orders" | "reorder" | "expiry";

export const NAV_BADGES: Record<NavBadgeKey, { features: readonly FeatureKey[]; source: NavBadgeSource; tone: NavBadgeTone; describe: string }> = {
  pickList: { features: NAV_BADGE_FEATURES.pickList, source: "orders", tone: "neutral", describe: "waiting to be picked" },
  readyToShip: { features: NAV_BADGE_FEATURES.readyToShip, source: "orders", tone: "neutral", describe: "ready to ship" },
  flagged: { features: NAV_BADGE_FEATURES.flagged, source: "orders", tone: "danger", describe: "flagged" },
  // Raw materials below par that need a reorder (src/lib/poTracking.ts, the Alerts page Reorder section's rule).
  reorder: { features: NAV_BADGE_FEATURES.reorder, source: "reorder", tone: "neutral", describe: "to reorder" },
  // Ingredient lots and finished batches expired or expiring (src/lib/expiry.ts, the Alerts page Expiry section's rule).
  expiry: { features: NAV_BADGE_FEATURES.expiry, source: "expiry", tone: "neutral", describe: "expired or expiring" },
};

/** Which parts of the expiry count the caller may see (the same split as the Alerts page). */
export const expiryParts = (holds: (feature: FeatureKey) => boolean) => ({
  lots: holds("compliance.logs") || holds("inventory.raw_materials"),
  batches: holds("inventory.finished_products"),
});

export const badgeAllowed = (key: NavBadgeKey, holds: (feature: FeatureKey) => boolean) => NAV_BADGES[key].features.some(holds);

/** Whether the caller holds any badge read from this source (so the route only reads what it needs). */
export const wantsSource = (source: NavBadgeSource, holds: (feature: FeatureKey) => boolean) =>
  (Object.keys(NAV_BADGES) as NavBadgeKey[]).some((k) => NAV_BADGES[k].source === source && badgeAllowed(k, holds));

/** The order counts for the badges whose feature the caller holds (the rest are left out). */
export function badgeCountsFor(orders: QueueOrder[], holds: (feature: FeatureKey) => boolean): NavBadgeCounts {
  const all = queueCounts(orders);
  const out: NavBadgeCounts = {};
  for (const key of ["pickList", "readyToShip", "flagged"] as const) {
    if (badgeAllowed(key, holds)) out[key] = all[key];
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
