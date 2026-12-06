"use client";

import { Fragment, useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Search } from "lucide-react";
import { useSupabase } from "@/components/InstantProvider";
import { useAccess } from "@/components/access/AccessProvider";
import { NavIcon } from "@/components/navIcons";
import { GROUP_ICONS, GROUP_LABELS, SEARCH_GROUPS, SEARCH_MIN_LENGTH, highlightParts, type SearchGroup, type SearchResult } from "@/lib/globalSearch";
import type { NavIconName } from "@/lib/access/catalog";

/** Fired by the sidebar's Search button (and anything else that wants to open search). */
export const OPEN_SEARCH_EVENT = "kcg:open-search";
export const openGlobalSearch = () => {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(OPEN_SEARCH_EVENT));
};

const isMac = () => typeof navigator !== "undefined" && /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent || "");
export const shortcutLabel = () => (isMac() ? "⌘K" : "Ctrl K");

type Row = SearchResult & { id: string; icon: NavIconName; group: string };

/** "Search" with the shortcut, under the sidebar title. */
export function SearchButton({ className = "" }: { className?: string }) {
  return (
    <button
      type="button"
      onClick={openGlobalSearch}
      className={`flex w-full items-center gap-2 rounded-md border border-line-strong bg-surface px-2.5 py-1.5 text-xs text-fg-2 shadow-sm hover:bg-surface-muted ${className}`}
      aria-keyshortcuts="Control+K Meta+K"
      data-testid="search-button"
    >
      <Search aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
      <span className="flex-1 text-left">Search</span>
      <kbd className="rounded border border-line px-1 text-[10px] font-medium text-fg-muted" suppressHydrationWarning>
        {shortcutLabel()}
      </kbd>
    </button>
  );
}

function Highlighted({ text, q }: { text: string; q: string }) {
  return (
    <>
      {highlightParts(text, q).map((p, i) =>
        p.hit ? (
          <strong key={i} className="font-bold text-fg-1">
            {p.text}
          </strong>
        ) : (
          <Fragment key={i}>{p.text}</Fragment>
        ),
      )}
    </>
  );
}

/**
 * Global search dialog. Ctrl+K (Cmd+K on Mac) opens it anywhere; Escape or a
 * click outside closes it and focus returns where it was. Combobox pattern:
 * arrow keys move, Enter opens, results are real links (Ctrl+click opens a
 * new tab). Empty input lists your pages grouped as in the sidebar. Typing
 * searches /api/search (debounced; a newer query cancels the older one).
 */
export function GlobalSearch() {
  const { supabase } = useSupabase();
  const { me } = useAccess();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchResult[]>([]);
  const [status, setStatus] = useState<"idle" | "loading" | "done" | "error">("idle");
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const returnTo = useRef<HTMLElement | null>(null);
  const seq = useRef(0);
  const ids = useId();
  const listId = `${ids}-list`;
  const titleId = `${ids}-title`;

  const close = useCallback(() => {
    setOpen(false);
    seq.current += 1; // ignore any request still in flight
    const back = returnTo.current;
    returnTo.current = null;
    if (back && typeof back.focus === "function") setTimeout(() => back.focus(), 0);
  }, []);

  const show = useCallback(() => {
    if (!returnTo.current) returnTo.current = (document.activeElement as HTMLElement | null) ?? null;
    setQuery("");
    setResults([]);
    setStatus("idle");
    setActive(0);
    setOpen(true);
  }, []);

  // Ctrl+K / Cmd+K anywhere toggles; the sidebar button opens.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        if (open) close();
        else show();
      }
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener(OPEN_SEARCH_EVENT, show);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener(OPEN_SEARCH_EVENT, show);
    };
  }, [open, close, show]);

  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  // Debounced search; a newer query makes older answers stale (and aborts them).
  useEffect(() => {
    if (!open) return;
    const q = query.trim();
    const mine = ++seq.current;
    if (q.length < SEARCH_MIN_LENGTH) {
      const t = setTimeout(() => {
        if (mine !== seq.current) return;
        setResults([]);
        setStatus("idle");
        setActive(0);
      }, 0);
      return () => clearTimeout(t);
    }
    const controller = new AbortController();
    const t = setTimeout(async () => {
      if (mine !== seq.current) return;
      setStatus("loading");
      try {
        const {
          data: { session },
        } = await supabase.auth.getSession();
        const res = await fetch(`/api/search?q=${encodeURIComponent(q)}`, {
          headers: { Authorization: `Bearer ${session?.access_token ?? ""}` },
          signal: controller.signal,
          cache: "no-store",
        });
        const body = (await res.json()) as { ok?: boolean; results?: SearchResult[] };
        if (mine !== seq.current) return;
        if (!res.ok || !body.ok) throw new Error("failed");
        setResults(body.results ?? []);
        setStatus("done");
        setActive(0);
      } catch {
        if (mine !== seq.current || controller.signal.aborted) return;
        setResults([]);
        setStatus("error");
      }
    }, 200);
    return () => {
      clearTimeout(t);
      controller.abort();
    };
  }, [query, open, supabase]);

  const q = query.trim();
  const browsing = q.length < SEARCH_MIN_LENGTH;

  // Empty input: your pages, grouped as in the sidebar.
  const rows: Row[] = useMemo(() => {
    if (browsing) {
      const sb = me?.sidebar;
      if (!sb) return [];
      const out: Row[] = sb.top.map((p) => ({ type: "pages", label: p.label, secondary: "", href: p.href, icon: p.icon, group: "Pages", id: "" }));
      for (const g of sb.groups) for (const p of g.items) out.push({ type: "pages", label: p.label, secondary: g.title, href: p.href, icon: p.icon, group: g.title, id: "" });
      return out.map((r, i) => ({ ...r, id: `${ids}-opt-${i}` }));
    }
    return results.map((r, i) => ({ ...r, icon: GROUP_ICONS[r.type as SearchGroup] ?? "LayoutDashboard", group: GROUP_LABELS[r.type as SearchGroup] ?? "Results", id: `${ids}-opt-${i}` }));
  }, [browsing, me?.sidebar, results, ids]);

  const groups = useMemo(() => {
    const order = browsing ? [...new Set(rows.map((r) => r.group))] : SEARCH_GROUPS.map((g) => GROUP_LABELS[g]);
    return order.map((g) => ({ title: g, rows: rows.filter((r) => r.group === g) })).filter((g) => g.rows.length);
  }, [rows, browsing]);

  const go = (row: Row | undefined) => {
    if (!row) return;
    close();
    router.push(row.href);
  };

  const onInputKey = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((a) => (rows.length ? (a + 1) % rows.length : 0));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) => (rows.length ? (a - 1 + rows.length) % rows.length : 0));
    } else if (e.key === "Home" && rows.length) {
      setActive(0);
    } else if (e.key === "End" && rows.length) {
      setActive(rows.length - 1);
    } else if (e.key === "Enter") {
      e.preventDefault();
      go(rows[active]);
    }
  };

  // Escape closes; Tab stays inside the dialog.
  const onDialogKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      close();
      return;
    }
    if (e.key !== "Tab" || !dialogRef.current) return;
    const focusables = [...dialogRef.current.querySelectorAll<HTMLElement>('input, button, a[href]:not([tabindex="-1"])')].filter((el) => !el.hasAttribute("disabled"));
    if (!focusables.length) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };

  useEffect(() => {
    if (!open) return;
    document.getElementById(rows[active]?.id ?? "")?.scrollIntoView?.({ block: "nearest" });
  }, [active, rows, open]);

  if (!open) return null;
  const announce =
    status === "loading" ? "Searching…" : browsing ? "" : status === "error" ? "Search isn't available right now." : rows.length ? `${rows.length} results` : status === "done" ? `No results for ${q}` : "";

  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center bg-black/40 p-3 pt-[10vh] sm:p-4 sm:pt-[12vh]" onMouseDown={(e) => e.target === e.currentTarget && close()} data-testid="search-overlay">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onKeyDown={onDialogKey}
        className="flex max-h-[75vh] w-full max-w-xl flex-col overflow-hidden rounded-md border border-line bg-surface text-fg shadow-lg"
      >
        <h2 id={titleId} className="sr-only">
          Search
        </h2>
        <div className="flex items-center gap-2 border-b border-line px-3 py-2">
          <Search aria-hidden="true" className="h-4 w-4 shrink-0 text-fg-muted" />
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-expanded={rows.length > 0}
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={rows[active]?.id}
            aria-label="Search pages and records"
            placeholder="Search pages, orders, products, ingredients…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onInputKey}
            autoComplete="off"
            spellCheck={false}
            className="min-w-0 flex-1 bg-transparent py-1 text-sm text-fg placeholder:text-placeholder focus:outline-none"
          />
          <button type="button" onClick={close} className="rounded border border-line px-1.5 text-[11px] text-fg-muted hover:bg-surface-muted" aria-label="Close search">
            Esc
          </button>
        </div>
        <div role="status" aria-live="polite" className="sr-only" data-testid="search-live">
          {announce}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto py-1">
          {status === "loading" && !rows.length ? (
            <p className="px-4 py-3 text-xs text-fg-muted" data-testid="search-loading">
              Searching…
            </p>
          ) : null}
          {!browsing && status === "done" && rows.length === 0 ? (
            <p className="px-4 py-3 text-xs text-fg" data-testid="search-empty">
              No results for &ldquo;{q}&rdquo;
            </p>
          ) : null}
          {status === "error" && !browsing ? (
            <p className="px-4 py-3 text-xs text-danger-700" data-testid="search-error">
              Search isn&apos;t available right now. Try again.
            </p>
          ) : null}
          <div id={listId} role="listbox" aria-label={browsing ? "Pages" : "Results"}>
            {groups.map((g) => (
              <div key={g.title} role="group" aria-labelledby={`${ids}-${g.title}`}>
                <div id={`${ids}-${g.title}`} className="px-4 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wide text-fg-subtle">
                  {g.title}
                </div>
                {g.rows.map((r) => {
                  const index = rows.indexOf(r);
                  const isActive = index === active;
                  return (
                    <Link
                      key={r.id}
                      id={r.id}
                      href={r.href}
                      role="option"
                      aria-selected={isActive}
                      tabIndex={-1}
                      onMouseMove={() => setActive(index)}
                      onClick={(e) => {
                        // Ctrl/Cmd/Shift-click: let the browser open a new tab or window.
                        if (e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return;
                        close();
                      }}
                      className={`mx-1 flex items-center gap-3 rounded px-3 py-2 text-sm ${isActive ? "bg-surface-strong text-fg-1" : "text-fg hover:bg-surface-muted"}`}
                      data-testid="search-option"
                    >
                      <NavIcon name={r.icon} size={16} className="shrink-0 text-fg-muted" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate">{browsing ? r.label : <Highlighted text={r.label} q={q} />}</span>
                        {r.secondary ? <span className="block truncate text-xs text-fg-muted">{browsing ? r.secondary : <Highlighted text={r.secondary} q={q} />}</span> : null}
                      </span>
                    </Link>
                  );
                })}
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
