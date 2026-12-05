import { NextResponse } from "next/server";
import { requireApiUserFromBearerToken } from "@/lib/apiAuth";
import { shopifyAdminGraphQL, weightToOz, toOrderGid } from "@/lib/shopifyAdmin";
import { normalizeShippingAddress, type CanonicalAddress } from "@/lib/fulfillmentOrder";
import { guardApi } from "@/lib/access/api";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import type { AddressVerification } from "@/lib/addressCheck";

type OrderQueryResponse = {
  order: {
    id: string;
    name: string;
    createdAt: string;
    email: string | null;
    phone: string | null;
    customer: {
      firstName: string | null;
      lastName: string | null;
      email: string | null;
      phone: string | null;
    } | null;
    shippingAddress: {
      firstName: string | null;
      lastName: string | null;
      address1: string | null;
      address2: string | null;
      city: string | null;
      province: string | null;
      provinceCode: string | null;
      zip: string | null;
      country: string | null;
      countryCodeV2: string | null;
      phone: string | null;
    } | null;
    shippingLine: { title: string | null } | null;
    lineItems: {
      edges: Array<{
        node: {
          name: string;
          title: string;
          sku: string | null;
          quantity: number;
          weight: { value: number; unit: string } | null;
        };
      }>;
    };
  } | null;
};

const ORDER_QUERY = `
  query FulfillmentOrderDetail($id: ID!) {
    order(id: $id) {
      id
      name
      createdAt
      email
      phone
      customer {
        firstName
        lastName
        email
        phone
      }
      shippingAddress {
        firstName
        lastName
        address1
        address2
        city
        province
        provinceCode
        zip
        country
        countryCodeV2
        phone
      }
      shippingLine {
        title
      }
      lineItems(first: 100) {
        edges {
          node {
            name
            title
            sku
            quantity
            weight {
              value
              unit
            }
          }
        }
      }
    }
  }
`;

export type FulfillmentOrderDetail = {
  orderId: string;
  name: string;
  createdAt: string;
  customerName: string;
  customerEmail: string | null;
  customerPhone: string | null;
  shippingAddress: CanonicalAddress | null;
  shippingMethodTitle: string | null;
  lineItems: Array<{
    // Shopify's combined "product title + variant title" string — the same
    // field src/lib/salesImport.ts stores as lineitem_name, and therefore
    // the exact-match key the client resolves through variant_component_map
    // (see src/lib/salesAttribution.ts). Not the same as `title`.
    name: string;
    title: string;
    sku: string | null;
    quantity: number;
    unitWeightOz: number;
    extendedWeightOz: number;
  }>;
  totalProductWeightOz: number;
};

// The order's Google Maps address check, with the checker's first name.
// Never fails the order load: null when it can't be read.
async function loadAddressVerification(orderId: string): Promise<AddressVerification | null> {
  if (!supabaseAdmin) return null;
  try {
    const { data, error } = await supabaseAdmin
      .from("order_status")
      .select("address_verified_at, address_verified_by, address_verified_hash")
      .eq("shopify_order_id", orderId)
      .maybeSingle();
    if (error || !data?.address_verified_at) return null;
    let firstName: string | null = null;
    if (data.address_verified_by) {
      const who = await supabaseAdmin
        .from("employee_accounts")
        .select("first_name")
        .eq("user_id", data.address_verified_by)
        .maybeSingle();
      firstName = (who.data?.first_name as string | null | undefined) ?? null;
    }
    return { verifiedAt: data.address_verified_at, verifiedByFirstName: firstName, hash: data.address_verified_hash ?? null };
  } catch {
    return null;
  }
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ orderId: string }> },
) {
  const denied = await guardApi(request);
  if (denied) return denied;
  try {
    await requireApiUserFromBearerToken(request);
    const { orderId } = await params;
    if (!orderId?.trim()) {
      return NextResponse.json({ error: "Missing orderId." }, { status: 400 });
    }

    const data = await shopifyAdminGraphQL<OrderQueryResponse>(ORDER_QUERY, {
      id: toOrderGid(orderId.trim()),
    });

    if (!data.order) {
      return NextResponse.json({ error: "Order not found." }, { status: 404 });
    }

    const order = data.order;
    const lineItems = order.lineItems.edges.map((e) => e.node);
    const detail: FulfillmentOrderDetail = {
      orderId,
      name: order.name,
      createdAt: order.createdAt,
      customerName: order.customer
        ? [order.customer.firstName, order.customer.lastName].filter(Boolean).join(" ") ||
          "Guest"
        : "Guest",
      customerEmail: order.customer?.email ?? order.email ?? null,
      customerPhone: order.customer?.phone ?? order.phone ?? null,
      shippingAddress: normalizeShippingAddress(order.shippingAddress),
      shippingMethodTitle: order.shippingLine?.title ?? null,
      lineItems: lineItems.map((li) => {
        const unitWeightOz = weightToOz(li.weight);
        return {
          name: li.name,
          title: li.title,
          sku: li.sku,
          quantity: li.quantity,
          unitWeightOz,
          extendedWeightOz: unitWeightOz * (li.quantity || 0),
        };
      }),
      totalProductWeightOz: lineItems.reduce(
        (sum, li) => sum + weightToOz(li.weight) * (li.quantity || 0),
        0,
      ),
    };

    return NextResponse.json({ ok: true, order: detail, addressVerification: await loadAddressVerification(orderId) });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unexpected server error.";
    const status =
      message === "Unauthorized." || message.includes("bearer token") ? 401 : 500;
    return NextResponse.json({ error: message }, { status });
  }
}
