// @vitest-environment jsdom
// The calendar sync request after a save never changes the save: the growth
// and retail helpers return the same result whether the sync request fails,
// throws or never answers; reads (GET) and PDF/preview calls never ask; the
// request is a no-body POST with keepalive (invented data).
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ syncMode: "ok" as "ok" | "reject" | "hang" | "throw", calls: [] as Array<{ url: string; init: RequestInit | undefined }> }));
vi.mock("@/lib/supabaseClient", () => ({ supabase: { auth: { getSession: async () => ({ data: { session: { access_token: "t-user" } } }) } } }));

import { growthCall } from "@/lib/growth/client";
import { createInvoiceApi, fetchInvoice, previewPdfBlob } from "@/lib/retail/client";
import { CALENDAR_SYNC_PATH, growthPathSyncs, requestCalendarSync, retailPathSyncs } from "@/lib/google/calendarRequest";

const SAVED = { id: "inv-1", invoice_number: "INV-1001" };
beforeEach(() => {
  h.calls = [];
  h.syncMode = "ok";
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
    h.calls.push({ url, init });
    if (url === CALENDAR_SYNC_PATH) {
      if (h.syncMode === "throw") throw new Error("network down");
      if (h.syncMode === "reject") return Promise.reject(new Error("network down"));
      if (h.syncMode === "hang") return new Promise(() => {});
      return Promise.resolve(new Response(null, { status: 204 }));
    }
    if (url.includes("/preview")) return Promise.resolve(new Response(new Blob(["%PDF"]), { status: 200 }));
    return Promise.resolve(new Response(JSON.stringify(SAVED), { status: 200, headers: { "content-type": "application/json" } }));
  });
});
const syncCalls = async () => {
  await new Promise((r) => setTimeout(r, 0));
  return h.calls.filter((c) => c.url === CALENDAR_SYNC_PATH);
};

describe("after a save", () => {
  for (const mode of ["ok", "reject", "hang", "throw"] as const) {
    it(`sync request ${mode}: the save's result is unchanged`, async () => {
      h.syncMode = mode;
      await expect(createInvoiceApi({ order_number: "1001" })).resolves.toEqual(SAVED);
      await expect(growthCall("/api/growth/launches/l1/tasks/t1", { status: "done" })).resolves.toEqual(SAVED);
      expect((await syncCalls()).length).toBe(2);
    });
  }
  it("a no-body POST with keepalive and the user's token", async () => {
    requestCalendarSync();
    const [c] = await syncCalls();
    expect(c.init).toMatchObject({ method: "POST", keepalive: true, headers: { Authorization: "Bearer t-user" } });
    expect(c.init?.body).toBeUndefined();
  });
  it("reads, previews and unrelated saves never ask", async () => {
    await fetchInvoice("inv-1");
    await growthCall("/api/growth/launches");
    await previewPdfBlob({}, null);
    await growthCall("/api/growth/marketing/assets/a1/thumbnail", {});
    expect(await syncCalls()).toEqual([]);
    expect(growthPathSyncs("/api/growth/prospecting/leads/d1")).toBe(true);
    expect(retailPathSyncs("/api/retail/invoices/i1/pdf")).toBe(false);
    expect(retailPathSyncs("/api/retail/retailers")).toBe(false);
  });
  it("a failed save never asks", async () => {
    vi.stubGlobal("fetch", (url: string) => {
      h.calls.push({ url, init: undefined });
      return Promise.resolve(new Response(JSON.stringify({ error: "Nope" }), { status: 400 }));
    });
    await expect(createInvoiceApi({})).rejects.toThrow("Nope");
    expect(await syncCalls()).toEqual([]);
  });
});
