import { NextResponse } from "next/server";
import { guardApi } from "@/lib/access/api";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { actorIdFor, withActor } from "@/lib/activity/actorDb";
import { disconnect } from "@/lib/google/connection";
import { configFromRequest } from "@/lib/google/routes";

/** Disconnect Google (admin only): revoke at Google, delete the stored token. Files already in Drive stay. */
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const denied = await guardApi(request);
  if (denied) return denied;
  if (!supabaseAdmin) return NextResponse.json({ error: "Server is not configured." }, { status: 500 });
  const cfg = configFromRequest(request);
  try {
    await disconnect(withActor(supabaseAdmin, actorIdFor(request)), cfg.ok ? cfg.config : null);
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ error: "Couldn't disconnect. Try again." }, { status: 500 });
  }
}
