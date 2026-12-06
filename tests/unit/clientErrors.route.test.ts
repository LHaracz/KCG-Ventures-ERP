// /api/client-errors: signed in only (401), exactly { code, path, message }
// under 1 KB (400 otherwise), sanitized single log line, 5 per minute per
// user (429), stores nothing, 204 with no body and no-store. Invented data.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => ({ userId: "u1" as string | null }));
vi.mock("@/lib/access/api", () => ({
  guardApi: async () => (env.userId ? null : new Response(JSON.stringify({ error: "Not signed in" }), { status: 401 })),
  callerOf: () => ({ user: { id: env.userId }, access: {} }),
}));

import { POST, resetClientErrorLimits } from "@/app/api/client-errors/route";

const req = (body: unknown) => new Request("https://erp.test/api/client-errors", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) });
const ok = { code: "AB12CD34", path: "/orders", message: "Something broke" };
let log: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  env.userId = "u1";
  resetClientErrorLimits();
  log = vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  log.mockRestore();
  vi.useRealTimers();
});

describe("POST /api/client-errors", () => {
  it("refuses anonymous callers with 401 and logs nothing", async () => {
    env.userId = null;
    expect((await POST(req(ok))).status).toBe(401);
    expect(log).not.toHaveBeenCalled();
  });

  it("returns 204, no body, no-store, and writes exactly one log line", async () => {
    const res = await POST(req(ok));
    expect(res.status).toBe(204);
    expect(await res.text()).toBe("");
    expect(res.headers.get("cache-control")).toContain("no-store");
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0]).toEqual(["client-error code=AB12CD34 path=/orders message=Something broke"]);
  });

  it("rejects invalid bodies and anything over 1 KB with 400", async () => {
    for (const bad of ["not json", [], { ...ok, extra: "x" }, { ...ok, code: "short" }, { ...ok, path: "/orders?x=1" }, { code: ok.code, path: ok.path }, { ...ok, message: "m".repeat(201) }]) {
      expect((await POST(req(bad))).status).toBe(400);
    }
    expect((await POST(req(JSON.stringify({ ...ok, pad: "x".repeat(1100) })))).status).toBe(400);
    expect(log).not.toHaveBeenCalled();
  });

  it("removes emails, long numbers, newlines and query strings before logging; never logs who it was", async () => {
    await POST(req({ code: "ZZ99YY88", path: "/fulfillments/123456789", message: "Failed for pat@example.test on 4111222233334444 at /x?token=abc\nsecond line" }));
    const line = String(log.mock.calls[0][0]);
    expect(line).not.toMatch(/@|123456789|4111|token=|\n|u1/);
    expect(line).toBe("client-error code=ZZ99YY88 path=/fulfillments/[n] message=Failed for [email] on [n] at /x second line");
  });

  it("allows 5 per minute per user, then 429; another user and the next minute are fine", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-05T15:00:00Z"));
    for (let i = 0; i < 5; i++) expect((await POST(req(ok))).status).toBe(204);
    expect((await POST(req(ok))).status).toBe(429);
    env.userId = "u2";
    expect((await POST(req(ok))).status).toBe(204);
    env.userId = "u1";
    vi.setSystemTime(new Date("2026-12-05T15:01:01Z"));
    expect((await POST(req(ok))).status).toBe(204);
    expect(log).toHaveBeenCalledTimes(7);
  });

  it("has a global ceiling across users", async () => {
    let last = 0;
    for (let i = 0; i < 61; i++) {
      env.userId = `user-${i}`;
      last = (await POST(req(ok))).status;
    }
    expect(last).toBe(429);
  });

  it("stores nothing (no database or storage module is used)", async () => {
    const src = await import("node:fs").then((fs) => fs.readFileSync("src/app/api/client-errors/route.ts", "utf8"));
    expect(src).not.toMatch(/supabase|from\(|insert|localStorage|writeFile/i);
  });
});
