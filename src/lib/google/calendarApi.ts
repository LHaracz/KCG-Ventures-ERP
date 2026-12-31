/**
 * Google Calendar API (server): the app-created calendar and its events.
 * Retries rate limits (429, and 403 rateLimitExceeded / userRateLimitExceeded)
 * and 5xx with backoff; every other error is thrown as CalendarHttpError.
 */
import { gfetch } from "./api";

const API = "https://www.googleapis.com/calendar/v3";
export const CALENDAR_MAX_ATTEMPTS = 4;

let sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
/** Tests: no real waiting. */
export function setCalendarSleepForTests(fn: ((ms: number) => Promise<void>) | null) {
  sleep = fn ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
}

export class CalendarHttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly reason: string | null = null,
  ) {
    super(message);
    this.name = "CalendarHttpError";
  }
}
export const isGone = (e: unknown) => e instanceof CalendarHttpError && (e.status === 404 || e.status === 410);

const RATE_REASONS = new Set(["rateLimitExceeded", "userRateLimitExceeded"]);

async function call<T>(token: string, method: string, path: string, body?: unknown): Promise<T | null> {
  for (let attempt = 1; ; attempt++) {
    const res = await gfetch(`${API}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (res.ok) {
      if (res.status === 204) return null;
      const text = await res.text();
      return text ? (JSON.parse(text) as T) : null;
    }
    const j = (await res.json().catch(() => ({}))) as { error?: { errors?: Array<{ reason?: string }> } };
    const reason = j.error?.errors?.[0]?.reason ?? null;
    const retry = res.status === 429 || res.status >= 500 || (res.status === 403 && !!reason && RATE_REASONS.has(reason));
    if (!retry || attempt >= CALENDAR_MAX_ATTEMPTS) throw new CalendarHttpError(`Calendar answered ${res.status}${reason ? ` (${reason})` : ""}.`, res.status, reason);
    await sleep(1000 * 2 ** (attempt - 1));
  }
}

const enc = encodeURIComponent;
export type CalendarInfo = { id: string; summary: string };

/** The calendar, or null when it no longer exists (deleted by the user). */
export async function getCalendar(token: string, id: string): Promise<CalendarInfo | null> {
  try {
    return await call<CalendarInfo>(token, "GET", `/calendars/${enc(id)}`);
  } catch (e) {
    if (isGone(e)) return null;
    throw e;
  }
}
/** An app-created calendar with this name that the account owns, if Google lists one. */
export async function findCalendarByName(token: string, name: string): Promise<CalendarInfo | null> {
  try {
    const j = await call<{ items?: Array<{ id: string; summary?: string; accessRole?: string; deleted?: boolean }> }>(token, "GET", "/users/me/calendarList?minAccessRole=owner&maxResults=250");
    const hit = (j?.items ?? []).find((c) => c.summary === name && !c.deleted);
    return hit ? { id: hit.id, summary: hit.summary ?? name } : null;
  } catch {
    return null; // listing isn't essential: create a new one
  }
}
export async function createCalendar(token: string, name: string, timeZone: string): Promise<CalendarInfo> {
  const c = await call<CalendarInfo>(token, "POST", "/calendars", { summary: name, timeZone, description: "Key dates from KCG ERP. Managed by KCG ERP; changes made here are overwritten." });
  if (!c?.id) throw new CalendarHttpError("Calendar didn't return an id.", 500);
  return c;
}
export async function insertEvent(token: string, calendarId: string, body: unknown): Promise<string> {
  const e = await call<{ id: string }>(token, "POST", `/calendars/${enc(calendarId)}/events`, body);
  if (!e?.id) throw new CalendarHttpError("Calendar didn't return an event id.", 500);
  return e.id;
}
export async function updateEvent(token: string, calendarId: string, eventId: string, body: unknown): Promise<void> {
  await call(token, "PUT", `/calendars/${enc(calendarId)}/events/${enc(eventId)}`, body);
}
/** Deletes an event the ERP created; already gone (404/410) counts as done. */
export async function deleteEvent(token: string, calendarId: string, eventId: string): Promise<void> {
  try {
    await call(token, "DELETE", `/calendars/${enc(calendarId)}/events/${enc(eventId)}`);
  } catch (e) {
    if (!isGone(e)) throw e;
  }
}
