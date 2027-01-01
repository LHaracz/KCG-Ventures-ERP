"use client";

/** Browser calls for the activity log (admins only; the routes re-check). */
import { apiFetch } from "@/lib/access/clientFetch";
import type { ActivityRow, HistoryKind } from "./pure";

export type ActivityPageResult = { rows: ActivityRow[]; total: number; page: number; pageSize: number; people: Array<{ id: string; name: string }>; all_rows: number; oldest: string | null };

export function fetchActivity(params: Record<string, string | number | null | undefined>) {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== null && v !== undefined && v !== "") sp.set(k, String(v));
  return apiFetch<ActivityPageResult>(`/api/activity-log?${sp.toString()}`);
}
export const fetchHistory = (kind: HistoryKind, id: string) =>
  apiFetch<{ rows: ActivityRow[] }>(`/api/activity-log/history?kind=${encodeURIComponent(kind)}&id=${encodeURIComponent(id)}`);
