import { NextResponse } from "next/server";
import { guardApi } from "@/lib/access/api";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { scheduleArchive } from "@/lib/google/archive";
import { notifyStaleBackup, runBackupChain } from "@/lib/backup/chain";
import { cronSecretMatches } from "@/lib/teamAlerts/server";
import { baseUrlFrom } from "@/lib/teamAlerts/teamAlerts";

/**
 * Nightly backup (Vercel Cron) and its own continuations. Runs only with
 * "Authorization: Bearer <CRON_SECRET>" (constant-time compare); 401
 * otherwise. Answers 202 at once and works after the response, within the
 * time budget; when there's more to do it calls this route again.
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
  const baseUrl = baseUrlFrom(process.env, new URL(request.url).origin);
  const isContinuation = new URL(request.url).searchParams.get("continue") === "1";
  scheduleArchive(async () => {
    await runBackupChain(db, { trigger: "cron", baseUrl });
    if (!isContinuation) await notifyStaleBackup(db, { baseUrl });
  });
  return NextResponse.json({ accepted: true }, { status: 202 });
}
