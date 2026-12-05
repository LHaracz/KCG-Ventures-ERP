// /api/trace/customers with Shopify and Supabase mocked: fulfillment feature
// only (403 otherwise, 401 anonymous), only order names from the caller's own
// trace, batches of 50, only the listed fields, partial and total failure,
// a THROTTLED retry, nothing written or logged. Invented data only.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NAMES_PER_QUERY, fetchTraceCustomers, searchFor } from "@/lib/traceCustomers";

const h = vi.hoisted(() => ({
  users: {} as Record<string, string>,
  accessRows: {} as Record<string, unknown>,
  traceOrders: [] as Array<{ order_name: string }>,
  traceError: null as null | { message: string; code?: string },
  gqlCalls: [] as Array<{ q: string; first: number }>,
  gql: null as null | ((q: string) => unknown),
  writes: [] as string[],
}));
vi.mock("@/lib/supabaseAdmin", () => ({
  supabaseAdmin: {
    auth: { getUser: async (token: string) => (h.users[token] ? { data: { user: { id: h.users[token] } }, error: null } : { data: { user: null }, error: { message: "bad" } }) },
    rpc: async (fn: string, args: Record<string, unknown>) => ({ data: fn === "access_for_user" ? h.accessRows[String(args.p_user)] ?? null : null, error: null }),
    from: (t: string) => {
      const c: Record<string, unknown> = {};
      for (const m of ["insert", "update", "upsert", "delete"]) c[m] = () => (h.writes.push(`${m}:${t}`), c);
      return c;
    },
  },
}));
vi.mock("@/lib/supabaseServer", () => ({ createServerSupabase: async () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }) }));
vi.mock("@/lib/procurement/routeHelpers", () => ({
  userDb: async () => ({
    rpc: async () => (h.traceError ? { data: null, error: h.traceError } : { data: { kind: "lot", orders: h.traceOrders }, error: null }),
    from: () => {
      throw new Error("no table reads");
    },
  }),
}));
vi.mock("@/lib/shopifyAdmin", () => ({
  shopifyAdminGraphQLRaw: async (_q: string, v: { q: string; first: number }) => {
    h.gqlCalls.push({ q: v.q, first: v.first });
    return h.gql!(v.q);
  },
}));

import { POST } from "@/app/api/trace/customers/route";

const row = (features: string[]) => ({ account_id: "acc", status: "active", first_name: "Test", last_name: "Person", email: "test.person@example.test", is_admin: false, roles: [], features });
const req = (token: string | null, body: unknown) =>
  new Request("http://localhost/api/trace/customers", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
const LOT = "11111111-1111-4111-8111-111111111111";
const node = (n: string) => ({
  name: `#${n}`,
  email: `buyer${n}@example.test`,
  customer: { firstName: "Test", lastName: `Buyer ${n}`, email: `other${n}@example.test`, phone: "555-0100" },
  shippingAddress: { city: "Testville", provinceCode: "DE", countryCodeV2: "US", address1: "1 Test St" },
});
const answer = (q: string) => ({ data: { orders: { nodes: [...q.matchAll(/#(\d+)/g)].map((m) => node(m[1])) } } });
let errorSpy: ReturnType<typeof vi.spyOn>;
let logSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  h.users = { ful: "u-ful", logs: "u-logs" };
  h.accessRows = { "u-ful": row(["fulfillment.orders", "compliance.logs"]), "u-logs": row(["compliance.logs"]) };
  h.traceOrders = [{ order_name: "#1001" }, { order_name: "#1002" }];
  h.traceError = null;
  h.gqlCalls = [];
  h.gql = answer;
  h.writes = [];
  errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  errorSpy.mockRestore();
  logSpy.mockRestore();
});

describe("access and validation", () => {
  it("anonymous 401; without the fulfillment feature 403; no Shopify call", async () => {
    expect((await POST(req(null, { kind: "lot", id: LOT, orderNames: ["#1001"] }))).status).toBe(401);
    expect((await POST(req("logs", { kind: "lot", id: LOT, orderNames: ["#1001"] }))).status).toBe(403);
    expect(h.gqlCalls).toEqual([]);
  });
  it("rejects order names that are not in the caller's trace, and bad input", async () => {
    const r = await POST(req("ful", { kind: "lot", id: LOT, orderNames: ["#1001", "#9999"] }));
    expect(r.status).toBe(400);
    expect((await POST(req("ful", { kind: "lot", id: "nope", orderNames: [] }))).status).toBe(400);
    expect((await POST(req("ful", { kind: "lot", id: LOT, orderNames: ['#1" OR name:*'] }))).status).toBe(400);
    h.traceError = { message: "no", code: "42501" };
    expect((await POST(req("ful", { kind: "lot", id: LOT, orderNames: ["#1001"] }))).status).toBe(403);
    expect(h.gqlCalls).toEqual([]);
  });
});

describe("lookup", () => {
  it("returns only the listed fields keyed by order name, no-store, nothing written or logged", async () => {
    const r = await POST(req("ful", { kind: "lot", id: LOT, orderNames: ["#1001", "1002"] }));
    expect(r.headers.get("cache-control")).toContain("no-store");
    const body = await r.json();
    expect(body).toEqual({
      ok: true,
      customers: {
        "1001": { state: "found", name: "Test Buyer 1001", email: "buyer1001@example.test", city: "Testville", province: "DE", country: "US" },
        "1002": { state: "found", name: "Test Buyer 1002", email: "buyer1002@example.test", city: "Testville", province: "DE", country: "US" },
      },
    });
    expect(JSON.stringify(body)).not.toMatch(/555-0100|1 Test St/);
    expect(h.gqlCalls).toEqual([{ q: 'name:"#1001" OR name:"#1002"', first: NAMES_PER_QUERY }]);
    expect(h.writes).toEqual([]);
    expect(errorSpy).not.toHaveBeenCalled();
    expect(logSpy).not.toHaveBeenCalled();
  });

  it("batches 50 names per query; a failed batch is unavailable, the others still load; missing orders are not found", async () => {
    const names = Array.from({ length: 120 }, (_, i) => `#${2000 + i}`);
    h.traceOrders = names.map((n) => ({ order_name: n }));
    let call = 0;
    h.gql = (q) => {
      call += 1;
      if (call === 2) throw new Error("network");
      // 2119 is missing from Shopify.
      return { data: { orders: { nodes: answer(q).data.orders.nodes.filter((n) => n.name !== "#2119") } } };
    };
    const body = await (await POST(req("ful", { kind: "lot", id: LOT, orderNames: names }))).json();
    expect(h.gqlCalls.map((c) => c.q.split(" OR ").length)).toEqual([50, 50, 20]);
    expect(body.customers["2000"].state).toBe("found");
    expect(body.customers["2050"]).toEqual({ state: "unavailable" });
    expect(body.customers["2119"]).toEqual({ state: "not_found" });
  });

  it("Shopify down entirely: every order unavailable, still 200", async () => {
    h.gql = () => {
      throw new Error("down");
    };
    const r = await POST(req("ful", { kind: "lot", id: LOT, orderNames: ["#1001"] }));
    expect(r.status).toBe(200);
    expect((await r.json()).customers).toEqual({ "1001": { state: "unavailable" } });
  });
});

describe("throttling", () => {
  it("waits as Shopify indicates and retries once, then gives up on that batch", async () => {
    const sleeps: number[] = [];
    const throttledOnce = vi
      .fn()
      .mockResolvedValueOnce({ errors: [{ message: "Throttled", extensions: { code: "THROTTLED" } }], extensions: { cost: { requestedQueryCost: 102, throttleStatus: { currentlyAvailable: 2, restoreRate: 50 } } } })
      .mockResolvedValueOnce(answer('name:"#1001"'));
    const ok = await fetchTraceCustomers(["#1001"], throttledOnce, async (ms) => void sleeps.push(ms));
    expect(sleeps).toEqual([2000]);
    expect(ok["1001"].state).toBe("found");
    const always = vi.fn().mockResolvedValue({ errors: [{ message: "Throttled", extensions: { code: "THROTTLED" } }] });
    const gaveUp = await fetchTraceCustomers(["#1001"], always, async () => {});
    expect(always).toHaveBeenCalledTimes(2);
    expect(gaveUp["1001"]).toEqual({ state: "unavailable" });
    expect(searchFor(["1001", "#A-2"])).toBe('name:"#1001" OR name:"#A-2"');
  });
});
