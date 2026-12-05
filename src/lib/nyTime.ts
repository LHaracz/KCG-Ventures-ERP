/** Date/time display in America/New_York, used by the picking/shipping screens. */
export const NY_TIME_ZONE = "America/New_York";

function toDate(v: string | Date | null | undefined): Date | null {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** e.g. "11/2/2026" */
export function formatNyDate(v: string | Date | null | undefined): string {
  const d = toDate(v);
  return d ? d.toLocaleDateString("en-US", { timeZone: NY_TIME_ZONE }) : "";
}

/** e.g. "8:47 PM" */
export function formatNyTime(v: string | Date | null | undefined): string {
  const d = toDate(v);
  return d ? d.toLocaleTimeString("en-US", { timeZone: NY_TIME_ZONE, hour: "numeric", minute: "2-digit" }) : "";
}

/** e.g. "11/2/2026, 8:47 PM" */
export function formatNyDateTime(v: string | Date | null | undefined): string {
  const d = toDate(v);
  return d
    ? d.toLocaleString("en-US", { timeZone: NY_TIME_ZONE, month: "numeric", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" })
    : "";
}

/** Today's date in New York, as YYYY-MM-DD. */
export function nyToday(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: NY_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/** Noon New York time on a YYYY-MM-DD date, as an ISO string with the right offset (EST or EDT). */
export function nyNoonIso(date: string): string {
  const probe = new Date(`${date}T17:00:00Z`);
  const name =
    new Intl.DateTimeFormat("en-US", { timeZone: NY_TIME_ZONE, timeZoneName: "shortOffset" }).formatToParts(probe).find((p) => p.type === "timeZoneName")?.value ??
    "GMT-5";
  const m = name.match(/GMT([+-])(\d{1,2})(?::(\d{2}))?/);
  const offset = m ? `${m[1]}${m[2].padStart(2, "0")}:${m[3] ?? "00"}` : "-05:00";
  return `${date}T12:00:00${offset}`;
}
