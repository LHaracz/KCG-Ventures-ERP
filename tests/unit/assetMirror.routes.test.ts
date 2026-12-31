// @vitest-environment node
/* eslint-disable @typescript-eslint/no-explicit-any -- fake Drive request bodies */
// The asset mirror against the real migrations in PGlite, with Google Drive
// and storage mocked (invented data, a random key made at test time): the
// preview and confirmation, verified copies into category folders, shortcuts
// for Drive-stored originals, moves and renames without re-uploading,
// Archived folders, a checksum mismatch, disconnected Google (the ERP keeps
// working, the mirror catches up), one sync at a time without duplicate
// folders, admin-only routes, the save hook route and the cron's secret.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";

const h = vi.hoisted(() => ({ db: null as unknown, tokens: new Map<string, string>(), storageRemoved: [] as string[] }));
vi.mock("@/lib/supabaseAdmin", () => ({
  get supabaseAdmin() {
    const db = h.db as Record<string, unknown>;
    return {
      ...db,
      from: (db as { from: (t: string) => unknown }).from,
      rpc: (db as { rpc: (...a: unknown[]) => unknown }).rpc,
      storage: { from: () => ({ remove: async (p: string[]) => void h.storageRemoved.push(...p) }) },
      auth: { getUser: async (token: string) => ({ data: { user: h.tokens.has(token) ? { id: h.tokens.get(token) } : null }, error: h.tokens.has(token) ? null : { message: "bad token" } }) },
    };
  },
}));

import { GET as statusRoute, PUT as enableRoute } from "@/app/api/google/asset-mirror/route";
import { POST as previewRoute } from "@/app/api/google/asset-mirror/preview/route";
import { POST as startRoute } from "@/app/api/google/asset-mirror/start/route";
import { POST as runRoute } from "@/app/api/google/asset-mirror/run/route";
import { POST as syncRoute } from "@/app/api/google/asset-mirror/sync/route";
import { GET as cronRoute } from "@/app/api/cron/asset-mirror/route";
import { setGoogleFetchForTests } from "@/lib/google/api";
import { setDriveSleepForTests } from "@/lib/google/drive";
import { clearAccessTokenCache } from "@/lib/google/connection";
import { runMirror, setAssetMirrorDepsForTests, setMirrorFetchForTests } from "@/lib/growth/assetMirrorServer";
import { updateAsset } from "@/lib/growth/marketingService";
import { encryptToken, googleConfigFrom, md5Hex, type GoogleConfig } from "@/lib/google/pure";
import { addEmployee, applyPolicies, asOwner, createAccessDb, migration } from "./helpers/accessDb";
import { pgliteSupabase } from "./helpers/pgliteSupabase";

const MB = 1024 * 1024;
const KEY = randomBytes(32);
const ENV = { GOOGLE_CLIENT_ID: "client-id.example.test", GOOGLE_CLIENT_SECRET: "client-secret-test", GOOGLE_TOKEN_ENCRYPTION_KEY: KEY.toString("base64"), ERP_BASE_URL: "https://erp.example.test", CRON_SECRET: "cron-secret-test-value" };
const CFG = (googleConfigFrom(ENV, ENV.ERP_BASE_URL) as { ok: true; config: GoogleConfig }).config;

let pg: PGlite;
const q = async <T = Record<string, unknown>>(sql: string, p: unknown[] = []) => (await pg.query<T>(sql, p)).rows;

// --- Fake Drive and storage ---------------------------------------------------------------------
type DFile = { id: string; name: string; parents: string[]; mimeType: string; bytes: Buffer; trashed: boolean; appProperties?: Record<string, string>; shortcutTo?: string };
const g = { files: [] as DFile[], sessions: new Map<string, { meta: any; size: number; chunks: Buffer[] }>(), calls: [] as string[], badMd5: 0, n: 0 };
const stored = new Map<string, Buffer>();
const json = (b: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json", ...headers } });
const body = (init?: RequestInit) => (init?.body == null ? Buffer.alloc(0) : typeof init.body === "string" ? Buffer.from(init.body) : Buffer.from(init.body as Uint8Array));
async function fakeGoogle(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(String(input));
  const method = init?.method ?? "GET";
  const hd = new Headers(init?.headers);
  g.calls.push(`${method} ${url.host}${url.pathname}${url.search.includes("Parents") ? " move" : ""}`);
  if (url.href.startsWith("https://oauth2.googleapis.com/token")) return json({ access_token: `access-${++g.n}`, expires_in: 3600 });
  if (url.pathname === "/drive/v3/files" && method === "GET") {
    const qy = url.searchParams.get("q") ?? "";
    const name = /name = '((?:[^'\\]|\\.)*)'/.exec(qy)?.[1];
    const parent = /'([^']+)' in parents/.exec(qy)?.[1];
    await new Promise((r) => setTimeout(r, 3));
    return json({ files: g.files.filter((f) => f.mimeType === "application/vnd.google-apps.folder" && f.name === name && f.parents.includes(parent!)).map((f) => ({ id: f.id })) });
  }
  if (url.pathname === "/drive/v3/files" && method === "POST") {
    const meta = JSON.parse(body(init).toString());
    await new Promise((r) => setTimeout(r, 3));
    const f: DFile = { id: `${meta.mimeType.endsWith("shortcut") ? "shortcut" : "folder"}-${++g.n}`, name: meta.name, parents: meta.parents ?? ["root"], mimeType: meta.mimeType, bytes: Buffer.alloc(0), trashed: false, appProperties: meta.appProperties, shortcutTo: meta.shortcutDetails?.targetId };
    g.files.push(f);
    return json({ id: f.id });
  }
  if (url.pathname === "/upload/drive/v3/files" && url.searchParams.get("uploadType") === "resumable") {
    const id = `session-${++g.n}`;
    g.sessions.set(id, { meta: JSON.parse(body(init).toString()), size: Number(hd.get("X-Upload-Content-Length")), chunks: [] });
    return new Response(null, { status: 200, headers: { location: `https://upload.example.test/${id}` } });
  }
  if (url.host === "upload.example.test" && method === "PUT") {
    const s = g.sessions.get(url.pathname.slice(1))!;
    s.chunks.push(body(init));
    const got = Buffer.concat(s.chunks);
    if (got.length < s.size) return new Response(null, { status: 308, headers: { range: `bytes=0-${got.length - 1}` } });
    const f: DFile = { id: `copy-${++g.n}`, name: s.meta.name, parents: s.meta.parents, mimeType: s.meta.mimeType, bytes: got, trashed: false, appProperties: s.meta.appProperties };
    g.files.push(f);
    const bad = g.badMd5 > 0;
    if (bad) g.badMd5--;
    return json({ id: f.id, md5Checksum: bad ? "0".repeat(32) : md5Hex(got) });
  }
  let m: RegExpExecArray | null;
  if ((m = /^\/drive\/v3\/files\/([^/]+)$/.exec(url.pathname))) {
    const f = g.files.find((x) => x.id === decodeURIComponent(m![1]));
    if (!f) return json({ error: { code: 404 } }, 404);
    if (method === "PATCH") {
      const b = JSON.parse(body(init).toString() || "{}");
      if (b.trashed) f.trashed = true;
      if (b.name) f.name = b.name;
      const add = url.searchParams.get("addParents");
      const rem = url.searchParams.get("removeParents");
      if (rem) f.parents = f.parents.filter((p) => !rem.split(",").includes(p));
      if (add) f.parents.push(add);
      return json({ id: f.id });
    }
    return json({ parents: f.parents, trashed: f.trashed });
  }
  return json({ error: "unexpected" }, 404);
}
const pathOf = (id: string): string[] => {
  const f = g.files.find((x) => x.id === id);
  return f ? [...pathOf(f.parents[0]), f.name] : [];
};
const copies = () => g.files.filter((f) => f.id.startsWith("copy-") && !f.trashed);
const uploads = () => g.calls.filter((c) => c.includes("uploadType") || c.startsWith("POST www.googleapis.com/upload")).length;

const req = (path: string, opts: { token?: string; method?: string; body?: unknown; auth?: string } = {}) =>
  new Request(`https://erp.example.test${path}`, {
    method: opts.method ?? "GET",
    headers: { ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}), ...(opts.auth ? { authorization: opts.auth } : {}), "content-type": "application/json" },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
async function connect(on = true) {
  const enc = encryptToken("refresh-token-test", KEY);
  if (on) await q(`update google_connection set encrypted_refresh_token = $1, token_iv = $2, status = 'connected', granted_scopes = 'https://www.googleapis.com/auth/drive.file'`, [enc.ciphertext, enc.iv]);
  else await q(`update google_connection set encrypted_refresh_token = null, token_iv = null, status = 'disconnected'`);
  clearAccessTokenCache();
}
async function addStored(title: string, category: string | null, mime: string, bytes: Buffer, status = "ready") {
  const ext = { "image/png": "png", "application/pdf": "pdf", "image/heic": "heic", "video/mp4": "mp4" }[mime] ?? "bin";
  const path = `assets/2026-12/${randomBytes(4).toString("hex")}-0000-4000-8000-000000000000.${ext}`;
  stored.set(path, bytes);
  const [r] = await q<{ id: string }>(
    `insert into marketing_assets (title, asset_type, source, file_path, mime_type, size_bytes, category, context_label, status) values ($1, 'photo', 'upload', $2, $3, $4, $5, $6, $7) returning id`,
    [title, path, mime, bytes.length, category, category === "other" ? "Test" : null, status],
  );
  return r.id;
}
const enabled = () => q(`update asset_mirror_settings set enabled = true, confirmed_at = now()`);
const run = () => runMirror(h.db);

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
  for (const f of ["formulation.sql", "procurement_suppliers.sql", "retail_invoices.sql", "marketing_sales.sql", "ad_library.sql", "marketing_assets_media.sql", "marketing_assets_mov.sql", "ad_library_drive_files.sql", "asset_categories.sql", "marketing_naming.sql", "google_workspace_archive.sql", "asset_drive_mirror.sql"]) await pg.exec(migration(f));
  await pg.exec(migration("asset_drive_mirror.sql")); // safe to run again
  await pg.exec(`grant all on all tables in schema public to service_role;`);
  h.db = pgliteSupabase(pg);
  h.tokens.set("t-admin", admin).set("t-staff", staff).set("t-mkt", mk.userId);
  setGoogleFetchForTests(fakeGoogle as typeof fetch);
  setDriveSleepForTests(async () => {});
  setAssetMirrorDepsForTests({
    config: () => CFG,
    readStorage: async (_db, path, start, length) => {
      const b = stored.get(path);
      if (!b) throw new Error("missing");
      return b.subarray(start, start + length);
    },
  });
}, 120_000);
afterAll(() => {
  setGoogleFetchForTests(null);
  setDriveSleepForTests(null);
  setAssetMirrorDepsForTests(null);
  setMirrorFetchForTests(null);
  vi.unstubAllEnvs();
});
beforeEach(async () => {
  await pg.exec(`delete from asset_drive_mirror; delete from marketing_assets; delete from drive_folders;
    update asset_mirror_settings set enabled = false, confirmed_at = null, lease_until = null, dirty_at = null, last_run_at = null, last_result = null;`);
  await connect();
  Object.assign(g, { files: [], calls: [], badMd5: 0, n: 0 });
  g.sessions.clear();
  stored.clear();
  h.storageRemoved = [];
});

describe("the first full copy", () => {
  it("previews the count, size and skips; starting needs an admin and a confirmation", async () => {
    await addStored("Hero A", "product", "image/png", randomBytes(3000));
    await addStored("Spec Sheet", "other", "application/pdf", randomBytes(5000));
    await q(`insert into marketing_assets (title, asset_type, source, url, category, context_label) values ('Reel link', 'video', 'link', 'https://video.example.test/a', 'other', 'Reel')`);
    await q(`insert into marketing_assets (title, asset_type, source, storage_provider, drive_file_id, drive_md5, mime_type, size_bytes, category) values ('Big reel', 'video', 'upload', 'drive', 'orig-1', $1, 'video/mp4', 600000000, 'product')`, ["a".repeat(32)]);
    expect((await previewRoute(req("/api/google/asset-mirror/preview", { token: "t-mkt", method: "POST" }))).status).toBe(403);
    const p = await (await previewRoute(req("/api/google/asset-mirror/preview", { token: "t-admin", method: "POST" }))).json();
    expect(p).toEqual({ files: 2, bytes: 8000, already_in_drive: 1, skipped: [] });
    expect(g.calls.filter((c) => !c.includes("oauth2"))).toEqual([]); // the preview copies nothing
    expect((await startRoute(req("/api/google/asset-mirror/start", { token: "t-admin", method: "POST", body: {} }))).status).toBe(400);
    expect((await startRoute(req("/api/google/asset-mirror/start", { token: "t-mkt", method: "POST", body: { confirm: true } }))).status).toBe(403);
    expect((await enableRoute(req("/api/google/asset-mirror", { token: "t-admin", method: "PUT", body: { enabled: true } }))).status).toBe(409);
    expect((await startRoute(req("/api/google/asset-mirror/start", { token: "t-admin", method: "POST", body: { confirm: true } }))).status).toBe(200);
    expect((await q(`select enabled from asset_mirror_settings`))[0].enabled).toBe(true);
  });

  it("copies each file into its category folder and keeps it only when the checksum matches; links aren't copied", async () => {
    const png = randomBytes(9 * MB + 17); // more than one 8 MB piece
    const pdf = randomBytes(4000);
    await addStored("Hero A", "product", "image/png", png);
    await addStored("Spec Sheet", null, "application/pdf", pdf);
    await q(`insert into marketing_assets (title, asset_type, source, url, category, context_label) values ('Reel link', 'video', 'link', 'https://video.example.test/a', 'other', 'Reel')`);
    await enabled();
    const r = await (await runRoute(req("/api/google/asset-mirror/run", { token: "t-admin", method: "POST" }))).json();
    expect(r).toMatchObject({ status: "ok", result: { copied: 2, failed: 0, remaining: 0 } });
    const c = copies();
    expect(c.map((f) => [pathOf(f.id).join("/"), createHash("md5").update(f.bytes).digest("hex")]).sort()).toEqual(
      [
        ["KCG ERP/Marketing/Assets/Product/Hero A.png", md5Hex(png)],
        ["KCG ERP/Marketing/Assets/Uncategorized/Spec Sheet.pdf", md5Hex(pdf)],
      ].sort(),
    );
    expect(c.every((f) => f.appProperties?.erpAssetMirror)).toBe(true);
    expect((await q(`select status from asset_drive_mirror order by status`)).map((x) => x.status)).toEqual(["synced", "synced"]);
    expect(h.storageRemoved).toEqual([]); // originals untouched
  });

  it("a Drive-stored original gets a shortcut in its category folder; the original never moves", async () => {
    g.files.push({ id: "orig-1", name: "Big reel.mp4", parents: ["ad-library-2026"], mimeType: "video/mp4", bytes: Buffer.alloc(1), trashed: false, appProperties: { erpAdAsset: "n" } });
    await q(`insert into marketing_assets (title, asset_type, source, storage_provider, drive_file_id, drive_md5, mime_type, size_bytes, category) values ('Big reel', 'video', 'upload', 'drive', 'orig-1', $1, 'video/mp4', 600000000, 'product')`, ["a".repeat(32)]);
    await enabled();
    expect((await run()).result).toMatchObject({ shortcuts: 1, copied: 0 });
    const sc = g.files.find((f) => f.shortcutTo === "orig-1")!;
    expect(pathOf(sc.id).join("/")).toBe("KCG ERP/Marketing/Assets/Product/Big reel.mp4");
    expect(g.files.find((f) => f.id === "orig-1")!.parents).toEqual(["ad-library-2026"]);
    expect(uploads()).toBe(0);
  });

  it("files over the limit are skipped and reported", async () => {
    // Storage uploads stop at 200 MB today, so the 1 GB skip is simulated with the size rule lifted for this test.
    const id = await addStored("Huge", "product", "image/png", randomBytes(10));
    await pg.exec(`alter table marketing_assets drop constraint marketing_assets_source_ok`);
    try {
      await q(`update marketing_assets set size_bytes = $2 where id = $1`, [id, 1024 * MB + 1]);
      await enabled();
      expect((await run()).result).toMatchObject({ skipped: 1, copied: 0 });
      const st = await (await statusRoute(req("/api/google/asset-mirror", { token: "t-admin" }))).json();
      expect(st.skipped).toEqual([{ asset_id: id, title: "Huge", size_bytes: 1024 * MB + 1, error: "Larger than the Drive copy limit (1 GB)." }]);
    } finally {
      await pg.exec(`delete from asset_drive_mirror; delete from marketing_assets;`);
      await pg.exec(migration("ad_library_drive_files.sql")); // puts the rule back
    }
  });
});

describe("keeping it in sync", () => {
  it("renames, category changes, archive and restore move or rename the copy, never re-upload it", async () => {
    const id = await addStored("Hero A", "product", "image/png", randomBytes(2000));
    await enabled();
    await run();
    const [copy] = copies();
    const before = uploads();
    await updateAsset(h.db, id, { title: "Hero A v2" });
    await run();
    expect(pathOf(copy.id).join("/")).toBe("KCG ERP/Marketing/Assets/Product/Hero A v2.png");
    await q(`update marketing_assets set category = 'market' where id = $1`, [id]);
    await run();
    expect(pathOf(copy.id).join("/")).toBe("KCG ERP/Marketing/Assets/Markets/Hero A v2.png");
    await updateAsset(h.db, id, { status: "archived" });
    await run();
    expect(pathOf(copy.id).join("/")).toBe("KCG ERP/Marketing/Assets/Markets/Archived/Hero A v2.png");
    await q(`update marketing_assets set category = 'other', context_label = 'Test' where id = $1`, [id]);
    await run();
    expect(pathOf(copy.id).join("/")).toBe("KCG ERP/Marketing/Assets/Other/Archived/Hero A v2.png");
    await updateAsset(h.db, id, { status: "ready" });
    await run();
    expect(pathOf(copy.id).join("/")).toBe("KCG ERP/Marketing/Assets/Other/Hero A v2.png");
    expect(uploads()).toBe(before); // no re-upload, ever
    expect(copy.trashed).toBe(false); // archiving never trashes
    expect(copies()).toHaveLength(1);
  });

  it("a checksum mismatch trashes only that bad copy and records a failure; the next sync copies it again", async () => {
    await addStored("Hero A", "product", "image/png", randomBytes(2000));
    await enabled();
    g.badMd5 = 1;
    expect((await run()).result).toMatchObject({ failed: 1, copied: 0 });
    expect(g.files.filter((f) => f.id.startsWith("copy-")).map((f) => f.trashed)).toEqual([true]);
    expect((await q(`select status, attempts, last_error from asset_drive_mirror`))[0]).toMatchObject({ status: "failed", attempts: 1, last_error: "Drive's checksum didn't match the copy." });
    expect((await run()).result).toMatchObject({ copied: 1, failed: 0 });
    expect(copies()).toHaveLength(1);
  });

  it("while Google is disconnected nothing happens and asset saves work; it catches up after reconnecting", async () => {
    const id = await addStored("Hero A", "product", "image/png", randomBytes(2000));
    await enabled();
    await run();
    await connect(false);
    g.calls = [];
    await updateAsset(h.db, id, { title: "Hero A renamed offline" });
    expect((await q(`select title from marketing_assets where id = $1`, [id]))[0].title).toBe("Hero A renamed offline");
    expect((await run()).status).toBe("not_connected");
    expect(g.calls).toEqual([]);
    await connect(true);
    expect((await run()).result).toMatchObject({ renamed: 1 });
    expect(pathOf(copies()[0].id).at(-1)).toBe("Hero A renamed offline.png");
  });

  it("one sync at a time, and no duplicate folders or copies", async () => {
    for (let i = 0; i < 4; i++) await addStored(`Hero ${i}`, "product", "image/png", randomBytes(500));
    await enabled();
    const outs = await Promise.all([run(), run(), run()]);
    expect(outs.filter((o) => o.status === "busy").length).toBe(2);
    expect(copies()).toHaveLength(4);
    const folders = g.files.filter((f) => f.mimeType.endsWith("folder")).map((f) => pathOf(f.id).join("/"));
    expect(new Set(folders).size).toBe(folders.length);
  });

  it("a copy deleted in Drive is made again", async () => {
    await addStored("Hero A", "product", "image/png", randomBytes(500));
    await enabled();
    await run();
    g.files = g.files.filter((f) => !f.id.startsWith("copy-"));
    await q(`update marketing_assets set title = 'Hero A again'`);
    expect((await run()).result).toMatchObject({ copied: 1 });
    expect(copies()).toHaveLength(1);
  });
});

describe("routes", () => {
  it("the save hook: Marketing Hub only, no body, 204; marks the change and does nothing while the mirror is off", async () => {
    await addStored("Hero A", "product", "image/png", randomBytes(500));
    expect((await syncRoute(req("/api/google/asset-mirror/sync", { method: "POST" }))).status).toBe(401);
    expect((await syncRoute(req("/api/google/asset-mirror/sync", { token: "t-staff", method: "POST" }))).status).toBe(403);
    const res = await syncRoute(req("/api/google/asset-mirror/sync", { token: "t-mkt", method: "POST" }));
    expect(res.status).toBe(204);
    expect((await q(`select dirty_at from asset_mirror_settings`))[0].dirty_at).not.toBeNull();
    await new Promise((r) => setTimeout(r, 20));
    expect(copies()).toHaveLength(0);
    await enabled();
    expect((await syncRoute(req("/api/google/asset-mirror/sync", { token: "t-mkt", method: "POST" }))).status).toBe(204);
    for (let i = 0; i < 50 && copies().length === 0; i++) await new Promise((r) => setTimeout(r, 20));
    expect(copies()).toHaveLength(1);
  });
  it("admin-only status, run, pause; the cron needs its secret", async () => {
    for (const r of [
      statusRoute(req("/api/google/asset-mirror", { token: "t-mkt" })),
      runRoute(req("/api/google/asset-mirror/run", { token: "t-mkt", method: "POST" })),
      enableRoute(req("/api/google/asset-mirror", { token: "t-mkt", method: "PUT", body: { enabled: false } })),
    ])
      expect((await r).status).toBe(403);
    expect((await cronRoute(req("/api/cron/asset-mirror"))).status).toBe(401);
    expect((await cronRoute(req("/api/cron/asset-mirror", { auth: "Bearer wrong" }))).status).toBe(401);
    expect((await cronRoute(req("/api/cron/asset-mirror", { auth: `Bearer ${ENV.CRON_SECRET}` }))).status).toBe(202);
    const st = await (await statusRoute(req("/api/google/asset-mirror", { token: "t-admin" }))).json();
    expect(JSON.stringify(st)).not.toMatch(/refresh-token-test|client-secret|token_iv/);
  });
});
