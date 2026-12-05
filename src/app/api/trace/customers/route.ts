import { NextResponse } from "next/server";
import { guardApi } from "@/lib/access/api";
import { userDb } from "@/lib/procurement/routeHelpers";
import { normalizeOrderName, type TraceResult } from "@/lib/lotTrace";
import { MAX_ORDER_NAMES, SAFE_ORDER_NAME, fetchTraceCustomers } from "@/lib/traceCustomers";
import { shopifyAdminGraphQLRaw } from "@/lib/shopifyAdmin";

/**
 * Lot Traceability: customer name, email and ship-to city/state for the
 * orders in the caller's own trace, read live from Shopify. Fulfillment
 * feature (catalog rule); the trace itself is re-run as the caller (Logs
 * feature), and only order names in that result are accepted. Nothing is
 * stored, cached or logged (no customer data, no search strings).
 */
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store, max-age=0" };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const fail = (status: number, error: string) => NextResponse.json({ ok: false, error }, { status, headers: NO_STORE });

export async function POST(request: Request) {
  const denied = await guardApi(request);
  if (denied) return denied;
  let body: { kind?: unknown; id?: unknown; orderNames?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return fail(400, "Invalid request.");
  }
  const kind = body.kind === "lot" || body.kind === "batch" ? body.kind : null;
  const id = typeof body.id === "string" && UUID.test(body.id) ? body.id : null;
  const names = Array.isArray(body.orderNames) ? body.orderNames : null;
  if (!kind || !id || !names) return fail(400, "Invalid request.");
  if (names.length > MAX_ORDER_NAMES) return fail(400, `At most ${MAX_ORDER_NAMES} orders per request.`);
  if (!names.every((n) => typeof n === "string" && SAFE_ORDER_NAME.test(n.trim()))) return fail(400, "Invalid order name.");

  try {
    // The caller's own trace decides which orders may be looked up.
    const db = await userDb(request);
    const { data, error } = await db.rpc(kind === "lot" ? "trace_forward" : "trace_backward", kind === "lot" ? { p_lot_id: id } : { p_batch_id: id });
    if (error) {
      const forbidden = (error as { code?: string }).code === "42501";
      return fail(forbidden ? 403 : 404, forbidden ? "You do not have access to Lot Traceability." : "Trace not found.");
    }
    const allowed = new Set(((data as TraceResult).orders ?? []).map((o) => normalizeOrderName(o.order_name)));
    if (!(names as string[]).every((n) => allowed.has(normalizeOrderName(n)))) return fail(400, "Some orders are not part of this trace.");

    const customers = await fetchTraceCustomers(names as string[], (q, v) => shopifyAdminGraphQLRaw(q, v));
    return NextResponse.json({ ok: true, customers }, { headers: NO_STORE });
  } catch {
    // No details in the log: they could contain customer data.
    console.error("[trace-customers] lookup failed");
    return fail(502, "Customer details couldn't be loaded.");
  }
}
