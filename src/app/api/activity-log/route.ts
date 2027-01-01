export const dynamic = "force-dynamic";

import { NextResponse } from "next/server";
import { accessErrorResponse, callerOf, guardApi } from "@/lib/access/api";
import { requireAdmin } from "@/lib/access/access";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { PAGE_SIZE, buildPageQuery } from "@/lib/activity/pure";
import { activityPage } from "@/lib/activity/server";

/**
 * GET ?from&to&people&area&action&q&page&entry: one page (50) of the
 * activity log with the filters (last 30 days by default, New York days),
 * the people in the log and the footer totals. Admins only (the catalog and
 * requireAdmin here). Read only.
 */
export async function GET(request: Request) {
  const denied = await guardApi(request);
  if (denied) return denied;
  try {
    requireAdmin(callerOf(request).access);
    if (!supabaseAdmin) return NextResponse.json({ error: "Server is not configured." }, { status: 500 });
    const sp = new URL(request.url).searchParams;
    const page = Math.max(1, Number(sp.get("page") ?? "1") || 1);
    const query = buildPageQuery({
      from: sp.get("from") ?? "",
      to: sp.get("to") ?? "",
      people: sp.get("people") ?? "",
      area: sp.get("area") ?? "",
      action: sp.get("action") ?? "",
      q: sp.get("q") ?? "",
      page,
      entry: sp.get("entry"),
    });
    const result = await activityPage(supabaseAdmin, query);
    return NextResponse.json({ ...result, page, pageSize: PAGE_SIZE });
  } catch (e) {
    const a = accessErrorResponse(e);
    if (a) return a;
    return NextResponse.json({ error: "Couldn't load the activity log. Try again." }, { status: 500 });
  }
}
