/** The stale rule for the browser (no Node imports): on, and no success (or since turned on) for more than 36 hours. */
export const STALE_HOURS = 36;
export function isStaleBrowser(s: { enabled: boolean; last_success_at: string | null; enabled_at: string | null }, now: number): boolean {
  if (!s.enabled) return false;
  const since = s.last_success_at ?? s.enabled_at;
  if (!since) return false;
  return now - new Date(since).getTime() > STALE_HOURS * 3_600_000;
}
