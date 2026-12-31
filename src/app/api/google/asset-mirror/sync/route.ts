import { NextResponse } from "next/server";
import { guardApi } from "@/lib/access/api";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { scheduleArchive } from "@/lib/google/archive";
import { loadMirrorSettings, markMirrorDirty, runMirror } from "@/lib/growth/assetMirrorServer";

/**
 * "An asset changed": anyone with the Marketing Hub asks for a mirror sync
 * after saving. No body; always 204. When the mirror is on it runs after the
 * response (the whole current state, so it's idempotent); a sync already
 * running sees the change and runs again.
 */
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 300;

export async function POST(request: Request) {
  const denied = await guardApi(request);
  if (denied) return denied;
  const db = supabaseAdmin;
  if (db) {
    try {
      await markMirrorDirty(db);
      const s = await loadMirrorSettings(db);
      if (s?.enabled) scheduleArchive(() => runMirror(db));
    } catch {
      // Never an error for the caller: the nightly sync catches up.
    }
  }
  return new NextResponse(null, { status: 204 });
}
