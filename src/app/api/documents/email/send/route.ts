// The PDF is regenerated and attached: Node APIs, never the Edge runtime.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

import { NextResponse } from "next/server";
import { callerOf, guardApi } from "@/lib/access/api";
import { DocumentEmailError, sendDocumentEmail, type SendRequest } from "@/lib/documentEmail/server";
import { emailDb, emailErrorResponse } from "@/lib/documentEmail/routeHelpers";

/**
 * POST { doc_type, doc_id, idempotency_key, to, cc, bcc, subject, body, send_again }:
 * emails one invoice, purchase order or line sheet with its PDF attached.
 * The business, sender and allowed hidden copies come from the database,
 * never from this body. Never changes the document.
 */
export async function POST(request: Request) {
  const denied = await guardApi(request);
  if (denied) return denied;
  try {
    let body: SendRequest;
    try {
      body = (await request.json()) as SendRequest;
    } catch {
      throw new DocumentEmailError("Couldn't read the request.", 400, "bad_request");
    }
    if (!body || typeof body !== "object") throw new DocumentEmailError("Couldn't read the request.", 400, "bad_request");
    const result = await sendDocumentEmail(emailDb(), callerOf(request).access, body, request);
    return NextResponse.json(result);
  } catch (e) {
    return emailErrorResponse(e);
  }
}
