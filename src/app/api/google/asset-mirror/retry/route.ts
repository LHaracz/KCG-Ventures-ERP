import { NextResponse } from "next/server";
import { guardApi } from "@/lib/access/api";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { retryMirrorFailures } from "@/lib/growth/assetMirrorServer";

/** Admins: failed copies try again on the next sync. */
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const denied = await guardApi(request);
  if (denied) return denied;
  if (!supabaseAdmin) return NextResponse.json({ error: "Server is not configured." }, { status: 500 });
  await retryMirrorFailures(supabaseAdmin);
  return NextResponse.json({ ok: true });
}
