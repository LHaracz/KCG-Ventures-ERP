// @vitest-environment jsdom
// Large Ad Library files in the browser, with Google Drive and storage
// mocked (invented files and names): small files still take the existing
// flow; a large MP4 gets its poster made and stored, uploads to Drive in
// chunks with an MD5 the server can check, resumes after a dropped
// connection, and is saved; a Drive asset shows its poster and a clear
// message while Google isn't connected.
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createHash } from "node:crypto";

const api = vi.hoisted(() => ({
  assetUploadUrlApi: vi.fn(),
  finalizeAssetApi: vi.fn(),
  createLinkAssetApi: vi.fn(),
  updateAssetApi: vi.fn(),
  signedAssetUrlsApi: vi.fn(),
  driveLinkApi: vi.fn(),
}));
const converter = vi.hoisted(() => ({ makeMediaPreview: vi.fn() }));
vi.mock("@/lib/growth/client", () => ({
  ...api,
  GrowthApiError: class extends Error {
    constructor(message: string, public status = 400, public fields: Record<string, string> | null = null) {
      super(message);
    }
  },
}));
vi.mock("@/lib/growth/mediaPreview", () => converter);
vi.mock("@/lib/supabaseClient", () => ({ supabase: { auth: { getSession: async () => ({ data: { session: { access_token: "t" } } }) } } }));
vi.mock("next/dynamic", () => ({ default: () => () => null }));
vi.mock("@/components/growth/useUrlParams", () => ({ useUrlParams: () => ({ get: (_k: string, d = "") => d, set: vi.fn(), query: "" }) }));

import { AddAssetsDialog, AssetsTab } from "@/components/growth/AssetLibrary";
import { uploadTransport } from "@/lib/growth/assetUpload";
import { DRIVE_UPLOAD_CHUNK_BYTES } from "@/lib/growth/driveAssets";
import { driveTransport } from "@/lib/growth/driveUpload";
import type { MarketingData } from "@/lib/growth/client";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const MB = 1024 * 1024;
const enc = (s: string) => [...s].map((c) => c.charCodeAt(0));
const MP4_HEAD = [0, 0, 0, 0x18, ...enc("ftypmp42"), 0, 0, 0, 0, ...enc("isommp42"), 1, 2, 3, 4];
const mp4 = (size: number, name: string) => {
  const b = new Uint8Array(size);
  b.set(MP4_HEAD);
  for (let i = MP4_HEAD.length; i < size; i += 4096) b[i] = i % 251;
  return { file: new File([b], name, { type: "video/mp4" }), bytes: b };
};
const POSTER = () => new Blob([new Uint8Array([0xff, 0xd8, 0xff, 1, 2])], { type: "image/jpeg" });
const data = (assets: unknown[] = []) => ({ products: [], ingredientTags: [], profiles: [], assetProductLinks: [], assetIngredientLinks: [], assetCategories: [{ key: "market", label: "Markets", sort_order: 40, is_builtin: true }, { key: "other", label: "Other", sort_order: 1000, is_builtin: true }], assets }) as unknown as MarketingData;

let host: HTMLDivElement;
let root: Root;
let put: MockInstance<typeof uploadTransport.put>;
let calls: Array<{ path: string; body: Record<string, unknown> }>;
let puts: Array<{ range: string; size: number }>;
let received: Uint8Array[];
let dropNext: number;
beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  vi.clearAllMocks();
  calls = [];
  puts = [];
  received = [];
  dropNext = 0;
  put = vi.spyOn(uploadTransport, "put").mockResolvedValue(undefined);
  api.assetUploadUrlApi.mockResolvedValue({ path: "assets/2026-12/00000000-0000-4000-8000-0000000000aa.mp4", token: "t", signedUrl: "https://storage.example.test/upload/original", extras: [] });
  api.finalizeAssetApi.mockImplementation(async (body: Record<string, unknown>) => ({ asset: { id: "a1", ...body } }));
  converter.makeMediaPreview.mockResolvedValue({ preview: null, poster: POSTER(), width: 1080, height: 1920, duration_seconds: 42, failed: false });
  vi.spyOn(driveTransport, "api").mockImplementation(async (path: string, body: unknown) => {
    calls.push({ path, body: body as Record<string, unknown> });
    if (path.endsWith("drive-upload-session")) return { session_url: "https://upload.example.test/s1", ticket: "ticket-1", poster: { path: "assets/2026-12/drive-n.poster.jpg", token: "t", signedUrl: "https://storage.example.test/upload/poster" } } as never;
    return { asset: { id: "a9", title: (body as { title: string }).title, storage_provider: "drive" } } as never;
  });
  vi.spyOn(driveTransport, "putPoster").mockResolvedValue(undefined);
  vi.spyOn(driveTransport, "sleep").mockResolvedValue(undefined);
  vi.spyOn(driveTransport, "put").mockImplementation(async (_url: string, headers: Record<string, string>, body: Blob | null) => {
    const range = headers["Content-Range"];
    puts.push({ range, size: body?.size ?? 0 });
    const have = received.reduce((s, b) => s + b.length, 0);
    if (!body) return { status: 308, range: have ? `bytes=0-${have - 1}` : null, json: null }; // a status query
    if (dropNext > 0) {
      dropNext--;
      throw new TypeError("network down");
    }
    received.push(await new Promise<Uint8Array>((res) => {
      const r = new FileReader();
      r.onload = () => res(new Uint8Array(r.result as ArrayBuffer));
      r.readAsArrayBuffer(body);
    }));
    const got = have + body.size;
    const total = Number(range.split("/")[1]);
    return got >= total ? { status: 200, range: null, json: { id: "drivefile0001" } } : { status: 308, range: `bytes=0-${got - 1}`, json: null };
  });
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  put.mockRestore();
  vi.restoreAllMocks();
});

const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const button = (text: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.trim().startsWith(text))!;
async function addAndSave(file: File) {
  await act(async () => root.render(createElement(AddAssetsDialog, { data: data(), onClose: () => undefined, onDone: () => undefined, reload: async () => undefined })));
  const input = host.querySelector<HTMLInputElement>('input[aria-label="Files"]')!;
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
  await flush();
  const radio = [...host.querySelectorAll<HTMLInputElement>('input[name="asset-category"]')][0]; // Markets
  await act(async () => radio.click());
  await act(async () => button("Save").click());
  for (let i = 0; i < 30; i++) await flush();
}

describe("small files", () => {
  it("still use the existing storage flow, unchanged", async () => {
    await addAndSave(mp4(5 * MB, "Clip small.mp4").file);
    expect(api.assetUploadUrlApi).toHaveBeenCalledWith(expect.objectContaining({ mime_type: "video/mp4", size_bytes: 5 * MB }));
    expect(api.finalizeAssetApi).toHaveBeenCalled();
    expect(driveTransport.api).not.toHaveBeenCalled();
    expect(host.querySelector('[data-testid="add-status"]')?.textContent).toBe("Saved");
  });
});

describe("large files go to Drive", () => {
  it("poster first, then 8 MB chunks with an MD5, resuming after a dropped connection, then saved", async () => {
    const { file, bytes } = mp4(46 * MB + 5, "Clip big.mp4");
    dropNext = 1;
    await addAndSave(file);
    expect(api.assetUploadUrlApi).not.toHaveBeenCalled();
    expect(converter.makeMediaPreview).toHaveBeenCalledWith(expect.any(File), "mp4");
    expect(calls[0]).toEqual({ path: "/api/ad-assets/drive-upload-session", body: { title: "Clip big", mime_type: "video/mp4", size_bytes: file.size, poster_size_bytes: 5 } });
    expect(driveTransport.putPoster).toHaveBeenCalledWith(expect.objectContaining({ path: "assets/2026-12/drive-n.poster.jpg" }), expect.any(Blob));
    const dataPuts = puts.filter((p) => p.size > 0);
    expect(dataPuts.every((p) => p.size <= DRIVE_UPLOAD_CHUNK_BYTES)).toBe(true);
    expect(dataPuts[0].range).toBe(`bytes 0-${DRIVE_UPLOAD_CHUNK_BYTES - 1}/${file.size}`);
    expect(puts.some((p) => p.range === `bytes */${file.size}`)).toBe(true); // asked Google where to go on after the drop
    const all = new Uint8Array(received.reduce((s, b) => s + b.length, 0));
    let o = 0;
    for (const b of received) {
      all.set(b, o);
      o += b.length;
    }
    expect(all.length).toBe(file.size);
    const done = calls.find((c) => c.path === "/api/ad-assets/drive-complete")!;
    expect(done.body).toMatchObject({ title: "Clip big", ticket: "ticket-1", drive_file_id: "drivefile0001", poster_uploaded: true, duration_seconds: 42, category: "market" });
    expect(done.body.md5).toBe(createHash("md5").update(bytes).digest("hex"));
    expect(host.querySelector('[data-testid="add-status"]')?.textContent).toBe("Saved");
  });
  it("over 1 GB is refused before anything is sent", async () => {
    const { file } = mp4(1024, "Huge.mp4");
    Object.defineProperty(file, "size", { value: 1024 * MB + 1 });
    await act(async () => root.render(createElement(AddAssetsDialog, { data: data(), onClose: () => undefined, onDone: () => undefined, reload: async () => undefined })));
    const input = host.querySelector<HTMLInputElement>('input[aria-label="Files"]')!;
    Object.defineProperty(input, "files", { value: [file], configurable: true });
    await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
    await flush();
    expect(host.textContent).toContain("Videos and GIFs can be up to 1 GB.");
    expect(driveTransport.api).not.toHaveBeenCalled();
  });
});

describe("viewing a Drive asset", () => {
  const asset = { id: "a5", title: "Reel C", source: "upload", storage_provider: "drive", mime_type: "video/mp4", file_path: null, preview_path: null, poster_path: "assets/2026-12/drive-n.poster.jpg", size_bytes: 300 * MB, status: "ready", asset_type: "video", business: "botaniqals", category: "other", context_label: "Reel", url: null, duration_seconds: 42 };
  it("plays through the ERP route; a large-download note appears", async () => {
    api.signedAssetUrlsApi.mockImplementation(async (_ids: string[], _d: boolean, variant = "original") => ({ urls: { a5: variant === "thumb" ? "https://storage.example.test/poster.jpg" : "/api/ad-assets/a5/file" }, drive_unavailable: false }));
    await act(async () => root.render(createElement(AssetsTab, { data: data([asset]), reload: async () => undefined })));
    await flush();
    await act(async () => (host.querySelector('button[aria-label="Open Reel C"]') as HTMLButtonElement).click());
    for (let i = 0; i < 5; i++) await flush();
    expect(host.querySelector("video")?.getAttribute("src")).toBe("/api/ad-assets/a5/file");
    expect(host.textContent).toContain("Stored in Google Drive");
    expect(host.querySelector('[data-testid="large-download-note"]')).not.toBeNull();
    expect(button("Open in Drive")).toBeUndefined(); // staff never see Drive links
    expect(host.innerHTML).not.toMatch(/googleapis|drive\.google/);
  });
  it("while Google isn't connected: the poster and a clear message, no player", async () => {
    api.signedAssetUrlsApi.mockImplementation(async (_ids: string[], _d: boolean, variant = "original") => ({ urls: { a5: variant === "thumb" ? "https://storage.example.test/poster.jpg" : "/api/ad-assets/a5/file" }, drive_unavailable: variant !== "thumb" }));
    await act(async () => root.render(createElement(AssetsTab, { data: data([asset]), reload: async () => undefined })));
    await flush();
    await act(async () => (host.querySelector('button[aria-label="Open Reel C"]') as HTMLButtonElement).click());
    for (let i = 0; i < 5; i++) await flush();
    const box = host.querySelector('[data-testid="drive-unavailable"]')!;
    expect(box.textContent).toContain("Original file unavailable: ask an admin to reconnect Google.");
    expect(box.querySelector("img")?.getAttribute("src")).toBe("https://storage.example.test/poster.jpg");
    expect(host.querySelector("video")).toBeNull();
  });
});
