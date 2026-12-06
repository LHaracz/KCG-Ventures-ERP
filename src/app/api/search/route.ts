import { NextResponse } from "next/server";
import { callerOf, guardApi } from "@/lib/access/api";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { SEARCH_MIN_LENGTH } from "@/lib/globalSearch";
import { runSearch } from "@/lib/globalSearchServer";

/**
 * Global search (Ctrl+K). Signed in only; each group is searched only when
 * the caller holds the feature of the page its results open (pages come
 * from the caller's own sidebar). Returns type, label, secondary line and
 * route per result, nothing else. Read-only: ERP tables and the orders
 * cache, never Shopify. The query text and results are never logged or
 * cached (no-store).
 */
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store, max-age=0" };

export async function GET(request: Request) {
  const denied = await guardApi(request);
  if (denied) return denied;
  const q = (new URL(request.url).searchParams.get("q") ?? "").trim().slice(0, 100);
  if (q.length < SEARCH_MIN_LENGTH) return NextResponse.json({ ok: true, results: [] }, { headers: NO_STORE });
  try {
    if (!supabaseAdmin) throw new Error("Server is not configured.");
    const { access } = callerOf(request);
    const { results, failedGroups } = await runSearch(supabaseAdmin, q, access);
    if (failedGroups) console.error(`[search] ${failedGroups} group(s) failed`);
    return NextResponse.json({ ok: true, results }, { headers: NO_STORE });
  } catch {
    console.error("[search] failed");
    return NextResponse.json({ ok: false, results: [] }, { status: 500, headers: NO_STORE });
  }
}
