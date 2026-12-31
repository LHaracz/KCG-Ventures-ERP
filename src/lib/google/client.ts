/** Browser calls for the Google Workspace page (admin-only routes, bearer token). */
import type { PublicConnection } from "./connection";
import type { ArchiveSummary } from "./archive";
import type { DocType } from "./pure";

type SessionSource = { auth: { getSession: () => Promise<{ data: { session: { access_token?: string } | null } }> } };
export type GoogleStatus = { configured: boolean; missing: string[]; redirectUri: string | null; connection: PublicConnection | null; archive: ArchiveSummary };
export type Toggles = { archive_purchase_orders: boolean; archive_invoices: boolean; archive_line_sheets: boolean };

async function call<T>(sb: SessionSource, path: string, init: RequestInit = {}): Promise<T> {
  const {
    data: { session },
  } = await sb.auth.getSession();
  if (!session?.access_token) throw new Error("Your session has expired. Sign in again.");
  const res = await fetch(path, { ...init, headers: { Authorization: `Bearer ${session.access_token}`, "Content-Type": "application/json", ...(init.headers ?? {}) } });
  const body = (await res.json().catch(() => ({}))) as { error?: string } & T;
  if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status}).`);
  return body;
}

export const loadGoogleStatus = (sb: SessionSource) => call<GoogleStatus>(sb, "/api/google/status");
export const disconnectGoogle = (sb: SessionSource) => call<{ ok: true }>(sb, "/api/google/disconnect", { method: "POST" });
export const saveArchiveToggles = (sb: SessionSource, t: Toggles) => call<Toggles>(sb, "/api/google/archive/settings", { method: "PUT", body: JSON.stringify(t) });
export const retryArchive = (sb: SessionSource, id?: string) => call<{ tried: number; uploaded: number; failed: number }>(sb, "/api/google/archive/retry", { method: "POST", body: JSON.stringify(id ? { id } : {}) });
export const backfillCount = (sb: SessionSource) => call<{ byType: Record<DocType, number>; total: number }>(sb, "/api/google/archive/backfill");
export const backfillNext = (sb: SessionSource) => call<{ processed: number; uploaded: number; failed: number; remaining: number }>(sb, "/api/google/archive/backfill", { method: "POST" });
