import { NextResponse } from "next/server";
import { opsActorOf, recordOpsEvent } from "@/lib/opsEvents";
import { requireApiUserFromBearerToken } from "@/lib/apiAuth";
import { badRequest, errorResponse, requireAdmin, rpcErrorResponse } from "@/lib/fulfillmentApi";
import { guardApi } from "@/lib/access/api";

/**
 * Print Label: stamps printed_at on the active label. Label Generated becomes
 * Label Printed; any other status, including Fulfilled (a replacement label),
 * is left as it is.
 */
export async function POST(request: Request, { params }: { params: Promise<{ orderId: string }> }) {
  const denied = await guardApi(request);
  if (denied) return denied;
  try {
    await requireApiUserFromBearerToken(request);
    const db = requireAdmin();
    const { orderId } = await params;
    const body = (await request.json().catch(() => ({}))) as { logId?: string };
    if (!orderId?.trim() || !body.logId) return badRequest("Missing order or label.");
    const r = await db.rpc("mark_label_printed", { p_order_id: orderId, p_log_id: body.logId });
    if (r.error) return rpcErrorResponse(r.error);
    // Ops Metrics: the first print of this label (reprints are the same event).
    await recordOpsEvent({
      type: "label_printed",
      subjectType: "order",
      subjectId: orderId,
      actorId: opsActorOf(request),
      meta: { label_id: body.logId },
      dedupeKey: `label_printed:${body.logId}`,
    });
    return NextResponse.json({ ok: true, status: (r.data as { status: string }).status });
  } catch (error) {
    return errorResponse(error);
  }
}
