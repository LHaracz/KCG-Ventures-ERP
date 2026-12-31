import { NextResponse } from "next/server";
import { guardApi } from "@/lib/access/api";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { runCalendarSync } from "@/lib/google/calendarSync";
import { cronSecretMatches } from "@/lib/teamAlerts/server";

/**
 * Daily Google Calendar sync (Vercel Cron). Runs only with
 * "Authorization: Bearer <CRON_SECRET>" (constant-time compare); 401
 * otherwise. Does nothing while the sync is off.
 */
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 180;

export async function GET(request: Request) {
  const denied = await guardApi(request);
  if (denied) return denied;
  if (!cronSecretMatches(request.headers.get("authorization"), process.env.CRON_SECRET)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!supabaseAdmin) return NextResponse.json({ error: "Server is not configured." }, { status: 500 });
  const outcome = await runCalendarSync(supabaseAdmin);
  return NextResponse.json({ ok: outcome.status !== "error", ...outcome });
}
