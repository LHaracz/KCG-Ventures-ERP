import { guardApi } from "@/lib/access/api";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { baseUrlFrom } from "@/lib/teamAlerts/teamAlerts";
import { notifyFlag } from "@/lib/teamAlerts/server";

/**
 * After a successful flag save, the order page calls this (fire and forget).
 * Signed in, fulfillment.orders (the feature that allows flagging). Takes
 * nothing from the client but the order id in the URL: the flag, its time
 * and who set it are read from the database. Sends at most one team email
 * per manual flag event (automatic out-of-stock flags are left to the daily
 * digest). Always answers 204 and never fails the page; the send is awaited
 * with a short time limit so serverless doesn't cut it off.
 */
export const dynamic = "force-dynamic";
const TIME_LIMIT_MS = 4000;

export async function POST(request: Request, { params }: { params: Promise<{ orderId: string }> }) {
  const denied = await guardApi(request);
  if (denied) return denied;
  try {
    const { orderId } = await params;
    if (orderId?.trim() && supabaseAdmin) {
      const work = notifyFlag(supabaseAdmin, orderId.trim(), { baseUrl: baseUrlFrom(process.env, new URL(request.url).origin) });
      await Promise.race([work, new Promise((r) => setTimeout(r, TIME_LIMIT_MS))]);
    }
  } catch (error) {
    console.error(`[team-alerts] flag notify route: ${error instanceof Error ? error.name : "error"}`);
  }
  return new Response(null, { status: 204 });
}
