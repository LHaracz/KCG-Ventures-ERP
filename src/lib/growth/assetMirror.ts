/**
 * The Marketing Hub asset mirror (pure): which assets get an organized copy
 * in Google Drive, the folder and file name each belongs under, and what a
 * sync has to do (copy, move, rename, or leave). The ERP keeps serving
 * assets from its own storage; the mirror never changes an asset.
 */
import { UPLOAD_MIME } from "./fileKinds";

/** The file types mirrored to Drive (one place to change). Links are never copied. */
export const MIRROR_MIME: readonly string[] = Object.keys(UPLOAD_MIME);
/** Files above this are skipped and reported (the copy streams through one serverless call). */
export const MIRROR_MAX_BYTES = 1024 * 1024 * 1024;
/** A failed copy is retried on later syncs up to this many times. */
export const MIRROR_MAX_ATTEMPTS = 10;
export const MIRROR_ROOT = ["KCG ERP", "Marketing", "Assets"] as const;
export const UNCATEGORIZED = "Uncategorized";
export const ARCHIVED = "Archived";

/** Letters, digits, spaces and . _ - only (accents dropped), spaces collapsed. */
export const cleanName = (s: string | null | undefined, max = 120) =>
  String(s ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^A-Za-z0-9 ._-]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max)
    .trim();

export type MirrorAsset = {
  id: string;
  title: string;
  source: string;
  status: string;
  category: string | null;
  mime_type: string | null;
  size_bytes: number | null;
  file_path: string | null;
  storage_provider: string | null;
  drive_file_id: string | null;
  drive_md5?: string | null;
};
export type MirrorRow = { asset_id: string; drive_file_id: string | null; folder_path: string | null; file_name: string | null; status: "synced" | "failed" | "skipped"; attempts: number };

export const isMirrorable = (a: MirrorAsset) =>
  a.source === "upload" &&
  MIRROR_MIME.includes(a.mime_type ?? "") &&
  (a.storage_provider === "drive" ? !!a.drive_file_id : !!a.file_path);

/** KCG ERP / Marketing / Assets / {Category}[ / Archived], with the category's current name. */
export function mirrorFolder(categoryLabel: string | null | undefined, archived: boolean): string[] {
  const cat = cleanName(categoryLabel, 60) || UNCATEGORIZED;
  return [...MIRROR_ROOT, cat, ...(archived ? [ARCHIVED] : [])];
}
export const folderKey = (segments: readonly string[]) => segments.join("/");

/** "{asset title}.{ext}" in the allowed characters. */
export function mirrorFileName(a: Pick<MirrorAsset, "title" | "mime_type" | "file_path">): string {
  const ext = /\.([A-Za-z0-9]{1,10})$/.exec(a.file_path ?? "")?.[1]?.toLowerCase() ?? UPLOAD_MIME[a.mime_type ?? ""]?.extension ?? "bin";
  return `${cleanName(a.title, 150) || "Asset"}.${ext}`;
}

export type MirrorAction =
  | { kind: "copy"; asset: MirrorAsset; folder: string[]; name: string }
  | { kind: "adopt"; asset: MirrorAsset; folder: string[]; name: string } // a Drive-stored original: organized in place, never copied twice
  | { kind: "update"; asset: MirrorAsset; row: MirrorRow; folder: string[]; name: string; move: boolean; rename: boolean }
  | { kind: "skip"; asset: MirrorAsset; reason: string };

/** Everything a sync has to do, from the assets, the mirror rows and the category names. */
export function planMirror(assets: readonly MirrorAsset[], rows: readonly MirrorRow[], labels: Readonly<Record<string, string>>): { actions: MirrorAction[]; unchanged: number } {
  const byAsset = new Map(rows.map((r) => [r.asset_id, r]));
  const actions: MirrorAction[] = [];
  let unchanged = 0;
  for (const a of assets) {
    if (!isMirrorable(a)) continue;
    const folder = mirrorFolder(a.category ? (labels[a.category] ?? a.category) : null, a.status === "archived");
    const name = mirrorFileName(a);
    const row = byAsset.get(a.id);
    if (a.storage_provider !== "drive" && Number(a.size_bytes ?? 0) > MIRROR_MAX_BYTES) {
      if (row?.status !== "skipped") actions.push({ kind: "skip", asset: a, reason: "Larger than the Drive copy limit (1 GB)." });
      else unchanged++;
      continue;
    }
    if (!row || !row.drive_file_id || row.status === "skipped" || (row.status === "failed" && !row.drive_file_id)) {
      if (row?.status === "failed" && row.attempts >= MIRROR_MAX_ATTEMPTS) {
        unchanged++;
        continue;
      }
      actions.push(a.storage_provider === "drive" ? { kind: "adopt", asset: a, folder, name } : { kind: "copy", asset: a, folder, name });
      continue;
    }
    const move = row.folder_path !== folderKey(folder);
    const rename = row.file_name !== name;
    if (move || rename || row.status === "failed") actions.push({ kind: "update", asset: a, row, folder, name, move: move || row.status === "failed", rename: rename || row.status === "failed" });
    else unchanged++;
  }
  return { actions, unchanged };
}

/** The confirmation before the first full copy: how many files and how much, and what will be skipped. */
export function previewMirror(plan: { actions: readonly MirrorAction[] }) {
  const copies = plan.actions.filter((x): x is Extract<MirrorAction, { kind: "copy" }> => x.kind === "copy");
  const adopted = plan.actions.filter((x) => x.kind === "adopt").length;
  const skipped = plan.actions.filter((x): x is Extract<MirrorAction, { kind: "skip" }> => x.kind === "skip");
  return {
    files: copies.length,
    bytes: copies.reduce((s, c) => s + Number(c.asset.size_bytes ?? 0), 0),
    already_in_drive: adopted,
    skipped: skipped.map((s) => ({ id: s.asset.id, title: s.asset.title, size_bytes: Number(s.asset.size_bytes ?? 0), reason: s.reason })),
  };
}
