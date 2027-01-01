"use client";

/** Browser calls for document emails (the signed-in user's token). */
import { apiFetch } from "@/lib/access/clientFetch";
import type { EmailDocType, TemplateDraft, TemplateErrors, SendErrors } from "./pure";

export type Prepared = {
  from: string | null;
  sender: { name: string; address: string } | null;
  to: string[];
  bcc: string[];
  subject: string;
  body: string;
  unresolved: string[];
  attachment: { name: string; size: number; tooLarge: boolean };
  signature: string[];
  last: { sent_at: string; sender_name: string; first_recipient: string | null } | null;
};
export type StoredTemplate = TemplateDraft & { saved: boolean; updated_at: string | null };
export type BusinessTemplates = {
  business_key: string;
  label: string;
  signature: { business_name: string; phone: string | null; website: string | null };
  types: Record<EmailDocType, { sender_address: string | null; template: StoredTemplate }>;
};
export type LogRow = { id: string; created_at: string; doc_type: EmailDocType; doc_number: string | null; sender_name: string; recipients: string[]; hidden_copies: number; status: "sending" | "sent" | "failed"; error_code: string | null };

const q = (docType: EmailDocType, id: string) => `type=${encodeURIComponent(docType)}&id=${encodeURIComponent(id)}`;

export const fetchSenderStatus = (docType: EmailDocType, id: string) => apiFetch<{ sender: { name: string; address: string } | null }>(`/api/documents/email/prepare?${q(docType, id)}&only=sender`);
export const prepareEmail = (docType: EmailDocType, id: string) => apiFetch<Prepared>(`/api/documents/email/prepare?${q(docType, id)}`);

export class SendError extends Error {
  constructor(
    message: string,
    readonly code: string | undefined,
    readonly errors: SendErrors,
  ) {
    super(message);
    this.name = "SendError";
  }
}
/** fetch() with the caller's token that keeps the server's field errors. */
async function raw<T>(path: string, method: string, payload: unknown): Promise<{ ok: boolean; status: number; body: T & { error?: string; code?: string; errors?: Record<string, string> } }> {
  const { supabase } = await import("@/lib/supabaseClient");
  const { data } = await supabase.auth.getSession();
  const res = await fetch(path, {
    method,
    headers: { Authorization: `Bearer ${data.session?.access_token ?? ""}`, "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const body = (await res.json().catch(() => ({}))) as T & { error?: string; code?: string; errors?: Record<string, string> };
  return { ok: res.ok, status: res.status, body };
}

export async function sendEmail(payload: { doc_type: EmailDocType; doc_id: string; idempotency_key: string; to: string[]; cc: string[]; bcc: string[]; subject: string; body: string; send_again: boolean }) {
  let r;
  try {
    r = await raw<{ ok: true; to: string; sent_at: string; duplicate: boolean }>("/api/documents/email/send", "POST", payload);
  } catch {
    throw new SendError("Couldn't reach the server. Check your connection and try again.", "network", {});
  }
  if (!r.ok) throw new SendError(r.body.error || `Request failed (${r.status}).`, r.body.code, (r.body.errors ?? {}) as SendErrors);
  return r.body;
}

export const fetchTemplates = () => apiFetch<{ businesses: BusinessTemplates[] }>("/api/documents/email/templates");
export class TemplateSaveError extends Error {
  constructor(
    message: string,
    readonly errors: TemplateErrors,
  ) {
    super(message);
  }
}
export async function saveTemplate(business_key: string, doc_type: EmailDocType, draft: TemplateDraft) {
  const r = await raw<{ template?: StoredTemplate }>("/api/documents/email/templates", "PUT", { business_key, doc_type, ...draft });
  if (!r.ok) throw new TemplateSaveError(r.body.error || `Request failed (${r.status}).`, (r.body.errors ?? {}) as TemplateErrors);
  return r.body.template!;
}
export const fetchEmailLog = () => apiFetch<{ rows: LogRow[] }>("/api/documents/email/log");
