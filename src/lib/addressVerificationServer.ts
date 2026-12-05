/**
 * Server-side gate for label purchases: the order's shipping address must
 * have been checked on Google Maps, and the address checked must still be
 * the live Shopify address (same fingerprint). The page disables Generate
 * Label too, but this is the check that counts.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchLiveShippingAddress } from "@/lib/fulfillmentOrder";
import { ADDRESS_NOT_CHECKED_MESSAGE, addressHash } from "@/lib/addressCheck";

export type AddressGateResult = { ok: true } | { ok: false; status: number; code: string; error: string };

export async function checkAddressVerifiedForPurchase(
  admin: Pick<SupabaseClient, "from">,
  orderId: string,
): Promise<AddressGateResult> {
  const { data, error } = await admin
    .from("order_status")
    .select("address_verified_at, address_verified_hash")
    .eq("shopify_order_id", orderId)
    .maybeSingle();
  if (error) return { ok: false, status: 500, code: "address_check_unavailable", error: `Could not read the address check: ${error.message}` };
  const row = data as { address_verified_at: string | null; address_verified_hash: string | null } | null;
  if (!row?.address_verified_at || !row.address_verified_hash) {
    return { ok: false, status: 409, code: "address_not_checked", error: ADDRESS_NOT_CHECKED_MESSAGE };
  }
  const live = await fetchLiveShippingAddress(orderId);
  if (!live) return { ok: false, status: 400, code: "no_address", error: "This order has no shipping address." };
  if (addressHash(live) !== row.address_verified_hash) {
    return { ok: false, status: 409, code: "address_not_checked", error: ADDRESS_NOT_CHECKED_MESSAGE };
  }
  return { ok: true };
}
