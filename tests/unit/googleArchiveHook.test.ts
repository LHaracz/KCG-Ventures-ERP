// @vitest-environment node
// The Drive archive hook never changes or blocks a document action: the
// invoice and line sheet PDF downloads return the same file whether the
// archive fails, throws or never finishes; inline viewing never archives;
// and scheduleArchive returns at once (invented data).
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ archiveMode: "ok" as "ok" | "throw" | "reject" | "hang", archived: [] as string[], downloaded: [] as string[] }));
const PDF = Buffer.from("%PDF-1.3\nBT (Invoice) Tj ET\n%%EOF", "latin1");
vi.mock("@/lib/access/api", () => ({ guardApi: async () => null, callerOf: () => ({ user: { id: "u" }, access: { fullName: "Test Person" } }) }));
vi.mock("@/lib/retail/routeHelpers", async (orig) => ({ ...(await orig<typeof import("@/lib/retail/routeHelpers")>()), retailDb: () => ({}) }));
vi.mock("@/lib/retail/service", async (orig) => ({
  ...(await orig<typeof import("@/lib/retail/service")>()),
  getInvoice: async (_db: unknown, id: string) => ({ id, invoice_number: "INV-1001", order_number: "1001", retailer_snapshot: { name: "Corner Shop" } }),
  markDownloaded: async (_db: unknown, id: string) => void h.downloaded.push(id),
}));
vi.mock("@/lib/retail/renderInvoicePdf", async (orig) => ({ ...(await orig<typeof import("@/lib/retail/renderInvoicePdf")>()), renderInvoicePdf: async () => PDF }));
vi.mock("@/lib/google/archive", async (orig) => {
  const real = await orig<typeof import("@/lib/google/archive")>();
  const fake = (id: string) => {
    h.archived.push(id);
    if (h.archiveMode === "throw") throw new Error("Drive down");
    if (h.archiveMode === "reject") return Promise.reject(new Error("Drive down"));
    if (h.archiveMode === "hang") return new Promise<never>(() => {});
    return Promise.resolve("uploaded" as const);
  };
  return { ...real, archiveInvoice: (_db: unknown, inv: { id: string }) => fake(inv.id) };
});

import { GET as invoicePdf } from "@/app/api/retail/invoices/[invoiceId]/pdf/route";
import { scheduleArchive } from "@/lib/google/archive";

const get = (q = "") => invoicePdf(new Request(`https://erp.example.test/api/retail/invoices/inv-1/pdf${q}`), { params: Promise.resolve({ invoiceId: "inv-1" }) });

beforeEach(() => {
  h.archived = [];
  h.downloaded = [];
  h.archiveMode = "ok";
});

describe("the download is unchanged by the archive", () => {
  for (const mode of ["ok", "throw", "reject", "hang"] as const) {
    it(`archive ${mode}: same file, same headers, marked downloaded`, async () => {
      h.archiveMode = mode;
      const res = await Promise.race([get(), new Promise<never>((_, rej) => setTimeout(() => rej(new Error("blocked")), 1000))]);
      expect(res.status).toBe(200);
      expect(Buffer.from(await res.arrayBuffer()).equals(PDF)).toBe(true);
      expect(res.headers.get("content-type")).toBe("application/pdf");
      expect(h.downloaded).toEqual(["inv-1"]);
      await new Promise((r) => setTimeout(r, 0));
      expect(h.archived).toEqual(["inv-1"]);
    });
  }
  it("viewing inline never archives", async () => {
    const res = await get("?disposition=inline");
    expect(res.status).toBe(200);
    await new Promise((r) => setTimeout(r, 0));
    expect(h.archived).toEqual([]);
  });
  it("scheduleArchive returns at once and swallows failures", () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => scheduleArchive(() => new Promise(() => {}))).not.toThrow();
    expect(() => scheduleArchive(() => Promise.reject(new Error("x")))).not.toThrow();
    expect(() => scheduleArchive(() => { throw new Error("sync"); })).not.toThrow();
    err.mockRestore();
  });
});
