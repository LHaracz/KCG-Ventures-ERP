import { NextResponse } from "next/server";
import { callerOf, guardApi } from "@/lib/access/api";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { loadConnection } from "@/lib/google/connection";
import { startMirror } from "@/lib/growth/assetMirrorServer";

/** Admins: the go-ahead for the first full copy ({ confirm: true }, after the preview). Turns the mirror on. */
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const denied = await guardApi(request);
  if (denied) return denied;
  if (!supabaseAdmin) return NextResponse.json({ error: "Server is not configured." }, { status: 500 });
  const b = ((await request.json().catch(() => ({}))) ?? {}) as { confirm?: unknown };
  if (b.confirm !== true) return NextResponse.json({ error: "Confirm the copy first." }, { status: 400 });
  const conn = await loadConnection(supabaseAdmin).catch(() => null);
  if (conn?.status !== "connected") return NextResponse.json({ error: "Connect Google first." }, { status: 409 });
  try {
    await startMirror(supabaseAdmin, callerOf(request).user.id);
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ error: "Couldn't start the mirror." }, { status: 500 });
  }
}
