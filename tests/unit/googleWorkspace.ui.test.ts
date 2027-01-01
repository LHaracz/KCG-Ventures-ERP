// @vitest-environment jsdom
// Google Workspace in the browser (invented data, example.test addresses):
// admin-only visibility (sidebar, dashboard Admin card, search pages, tab
// title, direct URL), the connection card (status text, account, scopes,
// Connect / Reconnect / Disconnect, the "needs reconnect" and "not
// configured" banners, no secrets shown), the archive card (switches,
// counts, failures with Retry, Archive existing documents with a preview,
// confirmation and chunked progress), and the document chips.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

const env = vi.hoisted(() => ({ search: "", isAdmin: true, rpc: null as unknown, rpcError: null as unknown, link: null as string | null }));
const api = vi.hoisted(() => ({
  loadGoogleStatus: vi.fn(),
  disconnectGoogle: vi.fn(),
  saveArchiveToggles: vi.fn(),
  retryArchive: vi.fn(),
  backfillCount: vi.fn(),
  backfillNext: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(env.search), usePathname: () => "/google-workspace", useRouter: () => ({ replace: vi.fn(), push: vi.fn() }) }));
vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => createElement("a", { href, ...rest }, children) }));
vi.mock("@/components/access/AccessProvider", () => ({ useAccess: () => ({ me: { isAdmin: env.isAdmin }, has: () => true, hasAny: () => true, loading: false }) }));
const fakeSb = vi.hoisted(() => ({
  rpc: async () => ({ data: env.rpc, error: env.rpcError }),
  from: () => {
    const b: Record<string, unknown> = {};
    for (const m of ["select", "eq", "order"]) b[m] = () => b;
    b.limit = async () => ({ data: env.link ? [{ drive_web_link: env.link }] : [], error: null });
    return b;
  },
  auth: { getSession: async () => ({ data: { session: { access_token: "t" } } }) },
}));
vi.mock("@/components/InstantProvider", () => ({ useSupabase: () => ({ user: { id: "u" }, supabase: fakeSb, isLoading: false }) }));
vi.mock("@/lib/google/client", async (orig) => ({ ...(await orig<typeof import("@/lib/google/client")>()), ...api }));

import { GoogleWorkspacePage } from "@/components/google/GoogleWorkspacePage";
import { ArchiveChip } from "@/components/google/ArchiveChip";
import { CategoryCards } from "@/components/dashboard/CategoryCards";
import { allows, buildSidebar, FEATURE_KEYS, pageRule, apiRule } from "@/lib/access/catalog";
import { pageEntries } from "@/lib/globalSearch";
import { titleFromPath } from "@/lib/pageTitle";
import type { GoogleStatus } from "@/lib/google/client";
import { formatNyDateTime } from "@/lib/nyTime";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;
const flush = () => act(async () => new Promise((r) => setTimeout(r, 0)));
/** A fresh mount each time, so the page loads again. */
const render = async (el: React.ReactElement) => {
  act(() => root.unmount());
  root = createRoot(host);
  await act(async () => root.render(el));
  await flush();
  await flush();
};
const click = async (el: Element) => {
  await act(async () => (el as HTMLElement).click());
  await flush();
  await flush();
};
const button = (text: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === text)!;
const testid = (id: string) => host.querySelector(`[data-testid="${id}"]`);

const status = (over: Partial<GoogleStatus> = {}, conn: Record<string, unknown> = {}): GoogleStatus => ({
  configured: true,
  missing: [],
  redirectUri: "https://erp.example.test/api/google/callback",
  connection: {
    id: 1, account_email: "owner@example.test", granted_scopes: "https://www.googleapis.com/auth/drive.file", status: "connected", last_error: null, connected_by: "u", connected_at: "2026-12-30T15:00:00Z", updated_at: "2026-12-30T15:00:00Z",
    archive_purchase_orders: true, archive_invoices: false, archive_line_sheets: false, ...conn,
  } as GoogleStatus["connection"],
  archive: { counts: { uploaded: 4, pending: 1, failed: 1 }, lastUploadAt: "2026-12-30T20:15:00Z", failures: [{ id: "f1", doc_type: "invoice", doc_number: "INV-1001", version: 2, attempts: 3, last_error: "Drive answered 500." } as never] },
  ...over,
});

beforeEach(() => {
  env.search = "";
  env.isAdmin = true;
  env.rpc = null;
  env.rpcError = null;
  env.link = null;
  api.loadGoogleStatus.mockReset().mockResolvedValue(status());
  api.disconnectGoogle.mockReset().mockResolvedValue({ ok: true });
  api.saveArchiveToggles.mockReset().mockImplementation(async (_sb, t) => t);
  api.retryArchive.mockReset().mockResolvedValue({ tried: 1, uploaded: 1, failed: 0 });
  api.backfillCount.mockReset().mockResolvedValue({ byType: { purchase_order: 23, invoice: 0, line_sheet: 0 }, total: 23 });
  api.backfillNext.mockReset();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

describe("admin-only visibility", () => {
  const staff = { active: true, isAdmin: false, features: new Set(FEATURE_KEYS) };
  const admin = { active: true, isAdmin: true, features: new Set<string>() };
  it("sidebar (last in Admin), search pages, tab title, direct URL and every route: admins only", () => {
    const adminGroup = buildSidebar(admin).groups.find((g) => g.key === "admin")!;
    expect(adminGroup.items.at(-2)).toMatchObject({ href: "/google-workspace", label: "Google Workspace", icon: "Cloud" }); // Activity Log is last
    expect(buildSidebar(staff).groups.some((g) => g.items.some((i) => i.href === "/google-workspace"))).toBe(false);
    expect(pageEntries(admin).some((p) => p.href === "/google-workspace")).toBe(true);
    expect(pageEntries(staff).some((p) => p.href === "/google-workspace")).toBe(false);
    expect(titleFromPath("/google-workspace", buildSidebar(admin))).toBe("Google Workspace");
    expect(pageRule("/google-workspace")).toEqual({ kind: "admin" });
    expect(allows(pageRule("/google-workspace"), staff, true)).toBe(false);
    for (const r of ["connect", "callback", "disconnect", "status", "archive/settings", "archive/retry", "archive/backfill"]) expect(apiRule(`/api/google/${r}`)).toEqual({ kind: "admin" });
    expect(apiRule("/api/cron/drive-retry")).toEqual({ kind: "system" });
  });
  it("the dashboard Admin card lists it only for admins", async () => {
    await render(createElement(CategoryCards, { groups: buildSidebar(admin).groups }));
    await click(host.querySelector("#dash-card-admin")!);
    expect(host.querySelector('a[href="/google-workspace"]')?.textContent).toContain("Google Workspace");
    await render(createElement(CategoryCards, { groups: buildSidebar(staff).groups }));
    expect(host.querySelector('a[href="/google-workspace"]')).toBeNull();
  });
});

describe("connection card", () => {
  it("shows the status as text, the account and scopes, and never a secret", async () => {
    await render(createElement(GoogleWorkspacePage));
    expect(testid("connection-status")!.textContent).toBe("Connected");
    expect(testid("account-email")!.textContent).toBe("owner@example.test");
    expect(host.textContent).toContain("https://www.googleapis.com/auth/drive.file");
    expect(host.textContent).not.toMatch(/token|secret/i);
    expect(host.querySelector('a[href="/api/google/connect"]')!.textContent).toBe("Reconnect");
  });
  it("Connect when disconnected; Disconnect asks first", async () => {
    api.loadGoogleStatus.mockResolvedValue(status({}, { status: "disconnected", account_email: null, granted_scopes: null, connected_at: null }));
    await render(createElement(GoogleWorkspacePage));
    expect(testid("connection-status")!.textContent).toBe("Not connected");
    expect(testid("connect")!.textContent).toBe("Connect Google");
    expect(button("Disconnect")).toBeUndefined();
    api.loadGoogleStatus.mockResolvedValue(status());
    await render(createElement(GoogleWorkspacePage));
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    await click(button("Disconnect"));
    expect(api.disconnectGoogle).not.toHaveBeenCalled();
    await click(button("Disconnect"));
    expect(confirm.mock.calls[1][0]).toContain("Files already in Drive stay there.");
    expect(api.disconnectGoogle).toHaveBeenCalledTimes(1);
  });
  it("banners for 'needs reconnect' and 'not configured'", async () => {
    api.loadGoogleStatus.mockResolvedValue(status({}, { status: "needs_reconnect", last_error: "Google no longer accepts the saved grant. Reconnect." }));
    await render(createElement(GoogleWorkspacePage));
    expect(testid("needs-reconnect")!.textContent).toContain("Reconnect to resume archiving");
    expect(testid("connect")!.textContent).toBe("Reconnect");
    api.loadGoogleStatus.mockResolvedValue(status({ configured: false, missing: ["GOOGLE_CLIENT_ID", "GOOGLE_TOKEN_ENCRYPTION_KEY"] }, { status: "disconnected" }));
    await render(createElement(GoogleWorkspacePage));
    expect(testid("not-configured")!.textContent).toBe("Not configured: set GOOGLE_CLIENT_ID, GOOGLE_TOKEN_ENCRYPTION_KEY in Vercel, then redeploy.");
    expect(testid("connect")).toBeNull();
  });
  it("explains the result of the sign-in", async () => {
    env.search = "google=bad_state";
    await render(createElement(GoogleWorkspacePage));
    expect(testid("google-result")!.textContent).toContain("couldn't be verified");
  });
});

describe("Drive archive card", () => {
  it("one switch per type that saves, counts, last upload in New York and failures with Retry", async () => {
    await render(createElement(GoogleWorkspacePage));
    const switches = [...host.querySelectorAll<HTMLInputElement>('input[role="switch"]')];
    expect(switches.map((s) => [s.name, s.checked])).toEqual([
      ["archive_purchase_orders", true],
      ["archive_invoices", false],
      ["archive_line_sheets", false],
    ]);
    await click(switches[1]);
    expect(api.saveArchiveToggles).toHaveBeenCalledWith(fakeSb, { archive_purchase_orders: true, archive_invoices: true, archive_line_sheets: false });
    expect(testid("archive-counts")!.textContent).toContain("Uploaded 4");
    expect(testid("archive-counts")!.textContent).toContain(`${formatNyDateTime("2026-12-30T20:15:00Z")} (New York)`);
    expect(formatNyDateTime("2026-12-30T20:15:00Z")).toMatch(/3:15/); // 20:15 UTC is 3:15 PM in New York
    expect(testid("failures")!.textContent).toContain("Invoices: INV-1001");
    await click(button("Retry"));
    expect(api.retryArchive).toHaveBeenCalledWith(fakeSb, "f1");
  });
  it("Archive existing documents: preview, confirmation about regenerated files, chunked progress", async () => {
    let left = 23;
    api.backfillNext.mockImplementation(async () => {
      const n = Math.min(10, left);
      left -= n;
      return { processed: n, uploaded: n, failed: 0, remaining: left };
    });
    await render(createElement(GoogleWorkspacePage));
    await click(testid("backfill-start")!);
    const box = testid("backfill-confirm")!;
    expect(box.textContent).toContain("23 documents to archive (Purchase Orders: 23)");
    expect(box.textContent).toContain('"regenerated"');
    expect(box.textContent).toContain("today's product content and business profile");
    expect(api.backfillNext).not.toHaveBeenCalled();
    await click(button("Archive 23"));
    expect(api.backfillNext).toHaveBeenCalledTimes(3);
    expect(testid("backfill-progress")!.textContent).toContain("23 of 23 archived");
  });
  it("the backfill stops when a batch makes no progress", async () => {
    api.backfillNext.mockResolvedValue({ processed: 2, uploaded: 0, failed: 2, remaining: 23 });
    await render(createElement(GoogleWorkspacePage));
    await click(testid("backfill-start")!);
    await click(button("Archive 23"));
    expect(api.backfillNext).toHaveBeenCalledTimes(1);
  });
});

describe("document chips", () => {
  it("Archived to Drive (admins also see Open in Drive), Archiving failed, or nothing", async () => {
    env.rpc = [{ status: "uploaded", uploaded_at: "2026-12-30T20:15:00Z" }];
    env.link = "https://drive.example.test/file-1";
    await render(createElement(ArchiveChip, { docType: "purchase_order", docId: "po-1" }));
    expect(testid("archive-chip")!.textContent).toContain("Archived to Drive");
    expect(host.querySelector("a")?.getAttribute("href")).toBe("https://drive.example.test/file-1");
    env.isAdmin = false;
    await render(createElement(ArchiveChip, { docType: "purchase_order", docId: "po-2" }));
    expect(testid("archive-chip")!.textContent).toBe("Archived to Drive");
    expect(host.querySelector("a")).toBeNull();
    env.rpc = [{ status: "failed", uploaded_at: null }];
    await render(createElement(ArchiveChip, { docType: "invoice", docId: "inv-1" }));
    expect(testid("archive-chip")!.textContent).toBe("Archiving failed");
    for (const [rpc, err] of [[[], null], [[{ status: "pending", uploaded_at: null }], null], [null, { message: "permission denied" }]] as const) {
      env.rpc = rpc;
      env.rpcError = err;
      await render(createElement(ArchiveChip, { docType: "line_sheet", docId: `ls-${Math.random()}` }));
      expect(testid("archive-chip")).toBeNull();
    }
  });
});
