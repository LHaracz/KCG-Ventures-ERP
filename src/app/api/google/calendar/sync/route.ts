import { NextResponse } from "next/server";
import { guardApi } from "@/lib/access/api";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { scheduleArchive } from "@/lib/google/archive";
import { loadCalendarSettings, runCalendarSync } from "@/lib/google/calendarSync";
import { baseUrlFrom } from "@/lib/teamAlerts/teamAlerts";

/**
 * "Something was saved": signed-in people who can edit one of the synced
 * records ask for a calendar sync. No body; always 204. When the sync is on,
 * it runs after the response (the whole desired state, so it's idempotent),
 * guarded in the database: one at a time and at most one start per minute.
 */
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 180;

export async function POST(request: Request) {
  const denied = await guardApi(request);
  if (denied) return denied;
  const db = supabaseAdmin;
  if (db) {
    try {
      const s = await loadCalendarSettings(db);
      if (s?.enabled) {
        const baseUrl = baseUrlFrom(process.env, new URL(request.url).origin);
        scheduleArchive(() => runCalendarSync(db, { baseUrl }));
      }
    } catch {
      // Never an error for the caller: the daily sync catches up.
    }
  }
  return new NextResponse(null, { status: 204 });
}
