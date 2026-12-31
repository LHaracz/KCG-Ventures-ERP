import { NextResponse } from "next/server";
import { guardApi } from "@/lib/access/api";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { retryArchives } from "@/lib/google/archive";

/** Retry pending and failed archives now (admin only): all of them (25 at a time) or one by id. */
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const denied = await guardApi(request);
  if (denied) return denied;
  if (!supabaseAdmin) return NextResponse.json({ error: "Server is not configured." }, { status: 500 });
  const b = ((await request.json().catch(() => ({}))) ?? {}) as { id?: unknown };
  try {
    const r = await retryArchives(supabaseAdmin, typeof b.id === "string" ? { id: b.id } : {});
    return NextResponse.json({ ok: true, ...r });
  } catch {
    return NextResponse.json({ error: "Couldn't retry the archives." }, { status: 500 });
  }
}
