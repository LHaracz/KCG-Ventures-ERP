"use client";

/**
 * Dashboard category cards: one expandable card per sidebar group, in
 * sidebar order, built from the same sidebar (config and visibility filter)
 * as the sidebar itself. Collapsed by default; open cards are remembered in
 * this browser, separately from the sidebar's groups.
 */
import Link from "next/link";
import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { ChevronRight } from "lucide-react";
import { NavIcon } from "@/components/navIcons";
import { BadgePills, sidebarHasBadges, useNavBadgeCounts } from "@/components/navBadgesClient";
import { NAV_BADGES, badgeText, type NavBadgeCounts } from "@/lib/navBadges";
import type { NavGroup, NavLeaf } from "@/lib/access/catalog";

const CARDS_STORAGE_KEY = "kcg-erp-dashboard-cards";

function readStored(): Record<string, boolean> {
  try {
    const raw = window.localStorage.getItem(CARDS_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    if (!parsed || typeof parsed !== "object") return {};
    return Object.fromEntries(Object.entries(parsed).filter(([, v]) => typeof v === "boolean")) as Record<string, boolean>;
  } catch {
    return {};
  }
}

function writeStored(value: Record<string, boolean>) {
  try {
    window.localStorage.setItem(CARDS_STORAGE_KEY, JSON.stringify(value));
  } catch {
    // Storage can be unavailable; the choice just isn't remembered.
  }
}

/** Counts read by screen readers after the page name (the pills themselves are decorative). */
function countsText(item: NavLeaf, counts: NavBadgeCounts): string {
  const parts = (item.badges ?? [])
    .map((k) => {
      const t = badgeText(counts[k]);
      return t ? `${t} ${NAV_BADGES[k].describe}` : null;
    })
    .filter(Boolean);
  return parts.length ? `, ${parts.join(", ")}` : "";
}

function PageRow({ item, counts }: { item: NavLeaf; counts: NavBadgeCounts }) {
  return (
    <li>
      <Link
        href={item.href}
        data-card-href={item.href}
        className="flex items-center gap-3 rounded-md px-3 py-2 hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600"
      >
        <NavIcon name={item.icon} className="text-fg-muted" />
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-medium text-fg">
            {item.label}
            <span className="sr-only">{countsText(item, counts)}</span>
          </span>
          <span className="block text-xs text-fg-muted">{item.description}</span>
        </span>
        {item.badges && <BadgePills keys={item.badges} counts={counts} />}
        <ChevronRight size={16} strokeWidth={1.75} aria-hidden="true" className="shrink-0 text-fg-muted" />
      </Link>
    </li>
  );
}

export function CategoryCards({ groups }: { groups: NavGroup[] }) {
  const pathname = usePathname();
  const counts = useNavBadgeCounts(sidebarHasBadges(groups), pathname);
  const [open, setOpen] = useState<Record<string, boolean>>({});

  // One-time read of the saved open cards on mount (localStorage is only on the client).
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-time read from localStorage on mount, guarded by an empty dep array
    setOpen(readStored());
  }, []);

  const toggle = (key: string) => {
    const next = { ...open, [key]: !open[key] };
    setOpen(next);
    writeStored(next);
  };

  if (!groups.length) return null;
  return (
    <section aria-label="Pages by category" className="space-y-3" data-testid="category-cards">
      {groups.map((group) => {
        const isOpen = !!open[group.key];
        const buttonId = `dash-card-${group.key}`;
        const panelId = `dash-card-${group.key}-pages`;
        const n = group.items.length;
        return (
          <div key={group.key} className="rounded-lg border border-line bg-surface shadow-sm" data-card={group.key}>
            <button
              type="button"
              id={buttonId}
              aria-expanded={isOpen}
              aria-controls={panelId}
              onClick={() => toggle(group.key)}
              onKeyDown={(e) => {
                // Enter and Space toggle (handled here once, instead of the browser's click).
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  toggle(group.key);
                }
              }}
              className="flex w-full items-center gap-3 rounded-lg px-4 py-3 text-left hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600"
            >
              <NavIcon name={group.icon} className="text-fg-muted" />
              <span className="min-w-0 flex-1 text-sm font-semibold text-fg-1">{group.title}</span>
              <span className="text-xs text-fg-muted" data-testid="card-count">
                {n} {n === 1 ? "page" : "pages"}
              </span>
              <ChevronRight
                size={18}
                strokeWidth={1.75}
                aria-hidden="true"
                className={`shrink-0 text-fg-muted transition-transform ${isOpen ? "rotate-90" : ""}`}
              />
            </button>
            {isOpen && (
              <div id={panelId} role="region" aria-labelledby={buttonId} className="border-t border-line px-1 py-1">
                <ul className="space-y-0.5">
                  {group.items.map((item) => (
                    <PageRow key={item.href} item={item} counts={counts} />
                  ))}
                </ul>
              </div>
            )}
          </div>
        );
      })}
    </section>
  );
}
