import { NextResponse } from "next/server";
import { guardApi } from "@/lib/access/api";
import { callerDb } from "@/lib/teamAlerts/callerDb";
import { settingsFromBody, validateSettings } from "@/lib/teamAlerts/teamAlerts";

/**
 * Team alert email settings (admin only: the access catalog here, and row
 * level security in the database, since these read and write as the caller).
 * GET: settings, the last 10 log rows and the last digest sent. PUT: save.
 */
export const dynamic = "force-dynamic";
const COLUMNS = "recipient_email, enabled, send_flagged, send_reorder, send_expiry, send_aging, updated_at";

export async function GET(request: Request) {
  const denied = await guardApi(request);
  if (denied) return denied;
  const db = await callerDb(request);
  const [s, log, digest] = await Promise.all([
    db.from("team_alert_settings").select(COLUMNS).eq("id", 1).maybeSingle(),
    db.from("alert_email_log").select("id, alert_type, subject_key, sent_at, result, error").order("sent_at", { ascending: false }).limit(10),
    db.from("alert_email_log").select("sent_at").eq("alert_type", "digest").eq("result", "sent").order("sent_at", { ascending: false }).limit(1),
  ]);
  const err = s.error ?? log.error ?? digest.error;
  if (err) return NextResponse.json({ error: `Couldn't load team alert settings (${err.message}).` }, { status: 500 });
  return NextResponse.json({ settings: s.data, log: log.data ?? [], lastDigestAt: digest.data?.[0]?.sent_at ?? null });
}

export async function PUT(request: Request) {
  const denied = await guardApi(request);
  if (denied) return denied;
  let body: unknown = null;
  try {
    body = await request.json();
  } catch {
    body = null;
  }
  const draft = settingsFromBody(body);
  const errors = validateSettings(draft);
  if (Object.keys(errors).length) return NextResponse.json({ error: "Check the highlighted fields.", errors }, { status: 400 });
  const db = await callerDb(request);
  const { data, error } = await db
    .from("team_alert_settings")
    .upsert({ id: 1, ...draft, recipient_email: draft.recipient_email.trim() || null }, { onConflict: "id" })
    .select(COLUMNS)
    .single();
  if (error) return NextResponse.json({ error: `Couldn't save (${error.message}).` }, { status: 400 });
  return NextResponse.json({ settings: data });
}
