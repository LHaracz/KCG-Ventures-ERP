/** Browser calls for the Team alert emails card (admin-only routes, bearer token). */
import type { SettingsDraft } from "./teamAlerts";

type SessionSource = { auth: { getSession: () => Promise<{ data: { session: { access_token?: string } | null } }> } };
export type TeamAlertLogRow = { id: string; alert_type: string; subject_key: string; sent_at: string; result: string; error: string | null };
export type TeamAlertsData = { settings: (Omit<SettingsDraft, "recipient_email"> & { recipient_email: string | null; updated_at?: string }) | null; log: TeamAlertLogRow[]; lastDigestAt: string | null };

export class TeamAlertsError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly errors: Partial<Record<keyof SettingsDraft, string>> = {},
  ) {
    super(message);
  }
}

async function call<T>(supabase: SessionSource, path: string, init: RequestInit = {}): Promise<T> {
  const {
    data: { session },
  } = await supabase.auth.getSession();
  if (!session?.access_token) throw new TeamAlertsError("Your session has expired. Sign in again.", 401);
  const res = await fetch(path, { ...init, headers: { Authorization: `Bearer ${session.access_token}`, "Content-Type": "application/json", ...(init.headers ?? {}) } });
  const body = (await res.json().catch(() => ({}))) as { error?: string; errors?: Partial<Record<keyof SettingsDraft, string>> } & T;
  if (!res.ok) throw new TeamAlertsError(body.error ?? `Request failed (${res.status}).`, res.status, body.errors ?? {});
  return body;
}

export const loadTeamAlerts = (sb: SessionSource) => call<TeamAlertsData>(sb, "/api/team-alerts");
export const saveTeamAlerts = (sb: SessionSource, draft: SettingsDraft) => call<{ settings: TeamAlertsData["settings"] }>(sb, "/api/team-alerts", { method: "PUT", body: JSON.stringify(draft) });
export const sendTeamAlertTest = (sb: SessionSource) => call<{ ok: true }>(sb, "/api/team-alerts/test", { method: "POST" });
