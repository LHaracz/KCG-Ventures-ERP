import { NextResponse } from "next/server";
import { guardApi } from "@/lib/access/api";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { baseUrlFrom } from "@/lib/teamAlerts/teamAlerts";
import { cronSecretMatches, runTeamDigest } from "@/lib/teamAlerts/server";

/**
 * The daily team digest (Vercel Cron, vercel.json: 12:30 UTC). Runs only with
 * "Authorization: Bearer <CRON_SECRET>" (constant-time compare); 401
 * otherwise. One digest per New York day; nothing is sent when team alerts
 * are off or there is nothing to report.
 */
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request) {
  const denied = await guardApi(request);
  if (denied) return denied;
  if (!cronSecretMatches(request.headers.get("authorization"), process.env.CRON_SECRET)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!supabaseAdmin) return NextResponse.json({ error: "Server is not configured." }, { status: 500 });
  try {
    const outcome = await runTeamDigest(supabaseAdmin, { baseUrl: baseUrlFrom(process.env, new URL(request.url).origin) });
    return NextResponse.json({ ok: true, ...outcome });
  } catch (error) {
    console.error(`[team-alerts] digest: ${error instanceof Error ? error.message.replace(/[^\s@]+@[^\s@]+/g, "<address>").slice(0, 300) : "error"}`);
    return NextResponse.json({ ok: false, error: "The digest could not be built." }, { status: 500 });
  }
}
