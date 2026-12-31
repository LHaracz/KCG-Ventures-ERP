/**
 * After a save that can change a calendar date: ask the server to sync the
 * Google Calendar. Fire-and-forget (keepalive, so it survives navigation);
 * it never waits, never throws and never changes the save. The server does
 * nothing while the sync is off and runs at most one sync per minute.
 */
import { supabase } from "@/lib/supabaseClient";

export const CALENDAR_SYNC_PATH = "/api/google/calendar/sync";

export function requestCalendarSync(): void {
  try {
    void supabase.auth
      .getSession()
      .then(({ data }) => {
        const token = data.session?.access_token;
        if (!token) return;
        return fetch(CALENDAR_SYNC_PATH, { method: "POST", keepalive: true, headers: { Authorization: `Bearer ${token}` } });
      })
      .catch(() => undefined);
  } catch {
    // Never reaches the save.
  }
}

/** Growth API paths whose saves can change a launch task, a lead follow-up or a scheduled post. */
export const growthPathSyncs = (path: string) => /^\/api\/growth\/(launches|prospecting\/leads|prospecting\/follow-ups|marketing\/posts)/.test(path);
/** Retail API paths whose saves can change an invoice due date. */
export const retailPathSyncs = (path: string) => /^\/api\/retail\/invoices(\/|$)/.test(path) && !/\/(pdf|preview|check-order)/.test(path);
