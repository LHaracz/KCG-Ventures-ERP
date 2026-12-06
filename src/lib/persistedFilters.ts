/**
 * Remembered filters, switches, sort and page size (pure part). Stored per
 * user and per browser in localStorage under kcg.filters.{userId}.{pageKey}.
 * Never search text and never the page number: those keys are refused.
 * Invalid stored values are ignored. Explicit address parameters win.
 */
export const PAGE_SIZE_OPTIONS = [25, 50, 100] as const;

/** 25 / 50 / 100, plus the table's own default if it's something else. */
export function pageSizeOptions(defaultSize: number): number[] {
  return [...new Set([...PAGE_SIZE_OPTIONS, defaultSize])].sort((a, b) => a - b);
}

export const NEVER_STORED = new Set(["q", "search", "query", "page", "p"]);

export type FilterSpec = Record<string, { default: string; allowed?: readonly string[]; label?: (value: string) => string | null }>;
export type FilterValues<S extends FilterSpec> = { [K in keyof S]: string };

export const storageKey = (userId: string, pageKey: string) => `kcg.filters.${userId}.${pageKey}`;

const valid = (spec: FilterSpec[string], v: unknown): v is string => typeof v === "string" && (!spec.allowed || spec.allowed.includes(v));

/** Stored values that are still valid and not the default (or null). */
export function parseStored<S extends FilterSpec>(raw: string | null, spec: S): Partial<FilterValues<S>> | null {
  if (!raw) return null;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const out: Partial<FilterValues<S>> = {};
  for (const [k, s] of Object.entries(spec)) {
    if (NEVER_STORED.has(k)) continue;
    const v = (data as Record<string, unknown>)[k];
    if (valid(s, v) && v !== s.default) (out as Record<string, string>)[k] = v;
  }
  return Object.keys(out).length ? out : null;
}

/** Only the non-default, storable values. */
export function toStored<S extends FilterSpec>(values: Partial<FilterValues<S>>, spec: S): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, s] of Object.entries(spec)) {
    if (NEVER_STORED.has(k)) continue;
    const v = (values as Record<string, string | undefined>)[k];
    if (v !== undefined && valid(s, v) && v !== s.default) out[k] = v;
  }
  return out;
}

/** Restore only when the address names none of these filters (explicit parameters always win). */
export function shouldRestore(params: { has: (k: string) => boolean }, spec: FilterSpec): boolean {
  return !Object.keys(spec).some((k) => params.has(k));
}

/** "Business MiniLeaf, Page size 50" for the restored line. */
export function restoredSummary<S extends FilterSpec>(values: Partial<FilterValues<S>>, spec: S): string {
  return Object.entries(values)
    .map(([k, v]) => spec[k]?.label?.(v as string) ?? null)
    .filter(Boolean)
    .join(", ");
}

export function readStorage(storage: Pick<Storage, "getItem"> | null, key: string): string | null {
  try {
    return storage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}
export function writeStorage(storage: Pick<Storage, "setItem" | "removeItem"> | null, key: string, data: Record<string, string>) {
  try {
    if (!storage) return;
    if (Object.keys(data).length) storage.setItem(key, JSON.stringify(data));
    else storage.removeItem(key);
  } catch {
    // Private mode or storage full: filters just aren't remembered.
  }
}
