"use client";

/**
 * Sidebar and Dashboard count badges, from one shared store so both show the
 * same numbers from the same request. Counts load with the page, on
 * navigation, when the tab regains focus, every 60 seconds while the tab is
 * visible (never while hidden), and whenever a page fires the refresh event
 * (Pick List and Shipping Assignments after each load). A failed request
 * keeps the previous numbers.
 */
import { useCallback, useEffect, useSyncExternalStore } from "react";
import { useSupabase } from "@/components/InstantProvider";
import type { NavBadgeKey } from "@/lib/access/catalog";
import {
  NAV_BADGES,
  NAV_BADGES_REFRESH_EVENT,
  badgeText,
  type NavBadgeCounts,
  type NavBadgeTone,
} from "@/lib/navBadges";

const BADGE_POLL_MS = 60_000;
const EMPTY: NavBadgeCounts = {};

type TokenSource = { auth: { getSession: () => Promise<{ data: { session: { access_token?: string } | null } }> } };

const store = {
  counts: EMPTY,
  listeners: new Set<() => void>(),
  inFlight: null as Promise<void> | null,
  lastAt: 0,
};

const subscribe = (listener: () => void) => {
  store.listeners.add(listener);
  return () => {
    store.listeners.delete(listener);
  };
};
const snapshot = () => store.counts;
const serverSnapshot = () => EMPTY;

/** One request at a time; skipped while the tab is hidden or when the last one is newer than minAgeMs. */
function fetchCounts(supabase: TokenSource, minAgeMs: number): Promise<void> {
  if (store.inFlight) return store.inFlight;
  if (typeof document !== "undefined" && document.visibilityState === "hidden") return Promise.resolve();
  if (minAgeMs > 0 && Date.now() - store.lastAt < minAgeMs) return Promise.resolve();
  store.inFlight = (async () => {
    try {
      const { data } = await supabase.auth.getSession();
      const token = data.session?.access_token;
      const res = await fetch("/api/nav/badges", {
        cache: "no-store",
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) return; // keep the previous numbers
      const body = (await res.json()) as { ok?: boolean; counts?: NavBadgeCounts };
      if (body.ok && body.counts) {
        store.counts = body.counts;
        store.listeners.forEach((l) => l());
      }
    } catch {
      // Network or parse failure: keep the previous numbers.
    } finally {
      store.lastAt = Date.now();
      store.inFlight = null;
    }
  })();
  return store.inFlight;
}

/** The latest counts from the shared store, without starting any request (the sidebar loads them). */
export function useNavBadgeSnapshot(): NavBadgeCounts {
  return useSyncExternalStore(subscribe, snapshot, serverSnapshot);
}

export function useNavBadgeCounts(enabled: boolean, pathname: string | null): NavBadgeCounts {
  const { supabase } = useSupabase();
  const counts = useSyncExternalStore(subscribe, snapshot, serverSnapshot);
  const load = useCallback(
    (minAgeMs: number) => {
      if (enabled) void fetchCounts(supabase as unknown as TokenSource, minAgeMs);
    },
    [enabled, supabase],
  );

  useEffect(() => {
    load(0);
  }, [load, pathname]);

  useEffect(() => {
    if (!enabled) return;
    const onVisible = () => {
      if (document.visibilityState === "visible") load(2_000);
    };
    const onFocus = () => load(2_000);
    const onRefresh = () => load(0);
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener(NAV_BADGES_REFRESH_EVENT, onRefresh);
    const timer = window.setInterval(() => load(BADGE_POLL_MS - 10_000), BADGE_POLL_MS);
    return () => {
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener(NAV_BADGES_REFRESH_EVENT, onRefresh);
      window.clearInterval(timer);
    };
  }, [enabled, load]);

  return enabled ? counts : EMPTY;
}

/** The count pills for an item (hidden at 0, "99+" above 99). Decorative: the link's name carries the counts. */
export function BadgePills({ keys, counts, narrow = false }: { keys: NavBadgeKey[]; counts: NavBadgeCounts; narrow?: boolean }) {
  const shown = keys
    .map((k) => ({ key: k, text: badgeText(counts[k]), tone: NAV_BADGES[k].tone }))
    .filter((b): b is { key: NavBadgeKey; text: string; tone: NavBadgeTone } => !!b.text);
  // At narrow widths, a row with a red pill keeps only the red one.
  const visible = narrow && shown.some((b) => b.tone === "danger") ? shown.filter((b) => b.tone === "danger") : shown;
  if (!visible.length) return null;
  return (
    <span className="ml-auto flex shrink-0 items-center gap-1" aria-hidden="true">
      {visible.map((b) => (
        <span
          key={b.key}
          data-badge={b.key}
          className={`inline-flex min-w-[1.25rem] items-center justify-center rounded-full px-1.5 py-0.5 text-[11px] font-bold leading-none tabular-nums ${
            b.tone === "danger" ? "bg-red-600 text-white" : "bg-pill-neutral text-pill-neutral-fg"
          }`}
        >
          {b.text}
        </span>
      ))}
    </span>
  );
}

/** Whether a sidebar has any item with a badge (no requests otherwise). */
export function sidebarHasBadges(groups: { items: { badges?: NavBadgeKey[] }[] }[], top: { badges?: NavBadgeKey[] }[] = []): boolean {
  return [...top, ...groups.flatMap((g) => g.items)].some((it) => !!it.badges?.length);
}
