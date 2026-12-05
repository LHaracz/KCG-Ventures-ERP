/**
 * Server-side (service role) inputs for the Alerts badge's expiry count. Read-
 * only. Uses ingredient_lot_current (the one lot view) and finished batches,
 * then expiryItems() from expiry.ts: the same rule as the Alerts page Expiry
 * section, so they always agree.
 */
import { EXPIRY_WARNING_DAYS } from "@/lib/expiryConfig";
import { expiryItems, type ExpiryBatch, type ExpiryLot } from "@/lib/expiry";

/* eslint-disable @typescript-eslint/no-explicit-any -- Supabase client */
type Db = any;

/** The last date that still counts (today + the warning window), as YYYY-MM-DD. */
export function expiryCutoff(today: string, windowDays = EXPIRY_WARNING_DAYS): string {
  const [y, m, d] = today.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d) + windowDays * 86_400_000);
  return t.toISOString().slice(0, 10);
}

/** The same two queries the Alerts page runs (browser or server client). */
export async function loadExpiryInputs(db: Db, today: string, parts: { lots: boolean; batches: boolean }): Promise<{ lots: ExpiryLot[]; batches: ExpiryBatch[] }> {
  const cutoff = expiryCutoff(today);
  const [lotsRes, batchesRes] = await Promise.all([
    parts.lots
      ? db
          .from("ingredient_lot_current")
          .select("lot_id, internal_lot_id, supplier_lot_number, material_name, expiration_date, status")
          .eq("status", "active")
          .not("expiration_date", "is", null)
          .lte("expiration_date", cutoff)
      : Promise.resolve({ data: [], error: null }),
    parts.batches
      ? db
          .from("finished_goods_batches")
          .select("id, batch_code, expiration_date, remaining_qty, products(name)")
          .gt("remaining_qty", 0)
          .not("expiration_date", "is", null)
          .lte("expiration_date", cutoff)
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (lotsRes.error) throw new Error(`Could not read ingredient lots: ${lotsRes.error.message}`);
  if (batchesRes.error) throw new Error(`Could not read batches: ${batchesRes.error.message}`);
  return {
    lots: (lotsRes.data ?? []) as ExpiryLot[],
    batches: ((batchesRes.data ?? []) as Array<{ id: string; batch_code: string; expiration_date: string | null; remaining_qty: number; products?: { name: string } | null }>).map(
      (b) => ({ id: b.id, batch_code: b.batch_code, expiration_date: b.expiration_date, remaining_qty: Number(b.remaining_qty), product_name: b.products?.name ?? null }),
    ),
  };
}

export async function expiryCountFromDb(db: Db, today: string, parts: { lots: boolean; batches: boolean }): Promise<number> {
  const { lots, batches } = await loadExpiryInputs(db, today, parts);
  return expiryItems(lots, batches, today).length;
}
