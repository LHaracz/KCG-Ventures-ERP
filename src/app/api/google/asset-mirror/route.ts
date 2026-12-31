import { NextResponse } from "next/server";
import { guardApi } from "@/lib/access/api";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { loadMirrorSettings, mirrorStatus, setMirrorEnabled } from "@/lib/growth/assetMirrorServer";

/** The asset mirror card (admin only): status counts, failures and skips. PUT pauses or resumes (after the first confirmed copy). */
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const denied = await guardApi(request);
  if (denied) return denied;
  if (!supabaseAdmin) return NextResponse.json({ error: "Server is not configured." }, { status: 500 });
  try {
    return NextResponse.json(await mirrorStatus(supabaseAdmin));
  } catch {
    return NextResponse.json({ error: "Couldn't load the asset mirror. Run its migration first." }, { status: 500 });
  }
}

export async function PUT(request: Request) {
  const denied = await guardApi(request);
  if (denied) return denied;
  if (!supabaseAdmin) return NextResponse.json({ error: "Server is not configured." }, { status: 500 });
  const b = ((await request.json().catch(() => ({}))) ?? {}) as { enabled?: unknown };
  if (typeof b.enabled !== "boolean") return NextResponse.json({ error: "Say whether the mirror is on." }, { status: 400 });
  try {
    const s = await loadMirrorSettings(supabaseAdmin);
    if (b.enabled && !s?.confirmed_at) return NextResponse.json({ error: "Start the mirror from its preview first." }, { status: 409 });
    await setMirrorEnabled(supabaseAdmin, b.enabled);
    return NextResponse.json(await mirrorStatus(supabaseAdmin));
  } catch {
    return NextResponse.json({ error: "Couldn't save the mirror settings." }, { status: 500 });
  }
}
