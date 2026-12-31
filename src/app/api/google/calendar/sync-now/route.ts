import { NextResponse } from "next/server";
import { guardApi } from "@/lib/access/api";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { runCalendarSync } from "@/lib/google/calendarSync";
import { baseUrlFrom } from "@/lib/teamAlerts/teamAlerts";

/** Sync now (admin only): runs the calendar sync and returns what it did. */
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 180;

export async function POST(request: Request) {
  const denied = await guardApi(request);
  if (denied) return denied;
  if (!supabaseAdmin) return NextResponse.json({ error: "Server is not configured." }, { status: 500 });
  const outcome = await runCalendarSync(supabaseAdmin, { baseUrl: baseUrlFrom(process.env, new URL(request.url).origin) });
  return NextResponse.json(outcome);
}
