// The PDF is rendered to report its size: Node APIs, never the Edge runtime.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

import { NextResponse } from "next/server";
import { callerOf, guardApi } from "@/lib/access/api";
import { isEmailDocType } from "@/lib/documentEmail/pure";
import { DocumentEmailError, prepareDocumentEmail, senderStatus } from "@/lib/documentEmail/server";
import { emailDb, emailErrorResponse } from "@/lib/documentEmail/routeHelpers";

/**
 * GET ?type=invoice|purchase_order|line_sheet&id=…: what the Email dialog
 * starts with (sender, stored recipients, the template's hidden copies, the
 * filled subject and body, the attachment's name and size, the last send).
 * With only=sender: just whether there is a sender address (no PDF).
 * Needs Send document emails (or Admin) and access to the document type.
 */
export async function GET(request: Request) {
  const denied = await guardApi(request);
  if (denied) return denied;
  try {
    const sp = new URL(request.url).searchParams;
    const type = sp.get("type");
    const id = (sp.get("id") ?? "").trim();
    if (!isEmailDocType(type) || !id || id.length > 100) throw new DocumentEmailError("Unknown document.", 400, "bad_request");
    const access = callerOf(request).access;
    if (sp.get("only") === "sender") return NextResponse.json(await senderStatus(emailDb(), access, type, id, request));
    return NextResponse.json(await prepareDocumentEmail(emailDb(), access, type, id, request));
  } catch (e) {
    return emailErrorResponse(e);
  }
}
