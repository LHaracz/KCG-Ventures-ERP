import { NextResponse } from "next/server";
import { guardApi } from "@/lib/access/api";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { retryArchives } from "@/lib/google/archive";
import { cronSecretMatches } from "@/lib/teamAlerts/server";

/**
 * Daily retry of pending and failed Drive archives (Vercel Cron). Runs only
 * with "Authorization: Bearer <CRON_SECRET>" (constant-time compare); 401
 * otherwise. Each row is tried at most 10 times.
 */
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

export async function GET(request: Request) {
  const denied = await guardApi(request);
  if (denied) return denied;
  if (!cronSecretMatches(request.headers.get("authorization"), process.env.CRON_SECRET)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!supabaseAdmin) return NextResponse.json({ error: "Server is not configured." }, { status: 500 });
  try {
    return NextResponse.json({ ok: true, ...(await retryArchives(supabaseAdmin, { limit: 25 })) });
  } catch {
    return NextResponse.json({ ok: false, error: "The retry couldn't run." }, { status: 500 });
  }
}
