import { NextResponse } from "next/server";
import { guardApi } from "@/lib/access/api";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { loadConnection } from "@/lib/google/connection";
import { hasCalendarScope } from "@/lib/google/calendarPure";
import { loadCalendarSettings, saveCalendarSettings } from "@/lib/google/calendarSync";

/** The Calendar card (admin only): settings and the last run; PUT saves the switches. Never tokens. */
export const dynamic = "force-dynamic";

async function state() {
  const [s, conn] = await Promise.all([loadCalendarSettings(supabaseAdmin!), loadConnection(supabaseAdmin!)]);
  return {
    settings: s
      ? {
          enabled: s.enabled,
          calendar_name: s.calendar_name,
          has_calendar: !!s.calendar_id,
          production_cycles: s.production_cycles,
          tasks: s.tasks,
          po_deliveries: s.po_deliveries,
          invoice_due: s.invoice_due,
          grow_schedule: s.grow_schedule,
          marketing_posts: s.marketing_posts,
          last_sync_at: s.last_sync_at,
          last_result: s.last_result,
        }
      : null,
    connected: conn?.status === "connected",
    permission: hasCalendarScope(conn?.granted_scopes),
  };
}

export async function GET(request: Request) {
  const denied = await guardApi(request);
  if (denied) return denied;
  if (!supabaseAdmin) return NextResponse.json({ error: "Server is not configured." }, { status: 500 });
  try {
    return NextResponse.json(await state());
  } catch {
    return NextResponse.json({ error: "Couldn't load the calendar settings. Run the calendar migration first." }, { status: 500 });
  }
}

export async function PUT(request: Request) {
  const denied = await guardApi(request);
  if (denied) return denied;
  if (!supabaseAdmin) return NextResponse.json({ error: "Server is not configured." }, { status: 500 });
  const body = ((await request.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;
  try {
    await saveCalendarSettings(supabaseAdmin, body as Record<string, boolean>);
    return NextResponse.json(await state());
  } catch {
    return NextResponse.json({ error: "Couldn't save the calendar settings." }, { status: 500 });
  }
}
