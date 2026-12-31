// @vitest-environment jsdom
// The Backups card and the Alerts item in the browser (invented data): the
// switch, Run backup now (once at a time), last success in New York time
// with size, tables and rows, the last runs, what's left out, the weekly
// documents result, the stale banner; "Nightly backup is stale" on Alerts
// for admins only. The whole Google Workspace page is admin only
// (googleWorkspace.ui.test.ts).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

const env = vi.hoisted(() => ({ isAdmin: true, settingsRow: null as Record<string, unknown> | null }));
const api = vi.hoisted(() => ({ loadBackups: vi.fn(), saveBackupsEnabled: vi.fn(), runBackupNow: vi.fn() }));
vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => createElement("a", { href, ...rest }, children) }));
vi.mock("@/components/access/AccessProvider", () => ({ useAccess: () => ({ me: { isAdmin: env.isAdmin }, has: () => true, hasAny: () => true, loading: false }) }));
const fakeSb = vi.hoisted(() => ({
  from: () => {
    const b: Record<string, unknown> = {};
    b.select = () => b;
    b.eq = () => b;
    b.maybeSingle = async () => ({ data: env.settingsRow, error: null });
    return b;
  },
  auth: { getSession: async () => ({ data: { session: { access_token: "t" } } }) },
}));
vi.mock("@/components/InstantProvider", () => ({ useSupabase: () => ({ user: { id: "u" }, supabase: fakeSb, isLoading: false }) }));
vi.mock("@/lib/google/client", async (orig) => ({ ...(await orig<typeof import("@/lib/google/client")>()), ...api }));

import { BackupsCard } from "@/components/google/BackupsCard";
import { BackupStaleAlert } from "@/components/alerts/BackupStaleAlert";
import { formatNyDateTime } from "@/lib/nyTime";
import type { BackupsState } from "@/lib/google/client";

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

const state = (over: Partial<BackupsState> = {}, settings: Partial<NonNullable<BackupsState["settings"]>> = {}): BackupsState => ({
  settings: { enabled: true, last_success_at: "2026-12-31T07:34:00Z", running: false, last_documents_result: { copied: 3, updated: 1, unchanged: 40, skipped: [{ path: "sops/huge.pdf", size: 60 * 1024 * 1024 }], failed: [], finished_at: "2026-12-27T07:40:00Z" }, ...settings },
  stale: false,
  connected: true,
  runs: [
    { id: "r2", backup_date: "2026-12-31", started_at: "2026-12-31T07:30:00Z", finished_at: "2026-12-31T07:34:00Z", status: "succeeded", trigger: "cron", tables_total: 149, tables_done: 149, rows_total: 52310, bytes: 3_250_000, file_name: "erp-backup-2026-12-31.zip", error: null, phase: "done", tables: [{ table: "orders", rows: 2500 }, { table: "suppliers", rows: 12 }], unlisted: [], warnings: [], documents_result: null, deleted_from_drive_at: null },
    { id: "r1", backup_date: "2026-12-30", started_at: "2026-12-30T07:30:00Z", finished_at: "2026-12-30T07:31:00Z", status: "failed", trigger: "manual", tables_total: 149, tables_done: 149, rows_total: 52000, bytes: null, file_name: null, error: "Upload failed after 3 attempts: Drive answered 503.", phase: "package", tables: [], unlisted: [], warnings: [], documents_result: null, deleted_from_drive_at: null },
  ],
  excluded: [
    { table: "google_connection", column: null, reason: "Google OAuth refresh token (encrypted) and connected account" },
    { table: "orders", column: "customer_email", reason: "Shopify customer personal data (Shopify stays the source)" },
  ],
  ...over,
});

beforeEach(() => {
  env.isAdmin = true;
  env.settingsRow = null;
  api.loadBackups.mockReset().mockResolvedValue(state());
  api.saveBackupsEnabled.mockReset().mockImplementation(async (_sb, enabled: boolean) => state({}, { enabled }));
  api.runBackupNow.mockReset().mockResolvedValue({ accepted: true });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

describe("Backups card", () => {
  it("last success in New York time with size, tables and rows; history; exclusions; documents", async () => {
    await render(createElement(BackupsCard, { connected: true }));
    const last = testid("backup-last")!.textContent!;
    expect(last).toContain(`${formatNyDateTime("2026-12-31T07:34:00Z")} (New York)`);
    expect(last).toContain("3.1 MB · 149 tables · 52,310 rows");
    await click(button("Show row counts per table")!);
    expect(testid("backup-tables")!.textContent).toContain("orders: 2,500");
    const rows = [...testid("backup-runs")!.querySelectorAll("tbody tr")].map((r) => r.textContent);
    expect(rows[0]).toContain("Succeeded");
    expect(rows[1]).toContain("Failed");
    expect(rows[1]).toContain("Upload failed after 3 attempts");
    expect(testid("backup-excluded")!.textContent).toContain("orders.customer_email");
    expect(testid("backup-excluded")!.textContent).toContain("google_connection (whole table)");
    expect(testid("backup-documents")!.textContent).toContain("3 copied, 1 updated, 40 unchanged, 1 skipped (over 50 MB), 0 failed.");
    expect(testid("backup-documents")!.textContent).toContain("Skipped sops/huge.pdf (60.0 MB)");
    expect(host.textContent).not.toMatch(/token_iv|secret-/i);
  });
  it("the switch saves; Run backup now starts one and is disabled while one runs", async () => {
    await render(createElement(BackupsCard, { connected: true }));
    await click(host.querySelector('input[name="backups_enabled"]')!);
    expect(api.saveBackupsEnabled).toHaveBeenCalledWith(fakeSb, false);
    await render(createElement(BackupsCard, { connected: true }));
    await click(button("Run backup now")!);
    expect(api.runBackupNow).toHaveBeenCalledTimes(1);
    api.loadBackups.mockResolvedValue(state({}, { running: true }));
    await render(createElement(BackupsCard, { connected: true }));
    expect(button("Backup running…")!.disabled).toBe(true);
    api.loadBackups.mockResolvedValue(state({}, { enabled: false }));
    await render(createElement(BackupsCard, { connected: true }));
    expect(button("Run backup now")!.disabled).toBe(true);
  });
  it("shows the stale banner", async () => {
    api.loadBackups.mockResolvedValue(state({ stale: true }, { last_success_at: "2026-12-29T07:34:00Z" }));
    await render(createElement(BackupsCard, { connected: true }));
    expect(testid("backup-stale")!.textContent).toContain("The nightly backup is stale");
  });
});

describe("Alerts: Nightly backup is stale", () => {
  it("admins see it while stale; others never do", async () => {
    env.settingsRow = { enabled: true, enabled_at: "2026-12-01T00:00:00Z", last_success_at: "2020-01-01T00:00:00Z" };
    await render(createElement(BackupStaleAlert));
    expect(testid("backup-stale-alert")!.textContent).toContain("Nightly backup is stale");
    expect(testid("backup-stale-alert")!.querySelector("a")!.getAttribute("href")).toBe("/google-workspace");
    env.isAdmin = false;
    await render(createElement(BackupStaleAlert));
    expect(testid("backup-stale-alert")).toBeNull();
    env.isAdmin = true;
    env.settingsRow = { enabled: true, enabled_at: null, last_success_at: new Date().toISOString() };
    await render(createElement(BackupStaleAlert));
    expect(testid("backup-stale-alert")).toBeNull();
  });
});
