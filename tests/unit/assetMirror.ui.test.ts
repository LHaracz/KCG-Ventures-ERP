// @vitest-environment jsdom
// The Asset mirror card and the save hook in the browser (invented data):
// the preview with count, size, shortcuts and skips; the confirmation that
// starts the first copy with visible progress; the paused note while Google
// is disconnected; counts, failures and skips after setup. Asset saves ask
// for a mirror sync without changing the save. The whole Google Workspace
// page is admin only (googleWorkspace.ui.test.ts).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const api = vi.hoisted(() => ({ loadMirror: vi.fn(), setMirrorEnabled: vi.fn(), previewMirror: vi.fn(), startMirror: vi.fn(), runMirrorStep: vi.fn(), retryMirror: vi.fn() }));
const fakeSb = vi.hoisted(() => ({ auth: { getSession: async () => ({ data: { session: { access_token: "t-user" } } }) } }));
vi.mock("@/components/InstantProvider", () => ({ useSupabase: () => ({ user: { id: "u" }, supabase: fakeSb, isLoading: false }) }));
vi.mock("@/lib/supabaseClient", () => ({ supabase: fakeSb }));
vi.mock("@/lib/google/client", async (orig) => ({ ...(await orig<typeof import("@/lib/google/client")>()), ...api }));

import { AssetMirrorCard } from "@/components/google/AssetMirrorCard";
import { growthCall } from "@/lib/growth/client";
import { ASSET_MIRROR_SYNC_PATH } from "@/lib/growth/assetMirrorRequest";
import type { MirrorState } from "@/lib/google/client";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const MB = 1024 * 1024;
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
  for (let i = 0; i < 6; i++) await flush();
};
const button = (t: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === t);
const testid = (id: string) => host.querySelector(`[data-testid="${id}"]`);
const state = (over: Partial<MirrorState> = {}, settings: Partial<NonNullable<MirrorState["settings"]>> = {}): MirrorState => ({
  settings: { enabled: false, confirmed_at: null, running: false, last_run_at: null, last_result: null, ...settings },
  counts: { synced: 0, failed: 0, skipped: 0 },
  bytes: 0,
  failures: [],
  skipped: [],
  ...over,
});

beforeEach(() => {
  api.loadMirror.mockReset().mockResolvedValue(state());
  api.previewMirror.mockReset().mockResolvedValue({ files: 23, bytes: 340 * MB, already_in_drive: 2, skipped: [{ id: "a9", title: "Huge", size_bytes: 1100 * MB, reason: "Larger than the Drive copy limit (1 GB)." }] });
  api.startMirror.mockReset().mockResolvedValue({ ok: true });
  let left = 26;
  api.runMirrorStep.mockReset().mockImplementation(async () => {
    const n = Math.min(10, left);
    left -= n;
    return { status: "ok", result: { copied: n, shortcuts: 0, moved: 0, renamed: 0, skipped: 0, failed: 0, unchanged: 0, remaining: left, failures: [] } };
  });
  api.setMirrorEnabled.mockReset();
  api.retryMirror.mockReset().mockResolvedValue({ ok: true });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("the first copy", () => {
  it("previews, asks for confirmation, then copies in steps with progress", async () => {
    await render(createElement(AssetMirrorCard, { connected: true }));
    expect(host.textContent).toContain("The ERP keeps serving assets from its own storage");
    await click(testid("mirror-preview")!);
    const box = testid("mirror-confirm")!;
    expect(box.textContent).toContain("23 files (340.0 MB) will be copied to Google Drive.");
    expect(box.textContent).toContain("2 large videos are already in Drive and get a shortcut");
    expect(box.textContent).toContain("1 file over 1 GB will be skipped");
    expect(box.textContent).toContain("Huge (1.1 GB)");
    expect(api.startMirror).not.toHaveBeenCalled();
    await click(button("Copy 23 files")!);
    expect(api.startMirror).toHaveBeenCalledTimes(1);
    expect(api.runMirrorStep).toHaveBeenCalledTimes(3);
    expect(testid("mirror-progress")!.textContent).toContain("26 of 26 done");
  });
  it("can't start while Google is disconnected, and says the mirror waits", async () => {
    await render(createElement(AssetMirrorCard, { connected: false }));
    expect(testid("mirror-paused")!.textContent).toContain("catches up after you reconnect");
    expect((testid("mirror-preview") as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("after setup", () => {
  it("counts, last sync, failures with Retry, skips, and the on/off switch", async () => {
    api.loadMirror.mockResolvedValue(
      state(
        { counts: { synced: 40, failed: 1, skipped: 1 }, bytes: 512 * MB, failures: [{ asset_id: "a1", title: "Hero A", error: "Drive answered 500." }], skipped: [{ asset_id: "a9", title: "Huge", size_bytes: 1100 * MB, error: "" }] },
        { enabled: true, confirmed_at: "2026-12-31T20:00:00Z", last_run_at: "2026-12-31T20:05:00Z" },
      ),
    );
    await render(createElement(AssetMirrorCard, { connected: true }));
    expect(testid("mirror-counts")!.textContent).toContain("In Drive 40 (512.0 MB) · Failed 1 · Skipped 1");
    expect(testid("mirror-counts")!.textContent).toContain("(New York)");
    expect(testid("mirror-failures")!.textContent).toContain("Hero A: Drive answered 500.");
    expect(testid("mirror-skipped")!.textContent).toContain("Huge (1.1 GB)");
    await click(button("Retry failed")!);
    expect(api.retryMirror).toHaveBeenCalled();
    api.setMirrorEnabled.mockResolvedValue(state({}, { enabled: false, confirmed_at: "2026-12-31T20:00:00Z" }));
    await click(host.querySelector('input[name="mirror_enabled"]')!);
    expect(api.setMirrorEnabled).toHaveBeenCalledWith(fakeSb, false);
    expect(host.textContent).not.toMatch(/token|secret/i);
  });
});

describe("the save hook", () => {
  it("an asset save asks for a mirror sync; the save's result is unchanged even when that request fails", async () => {
    const seen: string[] = [];
    vi.stubGlobal("fetch", (url: string) => {
      seen.push(url);
      if (url === ASSET_MIRROR_SYNC_PATH) return Promise.reject(new Error("network down"));
      return Promise.resolve(new Response(JSON.stringify({ asset: { id: "a1", title: "Hero A v2" } }), { status: 200 }));
    });
    await expect(growthCall("/api/growth/marketing/assets/00000000-0000-4000-8000-0000000000aa", { title: "Hero A v2" })).resolves.toEqual({ asset: { id: "a1", title: "Hero A v2" } });
    await new Promise((r) => setTimeout(r, 0));
    expect(seen).toContain(ASSET_MIRROR_SYNC_PATH);
    seen.length = 0;
    await growthCall("/api/growth/marketing/assets/signed-urls", { ids: [] });
    await growthCall("/api/growth/marketing/assets");
    await new Promise((r) => setTimeout(r, 0));
    expect(seen).not.toContain(ASSET_MIRROR_SYNC_PATH);
  });
});
