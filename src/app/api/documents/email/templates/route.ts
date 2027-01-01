export const dynamic = "force-dynamic";

import { NextResponse } from "next/server";
import { callerOf, guardApi } from "@/lib/access/api";
import { requireAdmin } from "@/lib/access/access";
import { BUSINESS_KEYS, BUSINESS_LABEL, documentEmail, isBusinessKey, type DocumentKind } from "@/lib/businessProfiles/profile";
import { EMAIL_DOC_TYPES, isEmailDocType, validateTemplate } from "@/lib/documentEmail/pure";
import { DocumentEmailError, templateFor } from "@/lib/documentEmail/server";
import { emailDb, emailErrorResponse } from "@/lib/documentEmail/routeHelpers";

/**
 * Document email templates (admins only: the access catalog, requireAdmin
 * here, and row level security on the table).
 * GET: both businesses, each document type's template (saved or default),
 * its sender address and the signature. PUT: save one template. Saving never
 * changes emails already sent.
 */
export async function GET(request: Request) {
  const denied = await guardApi(request);
  if (denied) return denied;
  try {
    requireAdmin(callerOf(request).access);
    const db = emailDb(request);
    const { data, error } = await db.from("business_profiles").select("business_key, brand_name, phone, website, email, invoice_email, purchase_order_email, line_sheet_email");
    if (error) throw new Error(error.message);
    const rows = new Map<string, Record<string, string | null>>((data ?? []).map((r: Record<string, string | null>) => [r.business_key as string, r]));
    const businesses = [];
    for (const key of BUSINESS_KEYS) {
      const p = rows.get(key) ?? {};
      const types: Record<string, unknown> = {};
      for (const t of EMAIL_DOC_TYPES) {
        const sender = documentEmail(p, t as DocumentKind);
        types[t] = { sender_address: sender, template: await templateFor(db, key, t, sender) };
      }
      businesses.push({ business_key: key, label: BUSINESS_LABEL[key], signature: { business_name: (p.brand_name ?? "").trim() || BUSINESS_LABEL[key], phone: p.phone ?? null, website: p.website ?? null }, types });
    }
    return NextResponse.json({ businesses });
  } catch (e) {
    return emailErrorResponse(e);
  }
}

export async function PUT(request: Request) {
  const denied = await guardApi(request);
  if (denied) return denied;
  try {
    const access = requireAdmin(callerOf(request).access);
    let body: Record<string, unknown> | null = null;
    try {
      body = (await request.json()) as Record<string, unknown>;
    } catch {
      body = null;
    }
    if (!body || !isBusinessKey(body.business_key) || !isEmailDocType(body.doc_type)) throw new DocumentEmailError("Unknown business or document type.", 400, "bad_request");
    const { value, errors } = validateTemplate({
      subject: String(body.subject ?? ""),
      body: String(body.body ?? ""),
      bcc_addresses: Array.isArray(body.bcc_addresses) ? body.bcc_addresses.map((x) => String(x ?? "")) : [],
    });
    if (Object.keys(errors).length) return NextResponse.json({ error: "Check the highlighted fields.", errors }, { status: 400 });
    const db = emailDb(request);
    const { error } = await db
      .from("document_email_templates")
      .upsert({ business_key: body.business_key, doc_type: body.doc_type, ...value, updated_by: access.accountId }, { onConflict: "business_key,doc_type" });
    if (error) throw new DocumentEmailError("Couldn't save the template. Check the fields and try again.", 400, "save_failed");
    return NextResponse.json({ template: await templateFor(db, body.business_key, body.doc_type, null) });
  } catch (e) {
    return emailErrorResponse(e);
  }
}
