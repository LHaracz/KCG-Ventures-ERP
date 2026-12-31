// @vitest-environment jsdom
// The Calendar card and "Fix file names" in the browser (invented data):
// the permission-needed banner, the switches, Sync now, the last run in New
// York time with counts and failures, the one-way note and sharing
// instruction; the rename preview, confirmation and chunked progress. The
// whole page is admin only (googleWorkspace.ui.test.ts).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const api = vi.hoisted(() => ({
  loadGoogleStatus: vi.fn(),
  loadCalendar: vi.fn(),
  saveCalendar: vi.fn(),
  syncCalendarNow: vi.fn(),
  renamePreview: vi.fn(),
  renameNext: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(""), usePathname: () => "/google-workspace", useRouter: () => ({ replace: vi.fn(), push: vi.fn() }) }));
const fakeSb = vi.hoisted(() => ({ auth: { getSession: async () => ({ data: { session: { access_token: "t" } } }) } }));
vi.mock("@/components/InstantProvider", () => ({ useSupabase: () => ({ user: { id: "u" }, supabase: fakeSb, isLoading: false }) }));
vi.mock("@/lib/google/client", async (orig) => ({ ...(await orig<typeof import("@/lib/google/client")>()), ...api }));

import { GoogleWorkspacePage } from "@/components/google/GoogleWorkspacePage";
import { CalendarCard } from "@/components/google/CalendarCard";
import { toast } from "@/components/ui/Toast";
import { formatNyDateTime } from "@/lib/nyTime";
import type { CalendarState, GoogleStatus } from "@/lib/google/client";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;
const flush = () => act(async () => new Promise((r) => setTimeout(r, 0)));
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
const button = (text: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === text);
const testid = (id: string) => host.querySelector(`[data-testid="${id}"]`);

const calState = (over: Partial<NonNullable<CalendarState["settings"]>> = {}, top: Partial<CalendarState> = {}): CalendarState => ({
  connected: true,
  permission: true,
  settings: {
    enabled: true, calendar_name: "KCG ERP Operations", has_calendar: true,
    production_cycles: true, tasks: true, po_deliveries: true, invoice_due: true, grow_schedule: true, marketing_posts: false,
    last_sync_at: "2026-12-31T15:05:00Z",
    last_result: { created: 3, updated: 1, deleted: 2, failed: 1, unchanged: 9, remaining: 0, failures: [{ source_type: "po_delivery", source_id: "p1", title: "[BotanIQals] PO 1042 delivery", error: "Calendar answered 503." }] },
    ...over,
  },
  ...top,
});
const status = (): GoogleStatus => ({
  configured: true, missing: [], redirectUri: "https://erp.example.test/api/google/callback",
  connection: { id: 1, account_email: "owner@example.test", granted_scopes: "x", status: "connected", last_error: null, connected_by: "u", connected_at: null, updated_at: "2026-12-30T15:00:00Z", archive_purchase_orders: false, archive_invoices: false, archive_line_sheets: true } as GoogleStatus["connection"],
  archive: { counts: { uploaded: 5, pending: 0, failed: 0 }, lastUploadAt: null, failures: [] },
});

beforeEach(() => {
  api.loadGoogleStatus.mockReset().mockResolvedValue(status());
  api.loadCalendar.mockReset().mockResolvedValue(calState());
  api.saveCalendar.mockReset().mockImplementation(async (_sb, patch) => calState(patch));
  api.syncCalendarNow.mockReset().mockResolvedValue({ status: "ok", result: { created: 1, updated: 0, deleted: 0, failed: 0, unchanged: 0, remaining: 0, failures: [] } });
  api.renamePreview.mockReset();
  api.renameNext.mockReset();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

describe("Calendar card", () => {
  it("is on the Google Workspace page", async () => {
    await render(createElement(GoogleWorkspacePage));
    expect(testid("calendar-card")).not.toBeNull();
  });
  it("asks for the Calendar permission until it's granted", async () => {
    api.loadCalendar.mockResolvedValue(calState({}, { permission: false }));
    await render(createElement(CalendarCard, { connected: true }));
    expect(testid("calendar-permission")!.textContent).toBe("Calendar needs permission. Reconnect");
    expect(testid("calendar-permission")!.querySelector("a")!.getAttribute("href")).toBe("/api/google/connect");
    expect(button("Sync now")!.disabled).toBe(true);
  });
  it("switches save; the last run shows in New York time with counts and failures; one-way and sharing notes; no secrets", async () => {
    await render(createElement(CalendarCard, { connected: true }));
    const switches = [...host.querySelectorAll<HTMLInputElement>('input[role="switch"]')];
    expect(switches.map((s) => [s.name, s.checked])).toEqual([
      ["enabled", true], ["production_cycles", true], ["tasks", true], ["po_deliveries", true], ["invoice_due", true], ["grow_schedule", true], ["marketing_posts", false],
    ]);
    await click(switches[6]);
    expect(api.saveCalendar).toHaveBeenCalledWith(fakeSb, { marketing_posts: true });
    const last = testid("calendar-last")!.textContent!;
    expect(last).toContain(`${formatNyDateTime("2026-12-31T15:05:00Z")} (New York)`);
    expect(last).toContain("Created 3 · Updated 1 · Deleted 2 · Failed 1");
    expect(testid("calendar-failures")!.textContent).toContain("[BotanIQals] PO 1042 delivery: Calendar answered 503.");
    expect(host.textContent).toContain("The sync is one-way");
    expect(host.textContent).toContain("Share this calendar from Google Calendar with your team (Settings and sharing)");
    expect(host.textContent).not.toMatch(/token|secret/i);
  });
  it("Sync now runs and reports", async () => {
    const ok = vi.spyOn(toast, "success");
    await render(createElement(CalendarCard, { connected: true }));
    await click(button("Sync now")!);
    expect(api.syncCalendarNow).toHaveBeenCalledTimes(1);
    expect(ok).toHaveBeenCalledWith("Calendar synced.");
    api.syncCalendarNow.mockResolvedValue({ status: "busy" });
    const bad = vi.spyOn(toast, "error");
    await click(button("Sync now")!);
    expect(bad.mock.calls.at(-1)![0]).toContain("less than a minute ago");
  });
});

describe("Fix file names", () => {
  it("preview count and examples, confirmation, chunked progress, failures listed", async () => {
    api.renamePreview.mockResolvedValue({ total: 23, examples: [{ from: "Good News Natural Foods Good News Natural Foods 2026-12-29.pdf", to: "Line Sheet Good News Natural Foods 2026-12-29.pdf" }] });
    let left = 23;
    api.renameNext.mockImplementation(async (_sb, skip: string[]) => {
      const n = Math.min(20, left);
      left -= n;
      const failures = skip.length === 0 ? [{ id: "x1", name: "Bad.pdf", error: "Drive answered 404." }] : [];
      return { processed: n, renamed: n - failures.length, failed: failures.length, remaining: left, failures };
    });
    await render(createElement(GoogleWorkspacePage));
    await click(testid("rename-start")!);
    const box = testid("rename-confirm")!;
    expect(box.textContent).toContain("23 files will be renamed in Drive");
    expect(box.textContent).toContain("→ Line Sheet Good News Natural Foods 2026-12-29.pdf");
    expect(api.renameNext).not.toHaveBeenCalled();
    await click(button("Rename 23")!);
    expect(api.renameNext).toHaveBeenCalledTimes(2);
    expect(api.renameNext.mock.calls[1][1]).toEqual(["x1"]);
    expect(testid("rename-progress")!.textContent).toContain("22 of 23 renamed, 1 failed");
    expect(testid("rename-progress")!.textContent).toContain("Bad.pdf: Drive answered 404.");
  });
  it("nothing to rename says so", async () => {
    api.renamePreview.mockResolvedValue({ total: 0, examples: [] });
    await render(createElement(GoogleWorkspacePage));
    await click(testid("rename-start")!);
    expect(testid("rename-confirm")!.textContent).toContain("Every archived file already has the right name.");
    expect(button("Rename 0")).toBeUndefined();
  });
});
