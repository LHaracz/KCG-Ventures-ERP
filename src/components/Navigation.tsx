"use client";

import { TabTitle } from "@/components/TabTitle";
import { Toaster } from "@/components/ui/Toast";
import { GlobalSearch, SearchButton, openGlobalSearch } from "@/components/GlobalSearch";
import { Search } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { ChevronRight, Settings } from "lucide-react";
import { useSupabase } from "@/components/InstantProvider";
import { useAccess } from "@/components/access/AccessProvider";
import { NavIcon } from "@/components/navIcons";
import {
  activeGroupKey,
  navItemActive,
  type NavCategory,
  type NavGroup,
  type NavLeaf,
  type Sidebar,
} from "@/lib/access/catalog";
import { badgeAccessibleName, type NavBadgeCounts } from "@/lib/navBadges";
import { BadgePills, sidebarHasBadges, useNavBadgeCounts } from "@/components/navBadgesClient";

export type { NavCategory, NavGroup, NavLeaf };

const SIDEBAR_WIDTH_STORAGE_KEY = "kcg-erp-sidebar-width";
const SIDEBAR_MIN_WIDTH = 190;
const SIDEBAR_MAX_WIDTH = 420;
const SIDEBAR_DEFAULT_WIDTH = 256; // matches the previous fixed w-64

function clampSidebarWidth(width: number): number {
  return Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, width));
}

// The sidebar is built from the feature catalog (src/lib/access/catalog.ts)
// for the signed-in employee: top items, then collapsible groups (the
// former BotanIQals groups, then Microgreens). Each item names its icon and
// any count badges in that config.

const GROUPS_STORAGE_KEY = "kcg-erp-sidebar-groups";
/** Below this sidebar width, a row with a red (flagged) pill drops its neutral pill. */
const NARROW_SIDEBAR_WIDTH = 230;

function readStoredGroups(): Record<string, boolean> {
  try {
    const raw = window.localStorage.getItem(GROUPS_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    if (!parsed || typeof parsed !== "object") return {};
    return Object.fromEntries(Object.entries(parsed).filter(([, v]) => typeof v === "boolean")) as Record<string, boolean>;
  } catch {
    return {};
  }
}

function writeStoredGroups(value: Record<string, boolean>) {
  try {
    window.localStorage.setItem(GROUPS_STORAGE_KEY, JSON.stringify(value));
  } catch {
    // Storage can be unavailable; the choice just isn't remembered.
  }
}

/**
 * Open/closed groups. The group holding the current page opens (on load and
 * whenever you navigate into it); other groups follow your last choice in
 * this browser, closed by default.
 */
function useGroupState(groups: NavGroup[], pathname: string | null) {
  const activeKey = activeGroupKey(groups, pathname);
  const [choices, setChoices] = useState<Record<string, boolean>>({});
  // The group opened by navigating to one of its pages (until you close it).
  const [nav, setNav] = useState<{ path: string | null; opened: string | null }>({ path: null, opened: null });

  // One-time read of the saved choices on mount (localStorage is only on the client).
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-time read from localStorage on mount, guarded by an empty dep array
    setChoices(readStoredGroups());
  }, []);

  // Navigating opens the group holding the new page (state adjusted during render, not in an effect).
  if (nav.path !== pathname) setNav({ path: pathname, opened: activeKey });

  const isOpen = (key: string) => (key === nav.opened ? true : choices[key] ?? false);
  const toggle = (key: string) => {
    const next = { ...choices, [key]: !isOpen(key) };
    setChoices(next);
    writeStoredGroups(next);
    if (key === nav.opened) setNav({ ...nav, opened: null });
  };
  return { isOpen, toggle };
}

function NavLink({
  item,
  active,
  onClick,
  counts,
  narrow,
}: {
  item: NavLeaf;
  active: boolean;
  onClick?: () => void;
  counts: NavBadgeCounts;
  narrow: boolean;
}) {
  const name = badgeAccessibleName(item.label, item.badges, counts);
  return (
    <Link
      href={item.href}
      onClick={onClick}
      aria-label={name !== item.label ? name : undefined}
      aria-current={active ? "page" : undefined}
      data-nav-href={item.href}
      className={`flex min-h-[34px] items-center gap-2 rounded-md px-2 py-1 text-sm font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 ${
        active ? "bg-emerald-700 text-white" : "text-fg hover:bg-surface-strong"
      }`}
    >
      <NavIcon name={item.icon} className={active ? "text-white" : "text-fg-muted"} />
      <span className="min-w-0 flex-1 break-words leading-tight">{item.label}</span>
      {item.badges && <BadgePills keys={item.badges} counts={counts} narrow={narrow} />}
    </Link>
  );
}

function GroupSection({
  group,
  pathname,
  open,
  onToggle,
  onNavigate,
  counts,
  narrow,
}: {
  group: NavGroup;
  pathname: string | null;
  open: boolean;
  onToggle: () => void;
  onNavigate?: () => void;
  counts: NavBadgeCounts;
  narrow: boolean;
}) {
  const listId = `nav-group-${group.key}`;
  return (
    <div data-nav-group={group.key}>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        aria-controls={listId}
        className="flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-left text-[11px] font-semibold uppercase tracking-wide text-fg hover:bg-surface-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600"
      >
        <NavIcon name={group.icon} size={14} className="text-fg-muted" />
        <span className="min-w-0 flex-1 break-words">{group.title}</span>
        <ChevronRight
          size={14}
          strokeWidth={1.75}
          aria-hidden="true"
          className={`shrink-0 text-fg-muted transition-transform ${open ? "rotate-90" : ""}`}
        />
      </button>
      {open && (
        // Pages sit indented under their group (about 20 px from the header's left edge) along a thin guide line.
        <ul id={listId} className="ml-[15px] mt-0.5 space-y-0.5 border-l border-input-border pl-1" data-nav-indent="true">
          {group.items.map((item) => (
            <li key={item.href}>
              <NavLink item={item} active={navItemActive(item.href, pathname)} onClick={onNavigate} counts={counts} narrow={narrow} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function AccountControls({
  isLoading,
  user,
  fullName,
  onLogout,
}: {
  isLoading: boolean;
  user: { email?: string | null } | null;
  fullName: string | null;
  onLogout: () => void;
}) {
  if (isLoading) {
    return <span className="text-xs text-fg">Checking session…</span>;
  }
  if (user) {
    const name = fullName ?? user.email ?? "your account";
    return (
      <div className="flex flex-col gap-2">
        <Link
          href="/account"
          title="Account settings"
          aria-label={`Account settings (${name})`}
          className="-mx-1 flex min-h-[28px] items-center gap-2 rounded-md px-1 py-0.5 text-xs text-fg hover:bg-surface-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600"
          data-testid="account-link"
        >
          <span className="min-w-0 flex-1 truncate">{fullName ?? user.email}</span>
          <Settings size={16} strokeWidth={1.75} aria-hidden="true" className="shrink-0 text-fg-muted" data-testid="account-gear" />
        </Link>
        <button
          type="button"
          onClick={onLogout}
          className="w-full rounded-md bg-inverse px-3 py-1.5 text-xs font-medium text-white hover:bg-inverse-hover"
        >
          Log out
        </button>
      </div>
    );
  }
  return (
    <Link
      href="/login"
      className="inline-flex w-full items-center justify-center rounded-md bg-inverse px-3 py-1.5 text-xs font-medium text-white hover:bg-inverse-hover"
    >
      Log in
    </Link>
  );
}

function NavMenu({
  pathname,
  sidebar,
  onNavigate,
  counts,
  narrow,
}: {
  pathname: string | null;
  sidebar: Sidebar | null;
  onNavigate?: () => void;
  counts: NavBadgeCounts;
  narrow: boolean;
}) {
  const groups = sidebar?.groups ?? [];
  const { isOpen, toggle } = useGroupState(groups, pathname);
  if (!sidebar) return <nav className="flex-1 overflow-y-auto px-2 py-2" aria-label="Main" />;
  return (
    <nav className="flex-1 space-y-0.5 overflow-y-auto px-2 py-2" aria-label="Main">
      {sidebar.top.map((item) => (
        <NavLink
          key={item.href}
          item={item}
          active={navItemActive(item.href, pathname)}
          onClick={onNavigate}
          counts={counts}
          narrow={narrow}
        />
      ))}
      {groups.length > 0 && (
        <div className="space-y-1 pt-2">
          {groups.map((group) => (
            <GroupSection
              key={group.key}
              group={group}
              pathname={pathname}
              open={isOpen(group.key)}
              onToggle={() => toggle(group.key)}
              onNavigate={onNavigate}
              counts={counts}
              narrow={narrow}
            />
          ))}
        </div>
      )}
    </nav>
  );
}

// Draggable handle on the sidebar's right edge. Tracks drag state via React
// state (not just CSS :hover) so the highlight persists even if the pointer
// drifts off the thin handle mid-drag; width updates live via onResize, and
// the final width is committed (and persisted) via onResizeEnd on release.
function SidebarResizeHandle({
  width,
  onResize,
  onResizeEnd,
}: {
  width: number;
  onResize: (width: number) => void;
  onResizeEnd: (width: number) => void;
}) {
  const [isDragging, setIsDragging] = useState(false);
  const dragState = useRef<{ startX: number; startWidth: number } | null>(null);

  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    dragState.current = { startX: e.clientX, startWidth: width };
    setIsDragging(true);
    document.body.style.userSelect = "none";
    document.body.style.cursor = "col-resize";

    const handlePointerMove = (moveEvent: PointerEvent) => {
      if (!dragState.current) return;
      const delta = moveEvent.clientX - dragState.current.startX;
      onResize(clampSidebarWidth(dragState.current.startWidth + delta));
    };

    const handlePointerUp = (upEvent: PointerEvent) => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
      document.body.style.userSelect = "";
      document.body.style.cursor = "";
      setIsDragging(false);
      if (dragState.current) {
        const delta = upEvent.clientX - dragState.current.startX;
        onResizeEnd(clampSidebarWidth(dragState.current.startWidth + delta));
      }
      dragState.current = null;
    };

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerUp);
  };

  return (
    <div
      onPointerDown={handlePointerDown}
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize sidebar"
      className="group absolute -right-1 top-0 hidden h-full w-2 cursor-col-resize touch-none select-none md:block"
    >
      <div
        className={`mx-auto h-full transition-all ${
          isDragging ? "w-1 bg-emerald-500" : "w-px bg-surface-stronger group-hover:w-1 group-hover:bg-emerald-400"
        }`}
      />
    </div>
  );
}

export function Navigation() {
  const pathname = usePathname();
  const { user, isLoading, supabase } = useSupabase();
  const { me } = useAccess();
  const sidebar = user && me?.active ? me.sidebar : null;
  const [mobileOpen, setMobileOpen] = useState(false);
  const [sidebarWidth, setSidebarWidth] = useState(SIDEBAR_DEFAULT_WIDTH);
  const hasBadges = !!sidebar && sidebarHasBadges(sidebar.groups, sidebar.top);
  const counts = useNavBadgeCounts(hasBadges, pathname);

  // Read the persisted width only on the client after mount, so the initial
  // render always matches the SSR default (avoids a hydration mismatch). This
  // is an intentional one-time sync from an external store (localStorage) on
  // mount, not a derived-state loop — the empty dep array means it can only
  // ever run once per mount.
  useEffect(() => {
    try {
      const stored = window.localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY);
      if (stored) {
        const parsed = Number(stored);
        if (Number.isFinite(parsed)) {
          // eslint-disable-next-line react-hooks/set-state-in-effect -- one-time read from localStorage on mount, guarded by an empty dep array
          setSidebarWidth(clampSidebarWidth(parsed));
        }
      }
    } catch {
      // localStorage can throw in private browsing / disabled storage —
      // just keep the default width in that case.
    }
  }, []);

  const handleSidebarResizeEnd = (width: number) => {
    setSidebarWidth(width);
    try {
      window.localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, String(width));
    } catch {
      // localStorage can throw in private browsing / disabled storage — the
      // resize itself still works, it just won't persist this session.
    }
  };

  const handleLogout = async () => {
    await supabase.auth.signOut();
    setMobileOpen(false);
    window.location.assign("/login");
  };

  return (
    <>
      <TabTitle />
      <Toaster />
      {sidebar ? <GlobalSearch /> : null}
      {/* Desktop sidebar */}
      <aside
        className="relative hidden md:sticky md:top-0 md:flex md:h-screen md:shrink-0 md:flex-col md:border-r md:border-line md:bg-surface"
        style={{ width: sidebarWidth }}
      >
        <div className="border-b border-line px-4 py-4">
          <span className="text-sm font-semibold text-success-700">
            KCG Ventures ERP
          </span>
          {sidebar ? <SearchButton className="mt-3" /> : null}
        </div>
        <NavMenu pathname={pathname} sidebar={sidebar} counts={counts} narrow={sidebarWidth < NARROW_SIDEBAR_WIDTH} />
        <div className="border-t border-line px-3 py-3">
          <AccountControls isLoading={isLoading} user={user} fullName={me?.fullName ?? null} onLogout={handleLogout} />
        </div>
        <SidebarResizeHandle
          width={sidebarWidth}
          onResize={setSidebarWidth}
          onResizeEnd={handleSidebarResizeEnd}
        />
      </aside>

      {/* Mobile top bar */}
      <div className="border-b bg-surface md:hidden">
        <div className="flex items-center justify-between gap-3 px-4 py-3">
          <span className="text-sm font-semibold text-success-700">
            KCG Ventures ERP
          </span>
          {sidebar ? (
            <button
              type="button"
              onClick={openGlobalSearch}
              aria-label="Search"
              className="ml-auto rounded-md border border-line bg-surface p-1.5 text-fg-2 shadow-sm hover:bg-surface-muted"
            >
              <Search aria-hidden="true" className="h-4 w-4" />
            </button>
          ) : null}
          <button
            type="button"
            className="rounded-md border border-line bg-surface px-3 py-1.5 text-xs font-medium text-fg-2 shadow-sm hover:bg-surface-muted"
            onClick={() => setMobileOpen((v) => !v)}
            aria-expanded={mobileOpen}
            aria-controls="mobile-nav"
          >
            Menu
          </button>
        </div>

        {mobileOpen && (
          <div
            id="mobile-nav"
            className="flex max-h-[calc(100vh-56px)] flex-col border-t border-line"
          >
            <NavMenu pathname={pathname} sidebar={sidebar} onNavigate={() => setMobileOpen(false)} counts={counts} narrow={false} />
            <div className="border-t border-line px-3 py-3">
              <AccountControls
                isLoading={isLoading}
                user={user}
                fullName={me?.fullName ?? null}
                onLogout={handleLogout}
              />
            </div>
          </div>
        )}
      </div>
    </>
  );
}
