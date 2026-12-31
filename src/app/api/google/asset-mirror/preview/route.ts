import { NextResponse } from "next/server";
import { guardApi } from "@/lib/access/api";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { mirrorPreview } from "@/lib/growth/assetMirrorServer";

/** Admins: what the next full copy would do (count, total size, files already in Drive, files skipped). */
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const denied = await guardApi(request);
  if (denied) return denied;
  if (!supabaseAdmin) return NextResponse.json({ error: "Server is not configured." }, { status: 500 });
  try {
    return NextResponse.json(await mirrorPreview(supabaseAdmin));
  } catch {
    return NextResponse.json({ error: "Couldn't count the assets." }, { status: 500 });
  }
}
