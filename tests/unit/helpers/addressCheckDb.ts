/**
 * Applies order_maps_address_check.sql to a fulfillment test database (the
 * picking/batch PGlite helpers), and marks orders' addresses as checked on
 * Google Maps for the label purchase tests. Invented data only.
 */
import type { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import path from "node:path";
import { addressHash, type AddressFields } from "@/lib/addressCheck";

const root = path.resolve(__dirname, "../../..");

export const TEST_ADDRESS = {
  name: "Invented Customer",
  address1: "100 Example Street",
  address2: null,
  city: "Testville",
  province: "DE",
  zip: "19700",
  country: "US",
  phone: null,
};

/** The fulfillment helpers have no employee/access schema; the migration only checks the two functions exist. */
export async function applyAddressCheckMigration(pg: PGlite) {
  const exists = async (sig: string) =>
    (await pg.query<{ ok: boolean }>(`select to_regprocedure($1) is not null as ok`, [sig])).rows[0].ok;
  if (!(await exists("public.is_active_employee()"))) {
    await pg.exec(`create function public.is_active_employee() returns boolean language sql as $$ select true $$;`);
  }
  if (!(await exists("public.has_feature(text)"))) {
    await pg.exec(`create function public.has_feature(k text) returns boolean language sql as $$ select true $$;`);
  }
  await pg.exec(readFileSync(path.join(root, "supabase-migrations", "order_maps_address_check.sql"), "utf8"));
}

/** Records a Google Maps check for each order, for the given address (default: TEST_ADDRESS). */
export async function markAddressChecked(pg: PGlite, orderIds: string[], address: AddressFields = TEST_ADDRESS) {
  for (const id of orderIds) {
    await pg.query(
      `insert into order_status (shopify_order_id, status, address_verified_at, address_verified_hash)
       values ($1, 'preparing_shipment', now(), $2)
       on conflict (shopify_order_id) do update
         set address_verified_at = excluded.address_verified_at, address_verified_hash = excluded.address_verified_hash`,
      [id, addressHash(address)],
    );
  }
}
