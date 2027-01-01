import { NextResponse } from "next/server";
import { guardApi } from "@/lib/access/api";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { actorIdFor, withActor } from "@/lib/activity/actorDb";
import { setArchiveToggles } from "@/lib/google/connection";

/** The per-document archive switches (admin only). */
export const dynamic = "force-dynamic";

export async function PUT(request: Request) {
  const denied = await guardApi(request);
  if (denied) return denied;
  if (!supabaseAdmin) return NextResponse.json({ error: "Server is not configured." }, { status: 500 });
  const b = ((await request.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;
  const t = { archive_purchase_orders: b.archive_purchase_orders === true, archive_invoices: b.archive_invoices === true, archive_line_sheets: b.archive_line_sheets === true };
  try {
    await setArchiveToggles(withActor(supabaseAdmin, actorIdFor(request)), t);
    return NextResponse.json({ ok: true, ...t });
  } catch {
    return NextResponse.json({ error: "Couldn't save the archive settings." }, { status: 500 });
  }
}
