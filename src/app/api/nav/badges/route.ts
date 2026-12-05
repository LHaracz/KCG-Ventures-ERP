import { NextResponse } from "next/server";
import { callerOf, guardApi } from "@/lib/access/api";
import { hasFeature } from "@/lib/access/catalog";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { readCachedOrders } from "@/lib/fulfillmentOrdersLoader";
import { badgeAllowed, badgeCountsFor, expiryParts, wantsSource, type NavBadgeCounts } from "@/lib/navBadges";
import { reorderCountFromDb } from "@/lib/reorderServer";
import { expiryCountFromDb } from "@/lib/expiryServer";
import { nyToday } from "@/lib/nyTime";

/**
 * Sidebar count badges (Pick List, Fulfillments, Alerts). Signed in only;
 * returns just the numbers, and only for the badges whose feature the caller
 * holds. Strictly read-only: reads the ERP-side order cache and order_status
 * with the same rules the pages list by (src/lib/orderQueues.ts), and raw
 * materials and open purchase orders with the same below-par rule as the
 * Alerts page Reorder section (src/lib/poTracking.ts), and ingredient lots
 * and finished batches with the same expiry rule as the Alerts page Expiry
 * section (src/lib/expiry.ts). Never calls Shopify,
 * never runs the batch plan, never writes (no notifications either).
 * Out-of-stock flags are the last saved ones (the Pick List refreshes them
 * when it loads). Fails soft: { ok: false } so the sidebar keeps its
 * previous numbers.
 */
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store, max-age=0" };

export async function GET(request: Request) {
  const denied = await guardApi(request);
  if (denied) return denied;
  const { access } = callerOf(request);
  const holds = (feature: Parameters<typeof hasFeature>[1]) => hasFeature(access, feature);
  const wantOrders = wantsSource("orders", holds);
  const wantReorder = wantsSource("reorder", holds);
  const wantExpiry = wantsSource("expiry", holds);
  if (!wantOrders && !wantReorder && !wantExpiry) return NextResponse.json({ ok: true, counts: {} }, { headers: NO_STORE });
  try {
    if (!supabaseAdmin) throw new Error("Server is not configured.");
    const counts: NavBadgeCounts = {};
    if (wantOrders) Object.assign(counts, badgeCountsFor(await readCachedOrders(supabaseAdmin), holds));
    if (wantReorder && badgeAllowed("reorder", holds)) counts.reorder = await reorderCountFromDb(supabaseAdmin);
    if (wantExpiry && badgeAllowed("expiry", holds)) counts.expiry = await expiryCountFromDb(supabaseAdmin, nyToday(), expiryParts(holds));
    return NextResponse.json({ ok: true, counts }, { headers: NO_STORE });
  } catch (error) {
    console.error(`[nav-badges] ${error instanceof Error ? error.message : String(error)}`);
    return NextResponse.json({ ok: false, counts: {} }, { headers: NO_STORE });
  }
}
