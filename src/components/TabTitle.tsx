"use client";

/**
 * Keeps the browser tab title as "(n) {Page name} · KCG Ventures ERP". The
 * page name comes from the sidebar, or from usePageTitle() on detail pages;
 * n comes from the same badge store as the sidebar (no extra requests).
 */
import { useEffect, useSyncExternalStore } from "react";
import { usePathname } from "next/navigation";
import { useAccess } from "@/components/access/AccessProvider";
import { useNavBadgeSnapshot } from "@/components/navBadgesClient";
import { composeTitle, sidebarBadgeTotal, titleFromPath } from "@/lib/pageTitle";

const override = { label: null as string | null, path: null as string | null, listeners: new Set<() => void>() };
const subscribe = (l: () => void) => {
  override.listeners.add(l);
  return () => {
    override.listeners.delete(l);
  };
};
const read = () => `${override.path ?? ""}\u0000${override.label ?? ""}`;

/** A detail page's own label (e.g. orderTitle(name)); cleared when the page unmounts. */
export function usePageTitle(label: string | null | undefined) {
  useEffect(() => {
    if (!label) return;
    override.label = label;
    override.path = window.location.pathname;
    override.listeners.forEach((l) => l());
    return () => {
      if (override.label === label) {
        override.label = null;
        override.path = null;
        override.listeners.forEach((l) => l());
      }
    };
  }, [label]);
}

export function TabTitle() {
  const pathname = usePathname();
  const { me } = useAccess();
  const counts = useNavBadgeSnapshot();
  const snap = useSyncExternalStore(subscribe, read, () => "\u0000");
  const [path, label] = snap.split("\u0000");
  const sidebar = me?.active ? me.sidebar : null;
  const base = label && path === pathname ? label : titleFromPath(pathname, sidebar);
  const title = composeTitle(base, sidebarBadgeTotal(sidebar, counts));
  useEffect(() => {
    if (document.title !== title) document.title = title;
  }, [title]);
  return null;
}
