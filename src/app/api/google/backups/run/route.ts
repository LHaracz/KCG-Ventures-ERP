import { NextResponse } from "next/server";
import { guardApi } from "@/lib/access/api";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { scheduleArchive } from "@/lib/google/archive";
import { runBackupChain } from "@/lib/backup/chain";
import { loadBackupSettings } from "@/lib/backup/run";
import { baseUrlFrom } from "@/lib/teamAlerts/teamAlerts";

/** Run backup now (admin only): starts a run (or continues the one in progress) after the response. One at a time. */
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 300;

export async function POST(request: Request) {
  const denied = await guardApi(request);
  if (denied) return denied;
  const db = supabaseAdmin;
  if (!db) return NextResponse.json({ error: "Server is not configured." }, { status: 500 });
  try {
    const s = await loadBackupSettings(db);
    if (!s?.enabled) return NextResponse.json({ error: "Turn backups on first." }, { status: 409 });
    if (s.lease_until && new Date(s.lease_until).getTime() > Date.now()) return NextResponse.json({ error: "A backup is already running." }, { status: 409 });
  } catch {
    return NextResponse.json({ error: "Couldn't start the backup." }, { status: 500 });
  }
  const baseUrl = baseUrlFrom(process.env, new URL(request.url).origin);
  scheduleArchive(() => runBackupChain(db, { trigger: "manual", baseUrl }));
  return NextResponse.json({ accepted: true }, { status: 202 });
}
