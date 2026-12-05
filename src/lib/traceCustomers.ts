/**
 * Lot Traceability customer details, read live from Shopify for just the
 * traced orders (name, email, ship-to city / province / country). Nothing is
 * stored, cached or logged. Batches of 50 order names per query; on a
 * THROTTLED answer it waits as Shopify indicates and retries once, then gives
 * up on that batch (those orders come back "unavailable").
 */
import { normalizeOrderName, type TraceCustomer } from "@/lib/lotTrace";
import type { ShopifyGraphQLRawResult } from "@/lib/shopifyAdmin";

export const MAX_ORDER_NAMES = 500;
export const NAMES_PER_QUERY = 50;

type OrderNode = {
  name: string;
  email: string | null;
  customer: { firstName: string | null; lastName: string | null; email: string | null } | null;
  shippingAddress: { city: string | null; provinceCode: string | null; countryCodeV2: string | null } | null;
};
type OrdersData = { orders: { nodes: OrderNode[] } };
export type GraphqlFn = (query: string, variables: Record<string, unknown>) => Promise<ShopifyGraphQLRawResult<OrdersData>>;

/** Only the fields the report shows. */
export const ORDERS_BY_NAME_QUERY = `query TraceCustomers($first: Int!, $q: String!) {
  orders(first: $first, query: $q) {
    nodes {
      name
      email
      customer { firstName lastName email }
      shippingAddress { city provinceCode countryCodeV2 }
    }
  }
}`;

/** A safe order name for the search syntax (letters, digits, "#", "-", "_", "."). */
export const SAFE_ORDER_NAME = /^#?[A-Za-z0-9._-]{1,40}$/;

export const searchFor = (names: string[]) => names.map((n) => `name:"#${normalizeOrderName(n)}"`).join(" OR ");

const sleepFor = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function throttleWaitMs(r: ShopifyGraphQLRawResult<unknown>): number {
  const cost = r.extensions?.cost;
  const need = cost?.requestedQueryCost ?? 0;
  const have = cost?.throttleStatus?.currentlyAvailable ?? 0;
  const rate = cost?.throttleStatus?.restoreRate ?? 0;
  if (rate > 0 && need > have) return Math.min(10_000, Math.ceil(((need - have) / rate) * 1000));
  return 1000;
}
const throttled = (r: ShopifyGraphQLRawResult<unknown>) => !!r.errors?.some((e) => e.extensions?.code === "THROTTLED" || /throttled/i.test(e.message));

export async function fetchTraceCustomers(
  orderNames: string[],
  gql: GraphqlFn,
  sleep: (ms: number) => Promise<void> = sleepFor,
): Promise<Record<string, TraceCustomer>> {
  const names = [...new Set(orderNames.map((n) => normalizeOrderName(n)).filter((n): n is string => !!n))];
  const out: Record<string, TraceCustomer> = {};
  for (let i = 0; i < names.length; i += NAMES_PER_QUERY) {
    const batch = names.slice(i, i + NAMES_PER_QUERY);
    let result: ShopifyGraphQLRawResult<OrdersData> | null = null;
    try {
      result = await gql(ORDERS_BY_NAME_QUERY, { first: NAMES_PER_QUERY, q: searchFor(batch) });
      if (throttled(result)) {
        await sleep(throttleWaitMs(result));
        result = await gql(ORDERS_BY_NAME_QUERY, { first: NAMES_PER_QUERY, q: searchFor(batch) });
      }
    } catch {
      result = null;
    }
    if (!result || result.errors?.length || !result.data) {
      for (const n of batch) out[n] = { state: "unavailable" };
      continue;
    }
    const byName = new Map<string, OrderNode>();
    for (const node of result.data.orders?.nodes ?? []) {
      const key = normalizeOrderName(node.name);
      if (key) byName.set(key, node);
    }
    for (const n of batch) {
      const node = byName.get(n);
      out[n] = node
        ? {
            state: "found",
            name: [node.customer?.firstName, node.customer?.lastName].filter(Boolean).join(" ") || null,
            email: node.email ?? node.customer?.email ?? null,
            city: node.shippingAddress?.city ?? null,
            province: node.shippingAddress?.provinceCode ?? null,
            country: node.shippingAddress?.countryCodeV2 ?? null,
          }
        : { state: "not_found" };
    }
    // Stay inside the rate limit before the next batch.
    if (i + NAMES_PER_QUERY < names.length) {
      const cost = result.extensions?.cost;
      if ((cost?.throttleStatus?.currentlyAvailable ?? Infinity) < (cost?.requestedQueryCost ?? 0)) await sleep(throttleWaitMs(result));
    }
  }
  return out;
}
