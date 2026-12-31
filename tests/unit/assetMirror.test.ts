// The asset mirror (pure): eligibility (every uploaded type, never links),
// folders by category with Archived subfolders, file names, and the plan
// (copy, shortcut for Drive-stored originals, move, rename, skip over the
// limit, retry failures up to the cap) plus the confirmation preview.
// Invented data only.
import { describe, expect, it } from "vitest";
import {
  MIRROR_MAX_ATTEMPTS,
  MIRROR_MAX_BYTES,
  MIRROR_MIME,
  cleanName,
  folderKey,
  isMirrorable,
  mirrorFileName,
  mirrorFolder,
  planMirror,
  previewMirror,
  type MirrorAsset,
  type MirrorRow,
} from "@/lib/growth/assetMirror";

const MB = 1024 * 1024;
const labels = { product: "Product", market: "Markets", other: "Other", retail: "Retail & Wholesale" };
const asset = (over: Partial<MirrorAsset> = {}): MirrorAsset => ({
  id: "a1", title: "Mint Rinse - Hero", source: "upload", status: "ready", category: "product", mime_type: "image/png", size_bytes: 2 * MB,
  file_path: "assets/2026-12/00000000-0000-4000-8000-000000000001.png", storage_provider: "supabase", drive_file_id: null, ...over,
});
const row = (over: Partial<MirrorRow> = {}): MirrorRow => ({ asset_id: "a1", drive_file_id: "f1", folder_path: "KCG ERP/Marketing/Assets/Product", file_name: "Mint Rinse - Hero.png", status: "synced", attempts: 0, ...over });

describe("what gets mirrored", () => {
  it("every uploaded type in one list; links never", () => {
    expect([...MIRROR_MIME].sort()).toEqual(["application/pdf", "image/gif", "image/heic", "image/heif", "image/jpeg", "image/png", "image/webp", "video/mp4", "video/quicktime"]);
    for (const m of MIRROR_MIME) expect(isMirrorable(asset({ mime_type: m }))).toBe(true);
    expect(isMirrorable(asset({ source: "link", file_path: null }))).toBe(false);
    expect(isMirrorable(asset({ storage_provider: "drive", file_path: null, drive_file_id: "d1", mime_type: "video/mp4" }))).toBe(true);
    expect(isMirrorable(asset({ file_path: null }))).toBe(false);
  });
});

describe("folders and names", () => {
  it("KCG ERP / Marketing / Assets / {category name}, Uncategorized, and Archived inside the category", () => {
    expect(mirrorFolder("Product", false)).toEqual(["KCG ERP", "Marketing", "Assets", "Product"]);
    expect(mirrorFolder("Retail & Wholesale", false)).toEqual(["KCG ERP", "Marketing", "Assets", "Retail Wholesale"]);
    expect(mirrorFolder(null, false)).toEqual(["KCG ERP", "Marketing", "Assets", "Uncategorized"]);
    expect(mirrorFolder("Markets", true)).toEqual(["KCG ERP", "Marketing", "Assets", "Markets", "Archived"]);
    expect(folderKey(mirrorFolder("Markets", true))).toBe("KCG ERP/Marketing/Assets/Markets/Archived");
  });
  it("file names are the asset's name with its extension, letters, digits, spaces and . _ - only", () => {
    expect(mirrorFileName(asset())).toBe("Mint Rinse - Hero.png");
    expect(mirrorFileName(asset({ title: "Café: “Hero” #2", file_path: "assets/2026-12/x.heic", mime_type: "image/heic" }))).toBe("Cafe Hero 2.heic");
    expect(mirrorFileName(asset({ title: "Reel", file_path: null, mime_type: "video/quicktime" }))).toBe("Reel.mov");
    expect(cleanName("a/b\\c")).toBe("a b c");
  });
});

describe("the plan", () => {
  it("copies new assets, shortcuts Drive-stored ones, leaves synced ones alone", () => {
    const p = planMirror([asset(), asset({ id: "a2", storage_provider: "drive", file_path: null, drive_file_id: "d2", mime_type: "video/mp4", size_bytes: 500 * MB }), asset({ id: "a3" })], [row({ asset_id: "a3", file_name: "Mint Rinse - Hero.png" })], labels);
    expect(p.actions.map((x) => [x.kind, x.asset.id])).toEqual([["copy", "a1"], ["adopt", "a2"]]);
    expect(p.unchanged).toBe(1);
  });
  it("a rename renames, a category change moves, archive and restore move between the category and its Archived folder", () => {
    const one = (a: MirrorAsset, r: MirrorRow) => planMirror([a], [r], labels).actions[0];
    expect(one(asset({ title: "Mint Rinse - Hero v2" }), row())).toMatchObject({ kind: "update", move: false, rename: true, name: "Mint Rinse - Hero v2.png" });
    expect(one(asset({ category: "market" }), row())).toMatchObject({ kind: "update", move: true, rename: false, folder: ["KCG ERP", "Marketing", "Assets", "Markets"] });
    expect(one(asset({ status: "archived" }), row())).toMatchObject({ kind: "update", move: true, folder: ["KCG ERP", "Marketing", "Assets", "Product", "Archived"] });
    expect(one(asset(), row({ folder_path: "KCG ERP/Marketing/Assets/Product/Archived" }))).toMatchObject({ kind: "update", move: true, folder: ["KCG ERP", "Marketing", "Assets", "Product"] });
    expect(one(asset({ status: "archived", category: "other" }), row({ folder_path: "KCG ERP/Marketing/Assets/Product/Archived" }))).toMatchObject({ folder: ["KCG ERP", "Marketing", "Assets", "Other", "Archived"] });
  });
  it("skips files over the limit once, and retries failures up to the cap", () => {
    const big = asset({ size_bytes: MIRROR_MAX_BYTES + 1, mime_type: "video/mp4" });
    expect(planMirror([big], [], labels).actions).toEqual([expect.objectContaining({ kind: "skip" })]);
    expect(planMirror([big], [row({ status: "skipped", drive_file_id: null })], labels).actions).toEqual([]);
    expect(planMirror([asset()], [row({ status: "failed", drive_file_id: null, attempts: 2 })], labels).actions[0].kind).toBe("copy");
    expect(planMirror([asset()], [row({ status: "failed", drive_file_id: null, attempts: MIRROR_MAX_ATTEMPTS })], labels).actions).toEqual([]);
    expect(planMirror([asset()], [row({ status: "failed", attempts: 1 })], labels).actions[0]).toMatchObject({ kind: "update", move: true, rename: true });
  });
  it("the preview counts files and bytes to copy, files already in Drive, and what's skipped", () => {
    const p = planMirror(
      [asset(), asset({ id: "a2", size_bytes: 3 * MB }), asset({ id: "a3", storage_provider: "drive", file_path: null, drive_file_id: "d3", mime_type: "video/mp4" }), asset({ id: "a4", title: "Huge", size_bytes: MIRROR_MAX_BYTES + 5, mime_type: "video/mp4" }), asset({ id: "a5", source: "link", file_path: null })],
      [],
      labels,
    );
    expect(previewMirror(p)).toEqual({ files: 2, bytes: 5 * MB, already_in_drive: 1, skipped: [{ id: "a4", title: "Huge", size_bytes: MIRROR_MAX_BYTES + 5, reason: "Larger than the Drive copy limit (1 GB)." }] });
  });
});
