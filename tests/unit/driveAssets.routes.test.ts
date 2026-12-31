// @vitest-environment node
/* eslint-disable @typescript-eslint/no-explicit-any -- fake Drive metadata */
// Large Ad Library files in Drive, against the real migrations in PGlite,
// with Google Drive and storage mocked (invented data, a random key made at
// test time): the session route (feature, MIME, size, origin, no token), the
// complete route (only this app's upload, same size and md5, naming rules,
// rejects go to the trash), the file route (206 ranges with the right
// headers, 401/403, unavailable connection, never a Drive URL), admin-only
// Drive links, signed URLs for Drive assets, and trash only for app files.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomBytes } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";

const h = vi.hoisted(() => ({ db: null as unknown, tokens: new Map<string, string>(), objects: new Map<string, Buffer>(), signedUploads: [] as string[], removed: [] as string[] }));
vi.mock("@/lib/supabaseAdmin", () => ({
  get supabaseAdmin() {
    const db = h.db as Record<string, unknown>;
    return {
      ...db,
      from: (db as { from: (t: string) => unknown }).from,
      rpc: (db as { rpc: (...a: unknown[]) => unknown }).rpc,
      storage: {
        from: () => ({
          createSignedUploadUrl: async (path: string) => {
            h.signedUploads.push(path);
            return { data: { path, token: "upload-token", signedUrl: `https://storage.example.test/upload/${path}` }, error: null };
          },
          createSignedUrl: async (path: string) => ({ data: { signedUrl: `https://storage.example.test/object/${path}` }, error: null }),
          remove: async (paths: string[]) => {
            h.removed.push(...paths);
            return { data: null, error: null };
          },
        }),
      },
      auth: { getUser: async (token: string) => ({ data: { user: h.tokens.has(token) ? { id: h.tokens.get(token) } : null }, error: h.tokens.has(token) ? null : { message: "bad token" } }) },
    };
  },
}));

import { POST as sessionRoute } from "@/app/api/ad-assets/drive-upload-session/route";
import { POST as completeRoute } from "@/app/api/ad-assets/drive-complete/route";
import { GET as fileRoute } from "@/app/api/ad-assets/[id]/file/route";
import { GET as linkRoute } from "@/app/api/ad-assets/[id]/drive-link/route";
import { POST as signedRoute } from "@/app/api/growth/marketing/assets/signed-urls/route";
import { setGoogleFetchForTests } from "@/lib/google/api";
import { setDriveSleepForTests } from "@/lib/google/drive";
import { clearAccessTokenCache } from "@/lib/google/connection";
import { setDriveAssetsConfigForTests, trashDriveAssetFile } from "@/lib/growth/driveAssetsServer";
import { encryptToken, googleConfigFrom, md5Hex, type GoogleConfig } from "@/lib/google/pure";
import { addEmployee, applyPolicies, asOwner, createAccessDb, migration } from "./helpers/accessDb";
import { pgliteSupabase } from "./helpers/pgliteSupabase";

const MB = 1024 * 1024;
const KEY = randomBytes(32);
const ENV = { GOOGLE_CLIENT_ID: "client-id.example.test", GOOGLE_CLIENT_SECRET: "client-secret-test", GOOGLE_TOKEN_ENCRYPTION_KEY: KEY.toString("base64"), ERP_BASE_URL: "https://erp.example.test" };
const CFG = (googleConfigFrom(ENV, ENV.ERP_BASE_URL) as { ok: true; config: GoogleConfig }).config;
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, ...Buffer.from("JFIF poster bytes")]);

let pg: PGlite;
const q = async <T = Record<string, unknown>>(sql: string, p: unknown[] = []) => (await pg.query<T>(sql, p)).rows;

// --- Fake Drive -----------------------------------------------------------------------------------
type DFile = { id: string; name: string; parents: string[]; mimeType: string; bytes: Buffer; size: number; appProperties?: Record<string, string>; trashed: boolean; folder: boolean };
const g = {
  files: [] as DFile[],
  sessions: new Map<string, { meta: Record<string, any>; origin: string | null; size: number }>(),
  calls: [] as Array<{ method: string; url: string; headers: Headers }>,
  n: 0,
};
const json = (b: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json", ...headers } });
const bodyText = (init?: RequestInit) => (init?.body == null ? "" : typeof init.body === "string" ? init.body : Buffer.from(init.body as Uint8Array).toString());
async function fakeGoogle(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(String(input));
  const method = init?.method ?? "GET";
  const headers = new Headers(init?.headers);
  g.calls.push({ method, url: url.href, headers });
  if (url.href.startsWith("https://oauth2.googleapis.com/token")) return json({ access_token: `access-${++g.n}`, expires_in: 3600 });
  if (url.pathname === "/drive/v3/files" && method === "GET") {
    const qy = url.searchParams.get("q") ?? "";
    const name = /name = '((?:[^'\\]|\\.)*)'/.exec(qy)?.[1];
    const parent = /'([^']+)' in parents/.exec(qy)?.[1];
    return json({ files: g.files.filter((f) => f.folder && f.name === name && f.parents.includes(parent!)).map((f) => ({ id: f.id })) });
  }
  if (url.pathname === "/drive/v3/files" && method === "POST") {
    const meta = JSON.parse(bodyText(init));
    const f: DFile = { id: `folder${++g.n}xxxxxxxx`, name: meta.name, parents: meta.parents ?? ["root"], mimeType: "folder", bytes: Buffer.alloc(0), size: 0, trashed: false, folder: true };
    g.files.push(f);
    return json({ id: f.id });
  }
  if (url.pathname === "/upload/drive/v3/files" && url.searchParams.get("uploadType") === "resumable") {
    const id = `sess${++g.n}`;
    g.sessions.set(id, { meta: JSON.parse(bodyText(init)), origin: headers.get("origin"), size: Number(headers.get("x-upload-content-length")) });
    return new Response(null, { status: 200, headers: { location: `https://upload.example.test/${id}` } });
  }
  if (url.pathname === "/drive/v3/about") return json({ storageQuota: { usage: String(3 * 1024 * MB), limit: String(15 * 1024 * MB) } });
  let m: RegExpExecArray | null;
  if ((m = /^\/drive\/v3\/files\/([^/]+)$/.exec(url.pathname))) {
    const f = g.files.find((x) => x.id === decodeURIComponent(m![1]));
    if (!f) return json({ error: { code: 404 } }, 404);
    if (method === "PATCH") {
      if (JSON.parse(bodyText(init)).trashed) f.trashed = true;
      return json({ id: f.id });
    }
    if (url.searchParams.get("alt") === "media") {
      const r = /bytes=(\d+)-(\d+)/.exec(headers.get("range") ?? "");
      if (r) return new Response(new Uint8Array(f.bytes.subarray(Number(r[1]), Number(r[2]) + 1)), { status: 206, headers: { "content-range": `bytes ${r[1]}-${r[2]}/${f.size}` } });
      return new Response(new Uint8Array(f.bytes), { status: 200 });
    }
    if (url.searchParams.get("fields") === "webViewLink") return json({ webViewLink: `https://drive.example.test/file/${f.id}/view` });
    return json({ id: f.id, name: f.name, size: String(f.size), mimeType: f.mimeType, md5Checksum: md5Hex(f.bytes), parents: f.parents, appProperties: f.appProperties, trashed: f.trashed });
  }
  return json({ error: "unexpected" }, 404);
}
/** What the browser does: upload the bytes to the session (here, directly into the fake Drive). */
function uploadToSession(sessionUrl: string, bytes: Buffer, over: Partial<DFile> = {}): DFile {
  const s = g.sessions.get(sessionUrl.split("/").pop()!)!;
  const f: DFile = { id: `file${++g.n}aaaaaaaaaa`, name: s.meta.name, parents: s.meta.parents, mimeType: s.meta.mimeType, bytes, size: s.size, appProperties: s.meta.appProperties, trashed: false, folder: false, ...over };
  g.files.push(f);
  return f;
}

const req = (path: string, opts: { token?: string; method?: string; body?: unknown; headers?: Record<string, string> } = {}) =>
  new Request(`https://erp.example.test${path}`, {
    method: opts.method ?? "GET",
    headers: { ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}), "content-type": "application/json", origin: "https://erp.example.test", ...(opts.headers ?? {}) },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
const params = (id: string) => ({ params: Promise.resolve({ id }) });
const META = { title: "Reel A - Morning routine", asset_type: "video", category: "other", context_label: "Reel" };
async function connect(on = true) {
  const enc = encryptToken("refresh-token-test", KEY);
  if (on) await q(`update google_connection set encrypted_refresh_token = $1, token_iv = $2, status = 'connected', granted_scopes = 'https://www.googleapis.com/auth/drive.file'`, [enc.ciphertext, enc.iv]);
  else await q(`update google_connection set encrypted_refresh_token = null, token_iv = null, status = 'disconnected'`);
  clearAccessTokenCache();
}
async function startAndUpload(bytes: Buffer, size = 50 * MB, extra: Partial<DFile> = {}) {
  const res = await sessionRoute(req("/api/ad-assets/drive-upload-session", { token: "t-mkt", method: "POST", body: { title: META.title, mime_type: "video/mp4", size_bytes: size, poster_size_bytes: JPEG.length } }));
  const s = await res.json();
  const file = uploadToSession(s.session_url, bytes, extra);
  return { s, file };
}
const complete = (body: Record<string, unknown>, token = "t-mkt") => completeRoute(req("/api/ad-assets/drive-complete", { token, method: "POST", body: { ...META, ...body } }));
async function driveAsset(bytes: Buffer) {
  const f: DFile = { id: `file${++g.n}bbbbbbbbbb`, name: "x.mp4", parents: ["p"], mimeType: "video/mp4", bytes, size: bytes.length, appProperties: { erpAdAsset: "n" }, trashed: false, folder: false };
  g.files.push(f);
  const [row] = await q<{ id: string }>(
    `insert into marketing_assets (title, asset_type, source, storage_provider, drive_file_id, drive_md5, mime_type, size_bytes, poster_path, category, context_label)
     values ('Reel B - Café', 'video', 'upload', 'drive', $1, $2, 'video/mp4', $3, 'assets/2026-12/drive-n.poster.jpg', 'other', 'Reel') returning id`,
    [f.id, md5Hex(bytes), bytes.length],
  );
  return { id: row.id, file: f };
}

beforeAll(async () => {
  for (const [k, v] of Object.entries(ENV)) vi.stubEnv(k, v);
  ({ pg } = await createAccessDb());
  const admin = (await addEmployee(pg, { roles: ["Admin"] })).userId;
  await applyPolicies(pg);
  await asOwner(pg);
  const staff = (await addEmployee(pg, { roles: [] })).userId;
  const mk = await addEmployee(pg, { roles: [] });
  const role = (await q<{ id: string }>(`insert into roles (name) values ('Marketing') returning id`))[0].id;
  await q(`insert into role_features (role_id, feature_key) values ($1, 'growth.marketing')`, [role]);
  await q(`insert into employee_roles (employee_id, role_id) values ($1, $2)`, [mk.accountId, role]);
  for (const f of ["formulation.sql", "procurement_suppliers.sql", "retail_invoices.sql", "marketing_sales.sql", "ad_library.sql", "marketing_assets_media.sql", "marketing_assets_mov.sql", "ad_library_drive_files.sql", "asset_categories.sql", "marketing_naming.sql", "google_workspace_archive.sql"]) await pg.exec(migration(f));
  await pg.exec(migration("ad_library_drive_files.sql")); // safe to run again
  await pg.exec(`grant all on all tables in schema public to service_role;`);
  h.db = pgliteSupabase(pg);
  h.tokens.set("t-admin", admin).set("t-staff", staff).set("t-mkt", mk.userId);
  setGoogleFetchForTests(fakeGoogle as typeof fetch);
  setDriveSleepForTests(async () => {});
  setDriveAssetsConfigForTests(() => CFG);
  // The poster check reads the first bytes of the stored JPG through a signed URL.
  vi.stubGlobal("fetch", async (u: string) => {
    const path = String(u).replace("https://storage.example.test/object/", "");
    const b = h.objects.get(path);
    return b ? new Response(new Uint8Array(b), { status: 206, headers: { "content-range": `bytes 0-${b.length - 1}/${b.length}` } }) : new Response(null, { status: 404 });
  });
}, 120_000);
afterAll(() => {
  setGoogleFetchForTests(null);
  setDriveSleepForTests(null);
  setDriveAssetsConfigForTests(null);
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});
beforeEach(async () => {
  await pg.exec(`delete from marketing_assets; delete from drive_folders;`);
  await connect();
  Object.assign(g, { files: [], calls: [], n: 0 });
  g.sessions.clear();
  h.objects.clear();
  h.signedUploads = [];
  h.removed = [];
});

describe("starting an upload", () => {
  it("needs the Ad Library (Marketing Hub) feature", async () => {
    expect((await sessionRoute(req("/api/ad-assets/drive-upload-session", { method: "POST", body: {} }))).status).toBe(401);
    expect((await sessionRoute(req("/api/ad-assets/drive-upload-session", { token: "t-staff", method: "POST", body: { title: "X", mime_type: "video/mp4", size_bytes: 50 * MB } }))).status).toBe(403);
    expect(g.calls).toEqual([]);
  });
  it("rejects a bad MIME type, a small file and an oversize one", async () => {
    const start = (body: Record<string, unknown>) => sessionRoute(req("/api/ad-assets/drive-upload-session", { token: "t-mkt", method: "POST", body: { title: "Clip", ...body } }));
    const bad = await start({ mime_type: "application/x-msdownload", size_bytes: 50 * MB });
    expect(bad.status).toBe(400);
    expect((await bad.json()).error).toMatch(/Only MP4, MOV and GIF/);
    expect((await start({ mime_type: "image/png", size_bytes: 50 * MB })).status).toBe(400);
    expect((await (await start({ mime_type: "video/mp4", size_bytes: 10 * MB })).json()).error).toMatch(/regular upload/);
    expect((await (await start({ mime_type: "video/mp4", size_bytes: 1024 * MB + 1 })).json()).error).toMatch(/up to 1 GB/);
    expect((await (await start({ title: "", mime_type: "video/mp4", size_bytes: 50 * MB })).json()).fields).toMatchObject({ title: expect.any(String) });
    expect(g.sessions.size).toBe(0);
  });
  it("creates a Drive session for this site's origin in KCG ERP / Marketing / Ad Library / year, with no token in the answer", async () => {
    const res = await sessionRoute(req("/api/ad-assets/drive-upload-session", { token: "t-mkt", method: "POST", body: { title: "Reel A", mime_type: "video/mp4", size_bytes: 50 * MB, poster_size_bytes: 2000 } }));
    expect(res.status).toBe(200);
    const s = await res.json();
    expect(s.session_url).toMatch(/^https:\/\/upload\.example\.test\//);
    expect(Object.keys(s).sort()).toEqual(["poster", "session_url", "ticket"]);
    expect(JSON.stringify(s)).not.toMatch(/access-\d|refresh-token-test|client-secret/);
    const [sess] = [...g.sessions.values()];
    expect(sess.origin).toBe("https://erp.example.test");
    expect(sess.meta).toMatchObject({ name: "Reel A.mp4", mimeType: "video/mp4", appProperties: { erpAdAsset: expect.any(String) } });
    const names = (id: string): string[] => {
      const f = g.files.find((x) => x.id === id);
      return f ? [...names(f.parents[0]), f.name] : [];
    };
    expect(names(sess.meta.parents[0])).toEqual(["KCG ERP", "Marketing", "Ad Library", String(new Date().getUTCFullYear())]);
    expect(h.signedUploads[0]).toMatch(/^assets\/\d{4}-\d{2}\/drive-.+\.poster\.jpg$/);
  });
});

describe("finishing an upload", () => {
  const bytes = Buffer.from("fake mp4 bytes for the test");
  it("saves the asset after checking Drive's metadata, with the poster", async () => {
    const { s, file } = await startAndUpload(bytes, bytes.length > 45 * MB ? bytes.length : 50 * MB, {});
    file.size = 50 * MB; // what Drive reports matches the session
    h.objects.set(s.poster.path, JPEG);
    const md5 = md5Hex(bytes);
    const res = await complete({ ticket: s.ticket, drive_file_id: file.id, md5, poster_uploaded: true, duration_seconds: 12.5, width: 1080, height: 1920 });
    expect(res.status).toBe(200);
    const { asset } = await res.json();
    expect(asset).toMatchObject({ title: META.title, storage_provider: "drive", file_path: null, mime_type: "video/mp4", size_bytes: 50 * MB, poster_path: s.poster.path });
    expect(asset).not.toHaveProperty("drive_file_id");
    expect((await q(`select drive_file_id, drive_md5 from marketing_assets`))[0]).toEqual({ drive_file_id: file.id, drive_md5: md5 });
  });
  it("rejects a file this upload didn't create, and leaves it alone", async () => {
    const { s } = await startAndUpload(bytes);
    const foreign: DFile = { id: "foreignfile00001", name: "x.mp4", parents: [g.sessions.values().next().value!.meta.parents[0]], mimeType: "video/mp4", bytes, size: 50 * MB, trashed: false, folder: false };
    g.files.push(foreign);
    const res = await complete({ ticket: s.ticket, drive_file_id: foreign.id, md5: md5Hex(bytes) });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/wasn't uploaded by the ERP/);
    expect(foreign.trashed).toBe(false);
    expect(await q(`select id from marketing_assets`)).toEqual([]);
  });
  it("rejects a size or md5 mismatch and moves the app's file to the trash", async () => {
    const a = await startAndUpload(bytes);
    a.file.size = 50 * MB - 1;
    const r1 = await complete({ ticket: a.s.ticket, drive_file_id: a.file.id, md5: md5Hex(bytes) });
    expect((await r1.json()).error).toMatch(/size doesn't match/);
    expect(a.file.trashed).toBe(true);
    const b = await startAndUpload(bytes);
    b.file.size = 50 * MB;
    const r2 = await complete({ ticket: b.s.ticket, drive_file_id: b.file.id, md5: "0".repeat(32) });
    expect((await r2.json()).error).toMatch(/checksum doesn't match/);
    expect(b.file.trashed).toBe(true);
    expect(h.removed).toContain(b.s.poster.path);
    expect(await q(`select id from marketing_assets`)).toEqual([]);
  });
  it("only the person who started it can finish it; the naming rules apply", async () => {
    const a = await startAndUpload(bytes);
    a.file.size = 50 * MB;
    expect((await (await complete({ ticket: a.s.ticket, drive_file_id: a.file.id, md5: md5Hex(bytes) }, "t-admin")).json()).error).toMatch(/expired or belongs to someone else/);
    expect((await complete({ ticket: a.s.ticket, drive_file_id: a.file.id, md5: md5Hex(bytes) }, "t-staff")).status).toBe(403);
    const r = await complete({ ticket: a.s.ticket, drive_file_id: a.file.id, md5: md5Hex(bytes), category: "other", context_label: "" });
    expect(r.status).toBe(400);
    expect(await q(`select id from marketing_assets`)).toEqual([]);
  });
});

describe("serving the file", () => {
  const bytes = randomBytes(20 * MB + 123);
  it("206 for ranges with the right headers, the range passed to Drive, capped at 8 MB", async () => {
    const { id } = await driveAsset(bytes);
    const res = await fileRoute(req(`/api/ad-assets/${id}/file`, { token: "t-mkt", headers: { range: "bytes=0-" } }), params(id));
    expect(res.status).toBe(206);
    expect(res.headers.get("content-range")).toBe(`bytes 0-${8 * MB - 1}/${bytes.length}`);
    expect(res.headers.get("content-length")).toBe(String(8 * MB));
    expect(res.headers.get("accept-ranges")).toBe("bytes");
    expect(res.headers.get("content-type")).toBe("video/mp4");
    expect(res.headers.get("cache-control")).toMatch(/^private/);
    const body = Buffer.from(await res.arrayBuffer());
    expect(body.equals(bytes.subarray(0, 8 * MB))).toBe(true);
    expect(g.calls.find((c) => c.url.includes("alt=media"))!.headers.get("range")).toBe(`bytes=0-${8 * MB - 1}`);
    const tail = await fileRoute(req(`/api/ad-assets/${id}/file`, { token: "t-mkt", headers: { range: "bytes=-100" } }), params(id));
    expect(Buffer.from(await tail.arrayBuffer()).equals(bytes.subarray(bytes.length - 100))).toBe(true);
    expect((await fileRoute(req(`/api/ad-assets/${id}/file`, { token: "t-mkt", headers: { range: "bytes=999999999-" } }), params(id))).status).toBe(416);
  });
  it("a download is the whole file, named after the asset; never a Drive URL anywhere", async () => {
    const { id } = await driveAsset(bytes);
    const res = await fileRoute(req(`/api/ad-assets/${id}/file?download=1`, { token: "t-mkt" }), params(id));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toBe(`attachment; filename="Reel B - Cafe.mp4"; filename*=UTF-8''${encodeURIComponent("Reel B - Café.mp4")}`);
    expect(res.headers.get("content-length")).toBe(String(bytes.length));
    for (const [, v] of res.headers) expect(v).not.toMatch(/googleapis|drive\.example|drive\.google/);
  });
  it("401 signed out, 403 without the feature", async () => {
    const { id } = await driveAsset(bytes);
    expect((await fileRoute(req(`/api/ad-assets/${id}/file`), params(id))).status).toBe(401);
    expect((await fileRoute(req(`/api/ad-assets/${id}/file`, { token: "t-staff" }), params(id))).status).toBe(403);
  });
  it("while Google isn't connected: a clear 503 message, nothing breaks", async () => {
    const { id } = await driveAsset(bytes);
    await connect(false);
    const res = await fileRoute(req(`/api/ad-assets/${id}/file`, { token: "t-mkt" }), params(id));
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "Original file unavailable: ask an admin to reconnect Google.", unavailable: true });
  });
  it("Open in Drive is for admins only", async () => {
    const { id, file } = await driveAsset(bytes);
    expect((await linkRoute(req(`/api/ad-assets/${id}/drive-link`, { token: "t-mkt" }), params(id))).status).toBe(403);
    expect(await (await linkRoute(req(`/api/ad-assets/${id}/drive-link`, { token: "t-admin" }), params(id))).json()).toEqual({ url: `https://drive.example.test/file/${file.id}/view` });
  });
});

describe("signed URLs and small files", () => {
  it("Drive assets: the poster from storage, the original through the ERP route; storage assets unchanged", async () => {
    const { id } = await driveAsset(Buffer.from("x"));
    const [small] = await q<{ id: string }>(`insert into marketing_assets (title, asset_type, source, file_path, mime_type, size_bytes, category, context_label) values ('Small', 'video', 'upload', 'assets/2026-12/00000000-0000-0000-0000-000000000001.mp4', 'video/mp4', 1000, 'other', 'Reel') returning id`);
    const call = async (body: Record<string, unknown>) => (await signedRoute(req("/api/growth/marketing/assets/signed-urls", { token: "t-mkt", method: "POST", body }))).json();
    const orig = await call({ ids: [id, small.id] });
    expect(orig.urls[id]).toBe(`/api/ad-assets/${id}/file`);
    expect(orig.urls[small.id]).toBe("https://storage.example.test/object/assets/2026-12/00000000-0000-0000-0000-000000000001.mp4");
    expect(orig.drive_unavailable).toBe(false);
    expect((await call({ ids: [id], download: true })).urls[id]).toBe(`/api/ad-assets/${id}/file?download=1`);
    expect((await call({ ids: [id], variant: "thumb" })).urls[id]).toBe("https://storage.example.test/object/assets/2026-12/drive-n.poster.jpg");
    await connect(false);
    expect((await call({ ids: [id] })).drive_unavailable).toBe(true);
    expect((await call({ ids: [small.id] })).drive_unavailable).toBe(false);
  });
});

describe("delete housekeeping", () => {
  it("moves the file to the trash only when this app created it", async () => {
    const { file } = await driveAsset(Buffer.from("x"));
    expect(await trashDriveAssetFile(h.db, { storage_provider: "drive", drive_file_id: file.id })).toBe(true);
    expect(file.trashed).toBe(true);
    const foreign: DFile = { id: "foreignfile00002", name: "y.mp4", parents: ["p"], mimeType: "video/mp4", bytes: Buffer.from("y"), size: 1, trashed: false, folder: false };
    g.files.push(foreign);
    expect(await trashDriveAssetFile(h.db, { storage_provider: "drive", drive_file_id: foreign.id })).toBe(false);
    expect(foreign.trashed).toBe(false);
    expect(await trashDriveAssetFile(h.db, { storage_provider: "supabase", drive_file_id: null })).toBe(false);
  });
});
