import { NextResponse } from "next/server";
import { guardApi } from "@/lib/access/api";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { runMirror } from "@/lib/growth/assetMirrorServer";

/** Admins: one sync step (about 50 seconds of work); the card calls it again while files remain, showing progress. */
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 120;

export async function POST(request: Request) {
  const denied = await guardApi(request);
  if (denied) return denied;
  if (!supabaseAdmin) return NextResponse.json({ error: "Server is not configured." }, { status: 500 });
  return NextResponse.json(await runMirror(supabaseAdmin, { budgetMs: 50_000 }));
}
