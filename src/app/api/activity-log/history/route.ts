export const dynamic = "force-dynamic";

import { NextResponse } from "next/server";
import { accessErrorResponse, callerOf, guardApi } from "@/lib/access/api";
import { requireAdmin } from "@/lib/access/access";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { isHistoryKind } from "@/lib/activity/pure";
import { recordHistory } from "@/lib/activity/server";

/** GET ?kind=product|formulation|purchase_order|invoice|fg_batch|production_batch&id=…: one record's entries, newest first. Admins only. */
export async function GET(request: Request) {
  const denied = await guardApi(request);
  if (denied) return denied;
  try {
    requireAdmin(callerOf(request).access);
    if (!supabaseAdmin) return NextResponse.json({ error: "Server is not configured." }, { status: 500 });
    const sp = new URL(request.url).searchParams;
    const kind = sp.get("kind");
    const id = (sp.get("id") ?? "").trim();
    if (!isHistoryKind(kind) || !id || id.length > 100) return NextResponse.json({ error: "Unknown record." }, { status: 400 });
    return NextResponse.json({ rows: await recordHistory(supabaseAdmin, kind, id) });
  } catch (e) {
    const a = accessErrorResponse(e);
    if (a) return a;
    return NextResponse.json({ error: "Couldn't load the history. Try again." }, { status: 500 });
  }
}
