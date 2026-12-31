import { NextResponse } from "next/server";
import { guardApi } from "@/lib/access/api";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { archiveSummary } from "@/lib/google/archive";
import { loadConnection, publicConnection } from "@/lib/google/connection";
import { configFromRequest } from "@/lib/google/routes";

/** The Google Workspace page (admin only): configuration state (names of missing settings, never values), the connection without tokens, and the archive summary. */
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const denied = await guardApi(request);
  if (denied) return denied;
  if (!supabaseAdmin) return NextResponse.json({ error: "Server is not configured." }, { status: 500 });
  const cfg = configFromRequest(request);
  try {
    const [conn, summary] = await Promise.all([loadConnection(supabaseAdmin), archiveSummary(supabaseAdmin)]);
    return NextResponse.json({
      configured: cfg.ok,
      missing: cfg.ok ? [] : cfg.missing,
      redirectUri: cfg.ok ? cfg.config.redirectUri : null,
      connection: publicConnection(conn),
      archive: summary,
    });
  } catch (e) {
    return NextResponse.json({ error: `Couldn't load the Google settings (${e instanceof Error ? e.message : "error"}).` }, { status: 500 });
  }
}
