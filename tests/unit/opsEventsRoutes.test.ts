// Ops Metrics events written by the fulfillment routes (PGlite with the real
// fulfillment migrations; EasyPost, Shopify and auth are fakes; invented TEST-
// orders only): an event is written with the session's employee after a
// successful action, none after a failed one, a failure to record never
// changes the response, retries do not duplicate, and the actor comes only
// from the session (never the request body).
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createTestBoxes, FIX } from "./helpers/fulfillmentDb";
import { applyAddressCheckMigration, markAddressChecked, TEST_ADDRESS } from "./helpers/addressCheckDb";
import { createBatchDb } from "./helpers/batchDb";

const SESSION_ACCOUNT = "a0000000-0000-4000-8000-0000000000aa";
const h = vi.hoisted(() => ({ db: null as unknown, liveAddress: null as Record<string, string | null> | null, buys: 0 }));

vi.mock("@/lib/fulfillmentOrder", async (orig) => ({
  ...(await orig<typeof import("@/lib/fulfillmentOrder")>()),
  fetchLiveShippingAddress: async () => h.liveAddress,
}));
vi.mock("@/lib/supabaseAdmin", () => ({
  get supabaseAdmin() {
    return h.db;
  },
}));
vi.mock("@/lib/apiAuth", () => ({ requireApiUserFromBearerToken: async () => ({ id: "00000000-0000-4000-8000-000000000001" }) }));
vi.mock("@/lib/access/api", () => {
  const user = { id: "00000000-0000-4000-8000-000000000001" };
  const access = {
    userId: user.id, accountId: "a0000000-0000-4000-8000-0000000000aa", status: "active", email: "packer1@example.test", firstName: "Test",
    lastName: "Packer", roles: [], fullName: "Test Packer", active: true, isAdmin: false, features: new Set<string>(["fulfillment.orders"]),
  };
  return { guardApi: async () => null, callerOf: () => ({ user, access }), userFromRequest: async () => user };
});
vi.mock("@/lib/easypost", async (orig) => ({
  requestRefundOutcome: async (id: string) =>
    (await orig<typeof import("@/lib/easypost")>()).requestRefundOutcome(id, async () => ({ id, refund_status: "submitted" })),
  buyEasyPostRate: async (shipmentId: string) => {
    h.buys += 1;
    return {
      id: shipmentId,
      tracking_code: `TEST-TRK-${h.buys}`,
      postage_label: { label_url: "https://example.invalid/label.pdf" },
      selected_rate: { carrier: "USPS", service: "Priority", rate: "9.10", currency: "USD" },
      rates: [{ rate: "9.10" }, { rate: "4.50" }, { rate: "7.00" }],
    };
  },
  refundEasyPostShipment: async () => ({}),
}));
vi.mock("@/lib/shopifyAdmin", async (orig) => ({
  ...(await orig<typeof import("@/lib/shopifyAdmin")>()),
  shopifyAdminGraphQL: async (query: string) =>
    query.includes("fulfillmentCreate")
      ? { fulfillmentCreate: { fulfillment: { id: "f1", status: "SUCCESS" }, userErrors: [] } }
      : { order: { fulfillmentOrders: { edges: [{ node: { id: "gid://shopify/FulfillmentOrder/1" } }] } } },
}));

import { POST as buyLabel } from "@/app/api/fulfillments/[orderId]/buy-label/route";
import { POST as printLabel } from "@/app/api/fulfillments/[orderId]/print-label/route";
import { POST as voidLabel } from "@/app/api/fulfillments/[orderId]/void-label/route";
import { POST as markFulfilled } from "@/app/api/fulfillments/[orderId]/mark-fulfilled/route";
import { POST as pick } from "@/app/api/fulfillments/[orderId]/pick/route";
import { cleanOpsMeta, recordOpsEvent } from "@/lib/opsEvents";

let pg: PGlite;
let boxes: Record<number, string>;
const req = (body: unknown) =>
  new Request("http://test.local/api", { method: "POST", headers: { Authorization: "Bearer t", "Content-Type": "application/json" }, body: JSON.stringify(body) });
const ctx = (orderId: string) => ({ params: Promise.resolve({ orderId }) });
const events = async (type?: string) =>
  (await pg.query<{ event_type: string; subject_id: string; actor_id: string | null; meta: Record<string, unknown> | null }>(
    `select event_type, subject_id, actor_id, meta from ops_events where ($1::text is null or event_type = $1) order by recorded_at, event_type`,
    [type ?? null],
  )).rows;

beforeEach(async () => {
  const created = await createBatchDb();
  pg = created.pg;
  h.db = created.client;
  h.buys = 0;
  await applyAddressCheckMigration(pg);
  await markAddressChecked(pg, ["TEST-1", "TEST-U"]);
  h.liveAddress = { ...TEST_ADDRESS };
  boxes = await createTestBoxes(pg, [901, 902]);
  // ops_events as the routes see it (same unique dedupe key; append-only).
  await pg.exec(`
    create table ops_events (id uuid primary key default gen_random_uuid(), event_type text not null, subject_type text not null,
      subject_id text not null, actor_id uuid, occurred_at timestamptz not null default now(), source text not null default 'live',
      meta jsonb, dedupe_key text not null unique, recorded_at timestamptz not null default clock_timestamp());
    create function ops_no_change() returns trigger language plpgsql as $$ begin raise exception 'ops_events is append-only'; end $$;
    create trigger ops_no_change before update or delete on ops_events for each row execute function ops_no_change();
    insert into variant_component_map (lineitem_name, business, components) values
      ('[TEST] Gum', 'botaniqals', '[{"product_id":"${FIX.gum}","qty_per_unit":1}]');
    insert into product_packaging_rules (product_id, points, min_package_id) values ('${FIX.gum}', 1, null);
  `);
  for (const [id, name, items] of [
    ["TEST-1", "[TEST] #1", [{ name: "[TEST] Gum", quantity: 3 }]],
    ["TEST-U", "[TEST] #U", [{ name: "[TEST] Unmapped Thing", quantity: 1 }]],
  ] as const) {
    const payload = { orderId: id, name, createdAt: "2026-12-01T15:00:00Z", customerName: "Invented Customer", itemCount: 1, totalProductWeightOz: 3, totalPrice: 12, currencyCode: "USD", lineItems: items };
    await pg.query(`insert into fulfillment_orders_cache (shopify_order_id, payload, source) values ($1, $2, 'test')`, [id, JSON.stringify(payload)]);
  }
  await pg.query(`update fulfillment_orders_cache_state set last_refreshed_at = now(), last_attempt_at = now() + interval '1 hour'`);
});

describe("fulfillment routes record Ops Metrics events", () => {
  it("after a successful pick: order_picked (lines and units) and order_staged, credited to the session's employee", async () => {
    const r = await pick(req({ boxId: boxes[901], actorId: "b0000000-0000-4000-8000-0000000000bb" }), ctx("TEST-1"));
    expect(r.status).toBe(200);
    const ev = await events();
    expect(ev.map((e) => e.event_type).sort()).toEqual(["order_picked", "order_staged"]);
    expect(ev.every((e) => e.actor_id === SESSION_ACCOUNT)).toBe(true);
    expect(ev.find((e) => e.event_type === "order_picked")!.meta).toEqual({ lines: 1, units: 3 });
  });

  it("no event after a failed action", async () => {
    const u = await pick(req({ boxId: boxes[901] }), ctx("TEST-U"));
    expect(u.status).toBe(409);
    const early = await buyLabel(req({ easypostShipmentId: "shp_test", rateId: "rate_test" }), ctx("TEST-1")); // not picked yet
    expect(early.status).toBe(409);
    expect(await events()).toEqual([]);
  });

  it("label bought: carrier, service, cost, cheapest offered and the popup's package details; actor never from the body", async () => {
    await pick(req({ boxId: boxes[901] }), ctx("TEST-1"));
    const r = await buyLabel(
      req({
        easypostShipmentId: "shp_test",
        rateId: "rate_test",
        actorId: "b0000000-0000-4000-8000-0000000000bb",
        opsMeta: { suggestedPackage: "Test Mailer", chosenPackage: "Test Small", tareOz: 3, parcelWeightOz: 6.5, cheapestRate: 1, customerEmail: "pat@example.test" },
      }),
      ctx("TEST-1"),
    );
    expect(r.status).toBe(200);
    const [label] = await events("label_generated");
    expect(label.actor_id).toBe(SESSION_ACCOUNT);
    expect(label.meta).toMatchObject({
      carrier: "USPS", service: "Priority", label_cost: 9.1, cheapest_rate: 4.5, replacement: false,
      suggested_package: "Test Mailer", chosen_package: "Test Small", tare_oz: 3, parcel_weight_oz: 6.5,
    });
    expect(JSON.stringify(label.meta)).not.toContain("@");
  });

  it("print retries do not duplicate; void and Mark Fulfilled are recorded", async () => {
    await pick(req({ boxId: boxes[901] }), ctx("TEST-1"));
    const bought = await (await buyLabel(req({ easypostShipmentId: "shp_test", rateId: "rate_test" }), ctx("TEST-1"))).json();
    expect((await printLabel(req({ logId: bought.logId }), ctx("TEST-1"))).status).toBe(200);
    expect((await printLabel(req({ logId: bought.logId }), ctx("TEST-1"))).status).toBe(200);
    expect(await events("label_printed")).toHaveLength(1);
    expect((await markFulfilled(req({}), ctx("TEST-1"))).status).toBe(200);
    expect((await markFulfilled(req({}), ctx("TEST-1"))).status).toBe(400); // already fulfilled: refused, no second event
    const shipped = await events("order_shipped");
    expect(shipped).toHaveLength(1);
    expect(shipped[0]).toMatchObject({ actor_id: SESSION_ACCOUNT, meta: { carrier: "USPS", service: "Priority" } });
    expect((await voidLabel(req({}), ctx("TEST-1"))).status).toBe(200);
    expect((await events("label_voided"))[0]).toMatchObject({ actor_id: SESSION_ACCOUNT, meta: { label_id: bought.logId } });
  });

  it("a failure to record never changes the response", async () => {
    await pick(req({ boxId: boxes[901] }), ctx("TEST-1"));
    const bought = await (await buyLabel(req({ easypostShipmentId: "shp_test", rateId: "rate_test" }), ctx("TEST-1"))).json();
    await pg.exec(`drop table ops_events cascade`);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const r = await printLabel(req({ logId: bought.logId }), ctx("TEST-1"));
      expect(r.status).toBe(200);
      expect(await r.json()).toEqual({ ok: true, status: "label_printed" });
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0][0])).toMatch(/^\[ops-events\] label_printed not recorded/);
    } finally {
      warn.mockRestore();
    }
  });
});

describe("recordOpsEvent", () => {
  it("never throws, times out after about a second, and keeps only allowed, non-personal meta", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const throwing = { from: () => ({ upsert: () => { throw new Error("boom"); } }) };
      expect(await recordOpsEvent({ type: "order_shipped", subjectType: "order", subjectId: "X", actorId: null, dedupeKey: "k" }, throwing as never)).toBe(false);
      const hanging = { from: () => ({ upsert: () => new Promise(() => undefined) }) };
      const t0 = Date.now();
      expect(await recordOpsEvent({ type: "order_shipped", subjectType: "order", subjectId: "X", actorId: null, dedupeKey: "k" }, hanging as never, 50)).toBe(false);
      expect(Date.now() - t0).toBeLessThan(1000);
      expect(await recordOpsEvent({ type: "order_shipped", subjectType: "order", subjectId: "X", actorId: null, dedupeKey: "k" }, null)).toBe(false);
    } finally {
      warn.mockRestore();
    }
    expect(cleanOpsMeta({ carrier: "USPS", email: "x", chosen_package: "pat@example.test", units: 3, lines: Number.NaN }, false)).toEqual({ carrier: "USPS", units: 3 });
    expect(cleanOpsMeta({}, true)).toEqual({ system: true });
    expect(cleanOpsMeta(undefined, false)).toBeNull();
  });
});
