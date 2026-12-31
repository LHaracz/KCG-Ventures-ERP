// Regenerating PDFs needs Node APIs (fonts, images), never the Edge runtime.
export const runtime = "nodejs";

import { NextResponse } from "next/server";
import { guardApi } from "@/lib/access/api";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { backfillChunk, unarchivedDocuments } from "@/lib/google/archive";
import { loadConnection } from "@/lib/google/connection";
import { regeneratorsFor } from "@/lib/google/regenerate";
import { nyDateKey } from "@/lib/google/pure";

/**
 * Archive existing documents (admin only). GET: how many past documents of
 * the turned-on types have never been archived. POST: archive the next
 * chunk (about 10) and say how many are left.
 */
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(request: Request) {
  const denied = await guardApi(request);
  if (denied) return denied;
  if (!supabaseAdmin) return NextResponse.json({ error: "Server is not configured." }, { status: 500 });
  try {
    const { byType, items } = await unarchivedDocuments(supabaseAdmin);
    return NextResponse.json({ byType, total: items.length });
  } catch {
    return NextResponse.json({ error: "Couldn't count the documents." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const denied = await guardApi(request);
  if (denied) return denied;
  if (!supabaseAdmin) return NextResponse.json({ error: "Server is not configured." }, { status: 500 });
  const conn = await loadConnection(supabaseAdmin).catch(() => null);
  if (conn?.status !== "connected") return NextResponse.json({ error: "Connect Google first." }, { status: 409 });
  try {
    const r = await backfillChunk(supabaseAdmin, regeneratorsFor(supabaseAdmin, request), nyDateKey(new Date()));
    return NextResponse.json({ ok: true, ...r });
  } catch {
    return NextResponse.json({ error: "Couldn't archive this batch." }, { status: 500 });
  }
}
