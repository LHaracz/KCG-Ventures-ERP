import { NextResponse } from "next/server";
import { guardApi } from "@/lib/access/api";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { baseUrlFrom } from "@/lib/teamAlerts/teamAlerts";
import { sendTestEmail } from "@/lib/teamAlerts/server";

/** "Send test email" (admin only): a clearly labeled test to the saved recipient, at most once a minute. */
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const denied = await guardApi(request);
  if (denied) return denied;
  if (!supabaseAdmin) return NextResponse.json({ error: "Server is not configured." }, { status: 500 });
  try {
    const r = await sendTestEmail(supabaseAdmin, { baseUrl: baseUrlFrom(process.env, new URL(request.url).origin) });
    if (r.status === "no_recipient") return NextResponse.json({ error: "Save a recipient address first." }, { status: 400 });
    if (r.status === "throttled") return NextResponse.json({ error: `One test a minute. Try again in ${r.retryAfterSeconds} seconds.` }, { status: 429 });
    if (r.status === "failed") return NextResponse.json({ error: "The test email couldn't be sent. Check the email sender settings in Vercel." }, { status: 502 });
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ error: "The test email couldn't be sent." }, { status: 500 });
  }
}
