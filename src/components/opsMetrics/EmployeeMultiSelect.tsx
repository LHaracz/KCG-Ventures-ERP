"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, X } from "lucide-react";

export type PersonOption = { accountId: string; name: string; inactive: boolean; hasActivity: boolean };

/**
 * Employees combobox with checkboxes: search, Select all, Clear and "Only
 * people with activity in this range". An empty selection means everyone.
 * Keyboard: arrows move, Space or Enter toggles, Escape closes.
 */
export function EmployeeMultiSelect({ options, selected, onChange }: { options: PersonOption[]; selected: string[]; onChange: (ids: string[]) => void }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [activeOnly, setActiveOnly] = useState(false);
  const [cursor, setCursor] = useState(0);
  const listId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const chosen = useMemo(() => new Set(selected), [selected]);
  const label = (o: PersonOption) => (o.inactive ? `${o.name} (inactive)` : o.name);
  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return options.filter((o) => (!activeOnly || o.hasActivity) && (!q || o.name.toLowerCase().includes(q)));
  }, [options, query, activeOnly]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  const toggle = (id: string) => onChange(chosen.has(id) ? selected.filter((x) => x !== id) : [...selected, id]);
  const current = visible[Math.min(cursor, visible.length - 1)];
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setOpen(true);
      setCursor((c) => Math.min(c + 1, Math.max(visible.length - 1, 0)));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setCursor((c) => Math.max(c - 1, 0));
    } else if ((e.key === "Enter" || (e.key === " " && query === "")) && open && current) {
      e.preventDefault();
      toggle(current.accountId);
    } else if (e.key === "Escape") {
      setOpen(false);
    }
  };
  const summary = selected.length === 0 ? "All employees" : `${selected.length} selected`;
  const byId = new Map(options.map((o) => [o.accountId, o]));

  return (
    <div ref={rootRef} className="relative" data-testid="employee-select">
      <label htmlFor={`${listId}-input`} className="block text-xs font-medium text-fg-muted">
        Employees
      </label>
      <div className="mt-1 flex items-center rounded-md border border-line-strong bg-surface focus-within:outline-2 focus-within:outline-focus-ring">
        <input
          id={`${listId}-input`}
          ref={inputRef}
          role="combobox"
          aria-expanded={open}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={open && current ? `${listId}-${current.accountId}` : undefined}
          placeholder={summary}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setCursor(0);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onKeyDown={onKey}
          className="w-48 bg-transparent px-2 py-1.5 text-sm text-fg outline-none placeholder:text-fg-muted"
        />
        <button type="button" aria-label={open ? "Close employee list" : "Open employee list"} onClick={() => setOpen((o) => !o)} className="px-1.5 text-fg-muted">
          <ChevronDown aria-hidden="true" className="h-4 w-4" />
        </button>
      </div>
      {open ? (
        <div className="absolute z-40 mt-1 w-72 rounded-md border border-line bg-surface p-2 shadow-lg">
          <div className="mb-2 flex flex-wrap items-center gap-2 text-xs">
            <button type="button" onClick={() => onChange(visible.map((o) => o.accountId))} className="font-medium text-success-700 underline">
              Select all
            </button>
            <button type="button" onClick={() => onChange([])} className="font-medium text-success-700 underline">
              Clear
            </button>
            <label className="ml-auto flex items-center gap-1 text-fg">
              <input type="checkbox" checked={activeOnly} onChange={(e) => setActiveOnly(e.target.checked)} />
              Only people with activity in this range
            </label>
          </div>
          <ul id={listId} role="listbox" aria-multiselectable="true" aria-label="Employees" className="max-h-64 overflow-auto">
            {visible.length === 0 ? <li className="px-2 py-1 text-xs text-fg-muted">No matching people.</li> : null}
            {visible.map((o, i) => (
              <li
                key={o.accountId}
                id={`${listId}-${o.accountId}`}
                role="option"
                aria-selected={chosen.has(o.accountId)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => toggle(o.accountId)}
                className={`flex cursor-pointer items-center gap-2 rounded px-2 py-1 text-sm text-fg ${i === cursor ? "bg-surface-muted" : ""}`}
              >
                <span aria-hidden="true" className={`flex h-4 w-4 items-center justify-center rounded border ${chosen.has(o.accountId) ? "border-emerald-700 bg-emerald-700 text-white" : "border-line-strong"}`}>
                  {chosen.has(o.accountId) ? <Check className="h-3 w-3" /> : null}
                </span>
                {label(o)}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {selected.length ? (
        <ul className="mt-2 flex flex-wrap gap-1" aria-label="Selected employees">
          {selected.map((id) => {
            const o = byId.get(id);
            const name = o ? label(o) : "Unknown person";
            return (
              <li key={id} className="inline-flex items-center gap-1 rounded-full border border-line-strong bg-surface-muted px-2 py-0.5 text-xs text-fg" data-testid="employee-chip">
                {name}
                <button type="button" aria-label={`Remove ${name}`} onClick={() => toggle(id)} className="rounded-full text-fg-muted hover:text-fg">
                  <X aria-hidden="true" className="h-3 w-3" />
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
