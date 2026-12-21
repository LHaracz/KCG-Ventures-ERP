/**
 * The reason written on an automatic out-of-stock flag. The database sets the
 * same text (sync_out_of_stock_flags in finished_goods_batches.sql) and the batch
 * plan uses this constant (src/lib/batchPlan.ts).
 */
export const AUTO_OUT_OF_STOCK_REASON = "Item(s) out of stock";
