/**
 * Expiration helpers, pure. Dates are "YYYY-MM-DD" calendar dates in New
 * York. The batch default mirrors the database trigger in
 * lot_expiry_traceability.sql (production date + the product's
 * shelf_life_days). The Expiry section on the Alerts page and the
 * Alerts badge both use expiryItems(), so they always agree.
 */
import { EXPIRY_WARNING_DAYS } from "@/lib/expiryConfig";

const DAY_MS = 86_400_000;
const ymd = (d: string) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(d ?? "");
  return m ? { y: Number(m[1]), mo: Number(m[2]), d: Number(m[3]) } : null;
};
const pad = (n: number) => String(n).padStart(2, "0");

/** Production date + shelf_life_days (plain day math), like the database trigger. Null without a positive shelf life. */
export function defaultBatchExpiry(productionDate: string | null | undefined, shelfLifeDays: number | null | undefined): string | null {
  const p = ymd(productionDate ?? "");
  if (!p || shelfLifeDays == null || !Number.isInteger(shelfLifeDays) || shelfLifeDays <= 0) return null;
  const d = new Date(Date.UTC(p.y, p.mo - 1, p.d) + shelfLifeDays * DAY_MS);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

/** Whole days from today to the date (negative = past). */
export function daysLeft(date: string, today: string): number | null {
  const a = ymd(date);
  const b = ymd(today);
  if (!a || !b) return null;
  return Math.round((Date.UTC(a.y, a.mo - 1, a.d) - Date.UTC(b.y, b.mo - 1, b.d)) / DAY_MS);
}

export type ExpiryBand = "expired" | "expiring";

/** Expired = before today; Expiring = today through the warning window. */
export function expiryBand(date: string | null | undefined, today: string, windowDays = EXPIRY_WARNING_DAYS): ExpiryBand | null {
  if (!date) return null;
  const left = daysLeft(date, today);
  if (left == null) return null;
  if (left < 0) return "expired";
  if (left <= windowDays) return "expiring";
  return null;
}

export const isPastDate = (date: string | null | undefined, today: string) => !!date && (daysLeft(date, today) ?? 0) < 0;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "Exp Mar 2027". */
export function expLabel(date: string | null | undefined): string | null {
  const p = ymd(date ?? "");
  return p ? `Exp ${MONTHS[p.mo - 1]} ${p.y}` : null;
}

/** "Expired" / "2 days left" / "Expires today". */
export function daysLeftLabel(left: number): string {
  if (left < 0) return left === -1 ? "Expired 1 day ago" : `Expired ${-left} days ago`;
  if (left === 0) return "Expires today";
  return left === 1 ? "1 day left" : `${left} days left`;
}

export type ExpiryLot = {
  lot_id: string;
  internal_lot_id: string;
  supplier_lot_number: string | null;
  material_name: string | null;
  expiration_date: string | null;
  status: string;
};
export type ExpiryBatch = {
  id: string;
  batch_code: string;
  product_name: string | null;
  expiration_date: string | null;
  remaining_qty: number;
};
export type ExpiryItem =
  | { kind: "lot"; band: ExpiryBand; daysLeft: number; date: string; lot: ExpiryLot }
  | { kind: "batch"; band: ExpiryBand; daysLeft: number; date: string; batch: ExpiryBatch };

/** Active lots and batches with stock left that are expired or expiring, soonest first. */
export function expiryItems(lots: ExpiryLot[], batches: ExpiryBatch[], today: string, windowDays = EXPIRY_WARNING_DAYS): ExpiryItem[] {
  const out: ExpiryItem[] = [];
  for (const lot of lots) {
    if (lot.status !== "active" || !lot.expiration_date) continue;
    const band = expiryBand(lot.expiration_date, today, windowDays);
    if (band) out.push({ kind: "lot", band, daysLeft: daysLeft(lot.expiration_date, today)!, date: lot.expiration_date, lot });
  }
  for (const batch of batches) {
    if (!(Number(batch.remaining_qty) > 0) || !batch.expiration_date) continue;
    const band = expiryBand(batch.expiration_date, today, windowDays);
    if (band) out.push({ kind: "batch", band, daysLeft: daysLeft(batch.expiration_date, today)!, date: batch.expiration_date, batch });
  }
  return out.sort((a, b) => a.daysLeft - b.daysLeft);
}

export const expiryCounts = (items: ExpiryItem[]) => ({
  expired: items.filter((i) => i.band === "expired").length,
  expiring: items.filter((i) => i.band === "expiring").length,
});
