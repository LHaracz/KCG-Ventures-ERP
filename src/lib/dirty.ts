/**
 * Dirty detection for the unsaved-changes guard (pure): values differ from
 * the saved or initial values, comparing plain data with object keys in any
 * order. Empty strings, null and undefined count as the same ("blank").
 */
const normalize = (v: unknown): unknown => {
  if (v === undefined || v === null || v === "") return null;
  if (Array.isArray(v)) return v.map(normalize);
  if (v instanceof Date) return v.toISOString();
  if (typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v as Record<string, unknown>).sort()) {
      const n = normalize((v as Record<string, unknown>)[k]);
      if (n !== null) out[k] = n; // a blank field is the same as a missing one
    }
    return out;
  }
  if (typeof v === "number" && Number.isNaN(v)) return null;
  return v;
};

export const stableJson = (v: unknown) => JSON.stringify(normalize(v));

export function isDirty(current: unknown, initial: unknown): boolean {
  return stableJson(current) !== stableJson(initial);
}

/** Whether a click on this link should be checked (same origin, same tab, a different page). */
export function isGuardedLinkClick(
  e: { button: number; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean; defaultPrevented: boolean },
  a: { href: string; target: string; hasDownload: boolean },
  here: { origin: string; pathname: string; search: string },
): boolean {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return false;
  if (a.hasDownload || (a.target && a.target !== "_self")) return false;
  let url: URL;
  try {
    url = new URL(a.href, here.origin);
  } catch {
    return false;
  }
  if (url.origin !== here.origin) return false;
  if (url.pathname === here.pathname && url.search === here.search) return false; // same page (or an anchor on it)
  return true;
}
