"use client";

/**
 * Remembered filters for one page. Values live in the page address (so links
 * and Back keep working); on opening a page whose address names none of them,
 * the values remembered for this user in this browser are put back and a
 * small "Filters applied: … Reset" line is shown. Reset clears both.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSupabase } from "@/components/InstantProvider";
import { useUrlParams } from "@/components/growth/useUrlParams";
import {
  parseStored,
  readStorage,
  restoredSummary,
  shouldRestore,
  storageKey,
  toStored,
  writeStorage,
  type FilterSpec,
  type FilterValues,
} from "@/lib/persistedFilters";

const storage = () => (typeof window === "undefined" ? null : window.localStorage);
const MISSING = "\u0000missing";

export function usePersistedFilters<S extends FilterSpec>(pageKey: string, spec: S) {
  const { user } = useSupabase();
  const url = useUrlParams();
  const key = user?.id ? storageKey(user.id, pageKey) : null;
  const [restored, setRestored] = useState<string | null>(null);
  const tried = useRef<string | null>(null);

  const values = useMemo(() => {
    const out = {} as FilterValues<S>;
    for (const [k, s] of Object.entries(spec)) {
      const v = url.get(k, MISSING);
      (out as Record<string, string>)[k] = v !== MISSING && (!s.allowed || s.allowed.includes(v)) ? v : s.default;
    }
    return out;
  }, [url, spec]);

  const urlSet = url.set;
  const replace = useCallback(
    (patch: Record<string, string | null>) => {
      const out: Record<string, string | null> = {};
      for (const [k, v] of Object.entries(patch)) out[k] = v === null || v === "" || v === spec[k]?.default ? null : v;
      urlSet(out);
    },
    [urlSet, spec],
  );

  // Restore once per page visit, only when the address doesn't name any of these filters.
  useEffect(() => {
    if (!key || tried.current === key) return;
    tried.current = key;
    if (!shouldRestore({ has: (k) => url.get(k, MISSING) !== MISSING }, spec)) return;
    const stored = parseStored(readStorage(storage(), key), spec);
    if (!stored) return;
    replace(stored as Record<string, string>);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- shows the one-time "Filters applied" line
    setRestored(restoredSummary(stored, spec) || "saved filters");
  }, [key, url, spec, replace]);

  /** Change filters (also remembered). Pass page: null etc. for other params to clear. */
  const set = useCallback(
    (patch: Partial<Record<keyof S | string, string | null>>) => {
      replace(patch as Record<string, string | null>);
      if (!key) return;
      const merged = { ...values } as Record<string, string>;
      for (const [k, v] of Object.entries(patch)) if (k in spec) merged[k] = v ?? spec[k].default;
      writeStorage(storage(), key, toStored(merged as Partial<FilterValues<S>>, spec));
    },
    [replace, key, values, spec],
  );

  const reset = useCallback(() => {
    if (key) writeStorage(storage(), key, {});
    const patch: Record<string, null> = {};
    for (const k of Object.keys(spec)) patch[k] = null;
    replace(patch);
    setRestored(null);
  }, [key, spec, replace]);

  return { values, set, reset, restored };
}

/** "Filters applied: Business MiniLeaf. Reset" */
export function RestoredFiltersLine({ summary, onReset }: { summary: string | null; onReset: () => void }) {
  if (!summary) return null;
  return (
    <p className="text-xs text-fg-muted" role="status" data-testid="filters-restored">
      Filters applied: {summary}.{" "}
      <button type="button" onClick={onReset} className="font-medium text-success-700 underline">
        Reset
      </button>
    </p>
  );
}

export function PageSizeSelect({ value, options, onChange, id = "page-size" }: { value: number; options: number[]; onChange: (n: number) => void; id?: string }) {
  return (
    <label htmlFor={id} className="flex items-center gap-1.5 text-xs text-fg">
      Rows per page
      <select id={id} value={value} onChange={(e) => onChange(Number(e.target.value))} className="rounded-md border border-line-strong bg-surface px-1.5 py-1 text-xs text-fg">
        {options.map((n) => (
          <option key={n} value={n}>
            {n}
          </option>
        ))}
      </select>
    </label>
  );
}
