/**
 * Team alert emails (pure): subjects and the X-ERP-Alert header, the flag
 * type (never the typed reason), the hourly cap, the instant flagged-order
 * email and the daily digest. No I/O. No customer data ever goes in: only
 * order numbers, flag types, product and ingredient names, quantities, dates
 * and employee first names.
 */
import { AUTO_OUT_OF_STOCK_REASON } from "@/lib/flagReasons";
import { formatNyDateTime, nyToday } from "@/lib/nyTime";
import type { ExpiryItem } from "@/lib/expiry";
import type { ReorderRow } from "@/lib/poTracking";

export const ALERT_HEADER = "X-ERP-Alert";
export type AlertType = "flagged" | "digest" | "test";

/** At most this many instant flagged-order emails per rolling hour. */
export const FLAGGED_HOURLY_CAP = 5;
export const HOUR_MS = 60 * 60 * 1000;
/** The notify route only acts on a flag set this recently. */
export const FLAG_NOTIFY_WINDOW_MS = 10 * 60 * 1000;
/** Test emails: at most one per minute. */
export const TEST_EMAIL_INTERVAL_MS = 60 * 1000;

export type FlagType = "Out of stock" | "Manual flag";
/** The automatic out-of-stock reason is "Out of stock"; anything else is a manual flag. The typed text is never shown. */
export const flagType = (reason: string | null | undefined): FlagType => ((reason ?? "").trim() === AUTO_OUT_OF_STOCK_REASON ? "Out of stock" : "Manual flag");

/** One email per flag event: the order number and the moment it was flagged. */
export const flagSubjectKey = (orderNumber: string, flaggedAt: string) => `${orderNumber}@${new Date(flaggedAt).toISOString()}`.slice(0, 120);

/** Whether another instant email fits under the cap, given the times of those sent. */
export function underHourlyCap(sentAtMs: readonly number[], now: number, cap = FLAGGED_HOURLY_CAP): boolean {
  return sentAtMs.filter((t) => t > now - HOUR_MS && t <= now).length < cap;
}

export const withinNotifyWindow = (flaggedAt: string | null | undefined, now: number) => {
  if (!flaggedAt) return false;
  const t = new Date(flaggedAt).getTime();
  return Number.isFinite(t) && t <= now + 60_000 && now - t <= FLAG_NOTIFY_WINDOW_MS;
};

export const testEmailAllowed = (lastTestAtMs: number | null, now: number) => lastTestAtMs == null || now - lastTestAtMs >= TEST_EMAIL_INTERVAL_MS;

export const orderLabel = (orderNumber: string) => (orderNumber.startsWith("#") ? orderNumber : `#${orderNumber}`);

export function subjectFor(type: "flagged", orderNumber: string): string;
export function subjectFor(type: "digest", itemCount: number): string;
export function subjectFor(type: "test"): string;
export function subjectFor(type: AlertType, arg?: string | number): string {
  if (type === "flagged") return `[ERP] Flagged order ${orderLabel(String(arg))}`;
  if (type === "digest") return `[ERP] Daily digest, ${arg} ${arg === 1 ? "item" : "items"}`;
  return "[ERP] Test email";
}

export type AlertEmail = { subject: string; text: string; html: string; headers: Record<string, string>; type: AlertType };

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const joinUrl = (base: string | null, path: string) => (base ? `${base.replace(/\/+$/, "")}${path}` : null);

/** The site address for links: ERP_BASE_URL, else Vercel's production domain, else the request's origin. */
export function baseUrlFrom(env: Record<string, string | undefined>, requestOrigin?: string | null): string | null {
  const explicit = env.ERP_BASE_URL?.trim();
  if (explicit) return explicit.replace(/\/+$/, "");
  const vercel = env.VERCEL_PROJECT_PRODUCTION_URL?.trim();
  if (vercel) return `https://${vercel.replace(/^https?:\/\//, "").replace(/\/+$/, "")}`;
  return requestOrigin ? requestOrigin.replace(/\/+$/, "") : null;
}

function wrapHtml(title: string, body: string, footer: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title></head>
<body style="margin:0;padding:16px;background:#ffffff;color:#18181b;font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5">
<main role="main" style="max-width:640px">
<h1 style="font-size:18px;margin:0 0 12px">${esc(title)}</h1>
${body}
<p style="margin-top:20px;font-size:12px;color:#52525b">${esc(footer)}</p>
</main></body></html>`;
}
const FOOTER = "Sent by the KCG Ventures ERP team alerts. Change them in Notification Settings.";

export type FlaggedEmailInput = {
  orderNumber: string;
  orderId: string;
  reason: string | null;
  flaggedByFirstName: string | null;
  flaggedAt: string;
  baseUrl: string | null;
};

/** The instant email: order number, flag type, who (first name), when (New York) and a link. Never the typed reason. */
export function buildFlaggedEmail(i: FlaggedEmailInput): AlertEmail {
  const type = flagType(i.reason);
  const when = `${formatNyDateTime(i.flaggedAt)} (New York)`;
  const link = joinUrl(i.baseUrl, `/fulfillments/${encodeURIComponent(i.orderId)}`);
  const order = orderLabel(i.orderNumber);
  const rows: Array<[string, string]> = [
    ["Order", order],
    ["Flag", type],
    ...(i.flaggedByFirstName ? ([["Flagged by", i.flaggedByFirstName]] as Array<[string, string]>) : []),
    ["When", when],
  ];
  const subject = subjectFor("flagged", i.orderNumber);
  const text = [`Order ${order} was flagged.`, "", ...rows.map(([k, v]) => `${k}: ${v}`), "", link ? `Open the order: ${link}` : "Open the order in the ERP (Fulfillments)."].join("\n") + `\n\n${FOOTER}\n`;
  const html = wrapHtml(
    `Order ${order} was flagged`,
    `<table role="presentation" style="border-collapse:collapse">${rows
      .map(([k, v]) => `<tr><th scope="row" style="text-align:left;padding:2px 12px 2px 0;font-weight:bold">${esc(k)}</th><td style="padding:2px 0">${esc(v)}</td></tr>`)
      .join("")}</table>
${link ? `<p style="margin-top:12px"><a href="${esc(link)}" style="color:#047857;font-weight:bold">Open order ${esc(order)} in the ERP</a></p>` : ""}`,
    FOOTER,
  );
  return { subject, text, html, headers: { [ALERT_HEADER]: "flagged" }, type: "flagged" };
}

export function buildTestEmail(baseUrl: string | null, now: Date = new Date()): AlertEmail {
  const link = joinUrl(baseUrl, "/settings/notifications");
  const subject = subjectFor("test");
  const text = `This is a test of the ERP team alert emails, sent ${formatNyDateTime(now)} (New York). If you got it, alerts will reach this address.\n${link ? `\nSettings: ${link}\n` : ""}\n${FOOTER}\n`;
  const html = wrapHtml(
    "Test email",
    `<p><strong>This is a test.</strong> It was sent ${esc(formatNyDateTime(now))} (New York). If you got it, team alerts will reach this address.</p>${link ? `<p><a href="${esc(link)}" style="color:#047857">Notification Settings</a></p>` : ""}`,
    FOOTER,
  );
  return { subject, text, html, headers: { [ALERT_HEADER]: "test" }, type: "test" };
}

// --- Daily digest -------------------------------------------------------------------------

export type DigestReorder = ReorderRow & { preferredSupplier: string | null };
export type DigestOrder = { orderId: string; orderNumber: string; placedAt: string };
export type DigestFlagged = DigestOrder & { reason: string | null; flaggedAt: string | null };
export type DigestSections = { reorder: boolean; expiry: boolean; aging: boolean; flagged: boolean };
export type DigestInput = {
  reorder: DigestReorder[];
  expiry: ExpiryItem[];
  pastTarget: DigestOrder[];
  flagged: DigestFlagged[];
  sections: DigestSections;
  /** Item keys the previous digest reported (null: no previous digest, nothing is "New"). */
  previousKeys: ReadonlySet<string> | null;
  now: Date;
  baseUrl: string | null;
};
export type Digest = AlertEmail & { dateKey: string; itemKeys: string[]; counts: Record<string, number>; total: number };

const qty = (n: number | null) => (n == null ? "unknown" : n.toLocaleString("en-US", { maximumFractionDigits: 3 }));
/** "5 hours" / "3 days". */
export function ageLabel(fromIso: string | null, now: Date): string {
  if (!fromIso) return "unknown";
  const h = Math.max(0, (now.getTime() - new Date(fromIso).getTime()) / HOUR_MS);
  if (h < 48) {
    const n = Math.floor(h);
    return `${n} ${n === 1 ? "hour" : "hours"}`;
  }
  const d = Math.floor(h / 24);
  return `${d} days`;
}

export const digestKeys = {
  reorder: (r: Pick<DigestReorder, "id">) => `reorder:${r.id}`,
  expiry: (e: ExpiryItem) => (e.kind === "lot" ? `lot:${e.lot.lot_id}:${e.band}` : `batch:${e.batch.id}:${e.band}`),
  late: (o: DigestOrder) => `late:${o.orderId}`,
  flagged: (o: DigestFlagged) => `flag:${o.orderId}:${o.flaggedAt ?? ""}`,
};

type Row = { key: string; cells: string[]; link: string | null };
type Section = { title: string; head: string[]; rows: Row[] };

/** The digest email, or null when there is nothing to report. One per New York day (dateKey). */
export function buildDigest(i: DigestInput): Digest | null {
  const today = nyToday(i.now);
  const link = (p: string) => joinUrl(i.baseUrl, p);
  const sections: Section[] = [];
  if (i.sections.reorder && i.reorder.length)
    sections.push({
      title: "Reorder needed",
      head: ["Item", "On hand", "Par", "On order", "Short by", "Preferred supplier"],
      rows: i.reorder.map((r) => ({
        key: digestKeys.reorder(r),
        cells: [r.name, `${qty(r.onHand)} ${r.unit ?? ""}`.trim(), qty(r.par), qty(r.onOrder ?? 0), `${qty(r.shortBy)} ${r.unit ?? ""}`.trim(), r.preferredSupplier ?? "None set"],
        link: link("/notifications"),
      })),
    });
  if (i.sections.expiry) {
    const row = (e: ExpiryItem): Row => ({
      key: digestKeys.expiry(e),
      cells:
        e.kind === "lot"
          ? ["Ingredient lot", `${e.lot.material_name ?? "Ingredient"} (${e.lot.internal_lot_id})`, e.date, e.band === "expired" ? `${-e.daysLeft} days ago` : `in ${e.daysLeft} days`]
          : ["Batch", `${e.batch.product_name ?? "Product"} (${e.batch.batch_code}), ${qty(e.batch.remaining_qty)} left`, e.date, e.band === "expired" ? `${-e.daysLeft} days ago` : `in ${e.daysLeft} days`],
      link: link("/notifications"),
    });
    const expired = i.expiry.filter((e) => e.band === "expired");
    const expiring = i.expiry.filter((e) => e.band === "expiring");
    if (expired.length) sections.push({ title: "Expired", head: ["Kind", "What", "Expiration", "When"], rows: expired.map(row) });
    if (expiring.length) sections.push({ title: "Expiring within 90 days", head: ["Kind", "What", "Expiration", "When"], rows: expiring.map(row) });
  }
  if (i.sections.aging && i.pastTarget.length)
    sections.push({
      title: "Orders past the on-time target",
      head: ["Order", "Age"],
      rows: i.pastTarget.map((o) => ({ key: digestKeys.late(o), cells: [orderLabel(o.orderNumber), ageLabel(o.placedAt, i.now)], link: link(`/fulfillments/${encodeURIComponent(o.orderId)}`) })),
    });
  if (i.sections.flagged && i.flagged.length)
    sections.push({
      title: "Flagged orders still open",
      head: ["Order", "Flag", "Flagged for"],
      rows: i.flagged.map((o) => ({ key: digestKeys.flagged(o), cells: [orderLabel(o.orderNumber), flagType(o.reason), ageLabel(o.flaggedAt, i.now)], link: link(`/fulfillments/${encodeURIComponent(o.orderId)}`) })),
    });

  const total = sections.reduce((n, s) => n + s.rows.length, 0);
  if (total === 0) return null;
  const isNew = (k: string) => !!i.previousKeys && !i.previousKeys.has(k);
  const counts = Object.fromEntries(sections.map((s) => [s.title, s.rows.length]));
  const newCount = sections.reduce((n, s) => n + s.rows.filter((r) => isNew(r.key)).length, 0);
  const summary = sections.map((s) => `${s.title}: ${s.rows.length}`);
  const subject = subjectFor("digest", total);
  const title = `Daily digest for ${today}`;

  const text = [
    title,
    "",
    ...summary,
    ...(i.previousKeys ? [`New since the last digest: ${newCount}`] : []),
    "",
    ...sections.flatMap((s) => [`${s.title} (${s.rows.length})`, ...s.rows.map((r) => `- ${isNew(r.key) ? "[New] " : ""}${r.cells.join(" | ")}`), ""]),
    link("/notifications") ? `Open Alerts: ${link("/notifications")}` : "Open Alerts in the ERP.",
    "",
    FOOTER,
  ].join("\n");

  const newBadge = `<span style="display:inline-block;padding:0 6px;border-radius:4px;background:#065f46;color:#ffffff;font-size:11px;font-weight:bold">New</span> `;
  const html = wrapHtml(
    title,
    `<ul style="padding-left:18px;margin:0 0 12px">${summary.map((s) => `<li>${esc(s)}</li>`).join("")}${i.previousKeys ? `<li>New since the last digest: ${newCount}</li>` : ""}</ul>
${sections
  .map(
    (s) => `<h2 style="font-size:15px;margin:16px 0 6px">${esc(s.title)} (${s.rows.length})</h2>
<table style="border-collapse:collapse;width:100%;font-size:13px"><thead><tr>${s.head.map((h) => `<th scope="col" style="text-align:left;border-bottom:1px solid #a1a1aa;padding:4px 8px 4px 0">${esc(h)}</th>`).join("")}</tr></thead><tbody>${s.rows
      .map(
        (r) =>
          `<tr>${r.cells
            .map((c, idx) => `<td style="border-bottom:1px solid #e4e4e7;padding:4px 8px 4px 0">${idx === 0 && isNew(r.key) ? newBadge : ""}${idx === 0 && r.link ? `<a href="${esc(r.link)}" style="color:#047857">${esc(c)}</a>` : esc(c)}</td>`)
            .join("")}</tr>`,
      )
      .join("")}</tbody></table>`,
  )
  .join("\n")}
${link("/notifications") ? `<p style="margin-top:16px"><a href="${esc(link("/notifications")!)}" style="color:#047857;font-weight:bold">Open Alerts in the ERP</a></p>` : ""}`,
    FOOTER,
  );
  return { subject, text, html, headers: { [ALERT_HEADER]: "digest" }, type: "digest", dateKey: today, itemKeys: sections.flatMap((s) => s.rows.map((r) => r.key)), counts, total };
}

// --- Settings ---------------------------------------------------------------------------

export type SettingsDraft = { recipient_email: string; enabled: boolean; send_flagged: boolean; send_reorder: boolean; send_expiry: boolean; send_aging: boolean };
export const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
export const RECIPIENT_HELP = "Use a shared address such as a Google Group so adding people is managed in Google.";

/** Field errors for the settings (same rules as the database). */
export function validateSettings(d: SettingsDraft): Partial<Record<keyof SettingsDraft, string>> {
  const errors: Partial<Record<keyof SettingsDraft, string>> = {};
  const email = d.recipient_email.trim();
  if (email && (email.length > 254 || !EMAIL_RE.test(email))) errors.recipient_email = "Enter a valid email address.";
  else if (d.enabled && !email) errors.recipient_email = "Add the recipient address before turning team alerts on.";
  return errors;
}

/** Settings from a request body (unknown fields ignored, booleans coerced strictly). */
export function settingsFromBody(body: unknown): SettingsDraft {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  return {
    recipient_email: typeof b.recipient_email === "string" ? b.recipient_email : "",
    enabled: b.enabled === true,
    send_flagged: b.send_flagged === true,
    send_reorder: b.send_reorder === true,
    send_expiry: b.send_expiry === true,
    send_aging: b.send_aging === true,
  };
}
