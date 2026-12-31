import { NextResponse } from "next/server";
import { guardApi } from "@/lib/access/api";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { scheduleArchive } from "@/lib/google/archive";
import { continueMirror, runMirror } from "@/lib/growth/assetMirrorServer";
import { cronSecretMatches } from "@/lib/teamAlerts/server";
import { baseUrlFrom } from "@/lib/teamAlerts/teamAlerts";

/**
 * Nightly asset mirror catch-up (Vercel Cron) and its own continuations.
 * "Authorization: Bearer <CRON_SECRET>" only (constant-time compare); 401
 * otherwise. Answers 202 and works after the response; while files remain
 * it calls itself again. Does nothing while the mirror is off or Google
 * isn't connected.
 */
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 300;

export async function GET(request: Request) {
  const denied = await guardApi(request);
  if (denied) return denied;
  if (!cronSecretMatches(request.headers.get("authorization"), process.env.CRON_SECRET)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const db = supabaseAdmin;
  if (!db) return NextResponse.json({ error: "Server is not configured." }, { status: 500 });
  const base = baseUrlFrom(process.env, new URL(request.url).origin);
  scheduleArchive(async () => {
    const r = await runMirror(db);
    if (r.status === "ok" && (r.result?.remaining ?? 0) > 0) await continueMirror(base, process.env.CRON_SECRET);
  });
  return NextResponse.json({ accepted: true }, { status: 202 });
}
