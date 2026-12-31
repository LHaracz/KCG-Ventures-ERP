// @vitest-environment node
// Google Workspace routes and the Drive archive against the real migrations
// in PGlite, with Google mocked (a fake token endpoint and Drive; invented
// data, example.test addresses, a random encryption key made at test time).
// Connect and callback (state, admin only), refresh and invalid_grant,
// folders without duplicates under concurrency, checksum mismatches retried,
// toggles off means no upload, the retry cron's secret, and backfill chunks.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomBytes } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";

const h = vi.hoisted(() => ({ db: null as unknown, tokens: new Map<string, string>() }));
vi.mock("@/lib/supabaseAdmin", () => ({
  get supabaseAdmin() {
    const db = h.db as Record<string, unknown>;
    return { ...db, from: (db as { from: (t: string) => unknown }).from, rpc: (db as { rpc: (...a: unknown[]) => unknown }).rpc, auth: { getUser: async (token: string) => ({ data: { user: h.tokens.has(token) ? { id: h.tokens.get(token) } : null }, error: h.tokens.has(token) ? null : { message: "bad token" } }) } };
  },
}));

import { GET as connectRoute } from "@/app/api/google/connect/route";
import { GET as callbackRoute } from "@/app/api/google/callback/route";
import { POST as disconnectRoute } from "@/app/api/google/disconnect/route";
import { GET as statusRoute } from "@/app/api/google/status/route";
import { PUT as settingsRoute } from "@/app/api/google/archive/settings/route";
import { GET as cronRoute } from "@/app/api/cron/drive-retry/route";
import { setGoogleFetchForTests } from "@/lib/google/api";
import { clearAccessTokenCache, getAccessToken } from "@/lib/google/connection";
import { ensureFolderPath, setDriveSleepForTests, uploadPdf } from "@/lib/google/drive";
import { archiveDocument, backfillChunk, retryArchives, setArchiveConfigForTests, setArchiveQueueForTests, type ArchiveDoc, type QueueStore, type Regenerators } from "@/lib/google/archive";
import { googleConfigFrom, md5Hex, type GoogleConfig } from "@/lib/google/pure";
import { addEmployee, applyPolicies, asOwner, createAccessDb, migration } from "./helpers/accessDb";
import { pgliteSupabase } from "./helpers/pgliteSupabase";

const KEY = randomBytes(32);
const ENV = { GOOGLE_CLIENT_ID: "client-id.example.test", GOOGLE_CLIENT_SECRET: "client-secret-test", GOOGLE_TOKEN_ENCRYPTION_KEY: KEY.toString("base64"), ERP_BASE_URL: "https://erp.example.test", CRON_SECRET: "cron-secret-test-value" };
const CFG = (googleConfigFrom(ENV, ENV.ERP_BASE_URL) as { ok: true; config: GoogleConfig }).config;

let pg: PGlite;
let adminUser: string;
let staffUser: string;
const q = async <T = Record<string, unknown>>(sql: string, p: unknown[] = []) => (await pg.query<T>(sql, p)).rows;

// --- Fake Google -----------------------------------------------------------------------------
type FakeFile = { id: string; name: string; parents: string[]; folder: boolean; appProperties?: Record<string, string>; md5?: string };
const g = {
  files: [] as FakeFile[],
  calls: [] as string[],
  refreshMode: "ok" as "ok" | "invalid_grant" | "server",
  exchange: { refresh_token: "refresh-token-test" as string | undefined, scope: "https://www.googleapis.com/auth/drive.file" },
  uploadFailures: [] as Array<number | "badmd5">, // consumed per upload attempt
  revoked: [] as string[],
  n: 0,
};
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
async function bodyText(init: RequestInit | undefined): Promise<string> {
  const b = init?.body;
  if (b == null) return "";
  if (typeof b === "string") return b;
  return Buffer.from(b as Uint8Array).toString("latin1");
}
function pdfFromMultipart(raw: string): Buffer {
  const start = raw.indexOf("Content-Type: application/pdf\r\n\r\n") + "Content-Type: application/pdf\r\n\r\n".length;
  const end = raw.lastIndexOf("\r\n--");
  return Buffer.from(raw.slice(start, end), "latin1");
}
async function fakeGoogle(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(String(input));
  const method = init?.method ?? "GET";
  g.calls.push(`${method} ${url.host}${url.pathname}`);
  if (url.href.startsWith("https://oauth2.googleapis.com/token")) {
    const p = new URLSearchParams(await bodyText(init));
    if (p.get("grant_type") === "authorization_code") {
      if (p.get("code") !== "good-code" || !p.get("code_verifier")) return json({ error: "invalid_grant" }, 400);
      return json({ access_token: "access-1", expires_in: 3600, scope: g.exchange.scope, ...(g.exchange.refresh_token ? { refresh_token: g.exchange.refresh_token } : {}) });
    }
    if (g.refreshMode === "invalid_grant") return json({ error: "invalid_grant" }, 400);
    if (g.refreshMode === "server") return json({ error: "backend_error" }, 503);
    return json({ access_token: `access-${++g.n}`, expires_in: 3600 });
  }
  if (url.href.startsWith("https://oauth2.googleapis.com/revoke")) {
    g.revoked.push(new URLSearchParams(await bodyText(init)).get("token") ?? "");
    return new Response("", { status: 200 });
  }
  if (url.pathname === "/drive/v3/about") return json({ user: { emailAddress: "owner@example.test" } });
  if (url.pathname === "/drive/v3/files" && method === "GET") {
    const query = url.searchParams.get("q") ?? "";
    const name = /name = '((?:[^'\\]|\\.)*)'/.exec(query)?.[1]?.replace(/\\'/g, "'");
    const parent = /'([^']+)' in parents/.exec(query)?.[1];
    await new Promise((r) => setTimeout(r, 5)); // a slow Drive makes races likely
    return json({ files: g.files.filter((f) => f.folder && f.name === name && f.parents.includes(parent!)).map((f) => ({ id: f.id })) });
  }
  if (url.pathname === "/drive/v3/files" && method === "POST") {
    const meta = JSON.parse(await bodyText(init));
    await new Promise((r) => setTimeout(r, 5));
    const f: FakeFile = { id: `folder-${g.files.length + 1}`, name: meta.name, parents: meta.parents ?? ["root"], folder: true };
    g.files.push(f);
    return json({ id: f.id });
  }
  if (url.pathname === "/upload/drive/v3/files" && method === "POST") {
    const failure = g.uploadFailures.shift();
    if (typeof failure === "number") return json({ error: { code: failure } }, failure);
    const raw = await bodyText(init);
    const meta = JSON.parse(raw.slice(raw.indexOf("{"), raw.indexOf("}\r\n") + 1));
    const bytes = pdfFromMultipart(raw);
    const f: FakeFile = { id: `file-${g.files.length + 1}`, name: meta.name, parents: meta.parents, folder: false, appProperties: meta.appProperties, md5: md5Hex(bytes) };
    g.files.push(f);
    return json({ id: f.id, webViewLink: `https://drive.example.test/${f.id}`, md5Checksum: failure === "badmd5" ? "0".repeat(32) : f.md5 });
  }
  if (url.pathname.startsWith("/upload/drive/v3/files/") && method === "PATCH") {
    const failure = g.uploadFailures.shift();
    const id = decodeURIComponent(url.pathname.split("/").pop()!);
    const f = g.files.find((x) => x.id === id)!;
    f.md5 = md5Hex(Buffer.from(init!.body as Uint8Array));
    return json({ id, webViewLink: `https://drive.example.test/${id}`, md5Checksum: failure === "badmd5" ? "0".repeat(32) : f.md5 });
  }
  return json({ error: "unexpected" }, 404);
}

// --- Queue (in memory) ------------------------------------------------------------------------
const queue = new Map<string, Uint8Array>();
const memQueue: QueueStore = { put: async (p, b) => void queue.set(p, b), get: async (p) => queue.get(p) ?? null, remove: async (p) => void queue.delete(p) };

const req = (path: string, opts: { token?: string; method?: string; body?: unknown; auth?: string; cookie?: string } = {}) =>
  new Request(`https://erp.example.test${path}`, {
    method: opts.method ?? "GET",
    headers: {
      ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
      ...(opts.auth ? { authorization: opts.auth } : {}),
      ...(opts.cookie ? { cookie: opts.cookie } : {}),
      "content-type": "application/json",
    },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
const pdf = (text: string) => Buffer.from(`%PDF-1.3\nBT (${text}) Tj ET\n/CreationDate (D:${new Date().toISOString().replace(/\D/g, "").slice(0, 14)}Z)\n%%EOF`, "latin1");
const doc = (over: Partial<ArchiveDoc> = {}): ArchiveDoc => ({ docType: "invoice", docId: "inv-1", docNumber: "INV-1001", companyProfileId: null, counterparty: "Corner Shop", docDate: "2026-12-30", pdf: pdf("invoice one"), ...over });
const archives = () => q<{ doc_id: string; version: number; status: string; file_name: string; attempts: number; folder_path: string }>(`select doc_id, version, status, file_name, attempts, folder_path from document_archives order by created_at, version`);

async function connect() {
  await q(`update google_connection set archive_purchase_orders = true, archive_invoices = true, archive_line_sheets = true`);
  const start = await connectRoute(req("/api/google/connect", { token: "t-admin" }));
  const cookie = start.headers.get("set-cookie")!.split(";")[0];
  const state = new URL(start.headers.get("location")!).searchParams.get("state")!;
  return callbackRoute(req(`/api/google/callback?state=${state}&code=good-code`, { token: "t-admin", cookie }));
}

beforeAll(async () => {
  for (const [k, v] of Object.entries(ENV)) vi.stubEnv(k, v);
  ({ pg } = await createAccessDb());
  adminUser = (await addEmployee(pg, { roles: ["Admin"] })).userId;
  await applyPolicies(pg);
  await asOwner(pg);
  staffUser = (await addEmployee(pg, { roles: [] })).userId;
  await pg.exec(`grant all on all tables in schema public to service_role;`);
  await pg.exec(migration("google_workspace_archive.sql"));
  h.db = pgliteSupabase(pg);
  h.tokens.set("t-admin", adminUser).set("t-staff", staffUser);
  setGoogleFetchForTests(fakeGoogle as typeof fetch);
  setDriveSleepForTests(async () => {});
  setArchiveQueueForTests(() => memQueue);
  setArchiveConfigForTests(() => CFG);
}, 120_000);
afterAll(() => {
  setGoogleFetchForTests(null);
  setDriveSleepForTests(null);
  setArchiveQueueForTests(null);
  setArchiveConfigForTests(null);
  vi.unstubAllEnvs();
});
beforeEach(async () => {
  await pg.exec(`delete from document_archives; delete from drive_folders; update google_connection set encrypted_refresh_token = null, token_iv = null, status = 'disconnected', account_email = null, granted_scopes = null, archive_purchase_orders = false, archive_invoices = false, archive_line_sheets = false, last_error = null`);
  clearAccessTokenCache();
  Object.assign(g, { files: [], calls: [], refreshMode: "ok", uploadFailures: [], revoked: [], n: 0 });
  g.exchange = { refresh_token: "refresh-token-test", scope: "https://www.googleapis.com/auth/drive.file" };
  queue.clear();
});

describe("connect and callback", () => {
  it("starts PKCE with offline access and a short-lived httpOnly state cookie", async () => {
    const res = await connectRoute(req("/api/google/connect", { token: "t-admin" }));
    expect(res.status).toBe(303);
    const loc = new URL(res.headers.get("location")!);
    expect(loc.origin + loc.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(loc.searchParams.get("scope")).toBe("https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/calendar.app.created");
    expect(loc.searchParams.get("redirect_uri")).toBe("https://erp.example.test/api/google/callback");
    expect(loc.searchParams.get("code_challenge_method")).toBe("S256");
    expect(loc.searchParams.get("access_type")).toBe("offline");
    const cookie = res.headers.get("set-cookie")!;
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/Max-Age=600/i);
    expect(cookie).toMatch(/Path=\/api\/google/i);
  });

  it("stores the refresh token encrypted with the account email and scopes", async () => {
    const res = await connect();
    expect(res.headers.get("location")).toBe("https://erp.example.test/google-workspace?google=connected");
    const [row] = await q<{ status: string; account_email: string; granted_scopes: string; encrypted_refresh_token: string; connected_by: string }>(`select * from google_connection`);
    expect(row).toMatchObject({ status: "connected", account_email: "owner@example.test", granted_scopes: "https://www.googleapis.com/auth/drive.file", connected_by: adminUser });
    expect(row.encrypted_refresh_token).not.toContain("refresh-token-test");
    expect(res.headers.get("set-cookie")).toMatch(/Max-Age=0/i);
  });

  it("rejects a bad or missing state and a code without offline access", async () => {
    const start = await connectRoute(req("/api/google/connect", { token: "t-admin" }));
    const cookie = start.headers.get("set-cookie")!.split(";")[0];
    const bad = await callbackRoute(req(`/api/google/callback?state=wrong&code=good-code`, { token: "t-admin", cookie }));
    expect(bad.headers.get("location")).toMatch(/google=bad_state$/);
    const none = await callbackRoute(req(`/api/google/callback?state=x&code=good-code`, { token: "t-admin" }));
    expect(none.headers.get("location")).toMatch(/google=bad_state$/);
    g.exchange.refresh_token = undefined;
    const noRefresh = await connect();
    expect(noRefresh.headers.get("location")).toMatch(/google=no_refresh_token$/);
    expect((await q(`select status from google_connection`))[0].status).toBe("disconnected");
  });

  it("is admin only, and missing settings show 'not configured', never an error page", async () => {
    expect((await connectRoute(req("/api/google/connect", { token: "t-staff" }))).status).toBe(403);
    expect((await callbackRoute(req("/api/google/callback?state=x&code=y", { token: "t-staff" }))).status).toBe(403);
    expect((await connectRoute(req("/api/google/connect"))).status).toBe(401);
    expect((await statusRoute(req("/api/google/status", { token: "t-staff" }))).status).toBe(403);
    vi.stubEnv("GOOGLE_CLIENT_SECRET", "");
    try {
      const res = await connectRoute(req("/api/google/connect", { token: "t-admin" }));
      expect(res.headers.get("location")).toMatch(/google=not_configured$/);
      const status = await (await statusRoute(req("/api/google/status", { token: "t-admin" }))).json();
      expect(status).toMatchObject({ configured: false, missing: ["GOOGLE_CLIENT_SECRET"] });
    } finally {
      vi.stubEnv("GOOGLE_CLIENT_SECRET", ENV.GOOGLE_CLIENT_SECRET);
    }
  });

  it("status never includes tokens; disconnect revokes and deletes the token", async () => {
    await connect();
    const text = await (await statusRoute(req("/api/google/status", { token: "t-admin" }))).text();
    expect(text).not.toMatch(/encrypted_refresh_token|token_iv|refresh-token-test|client-secret-test/);
    expect(JSON.parse(text).connection.status).toBe("connected");
    expect((await disconnectRoute(req("/api/google/disconnect", { token: "t-admin", method: "POST" }))).status).toBe(200);
    expect(g.revoked).toEqual(["refresh-token-test"]);
    expect(await q(`select status, encrypted_refresh_token, token_iv from google_connection`)).toEqual([{ status: "disconnected", encrypted_refresh_token: null, token_iv: null }]);
  });

  it("saves the per-type switches (admins only)", async () => {
    expect((await settingsRoute(req("/api/google/archive/settings", { token: "t-staff", method: "PUT", body: { archive_invoices: true } }))).status).toBe(403);
    expect((await settingsRoute(req("/api/google/archive/settings", { token: "t-admin", method: "PUT", body: { archive_invoices: true } }))).status).toBe(200);
    expect(await q(`select archive_purchase_orders, archive_invoices, archive_line_sheets from google_connection`)).toEqual([{ archive_purchase_orders: false, archive_invoices: true, archive_line_sheets: false }]);
  });
});

describe("access tokens", () => {
  it("refreshes when needed and keeps the token in memory only", async () => {
    await connect();
    clearAccessTokenCache();
    expect(await getAccessToken(h.db, CFG)).toBe("access-1");
    expect(await getAccessToken(h.db, CFG)).toBe("access-1"); // cached
    expect(g.calls.filter((c) => c.endsWith("/token")).length).toBe(2); // the exchange and one refresh
    const stored = JSON.stringify(await q(`select * from google_connection`));
    expect(stored).not.toContain("access-1");
  });
  it("invalid_grant marks the connection 'needs reconnect'; other errors don't", async () => {
    await connect();
    clearAccessTokenCache();
    g.refreshMode = "server";
    await expect(getAccessToken(h.db, CFG)).rejects.toThrow();
    expect((await q(`select status from google_connection`))[0].status).toBe("connected");
    g.refreshMode = "invalid_grant";
    expect(await getAccessToken(h.db, CFG)).toBeNull();
    expect((await q(`select status, last_error from google_connection`))[0]).toMatchObject({ status: "needs_reconnect" });
  });
});

describe("Drive", () => {
  it("creates each folder once, even under concurrency, and reuses the cache", async () => {
    const segs = ["KCG ERP", "BotanIQals", "Invoices", "2026"];
    const ids = await Promise.all(Array.from({ length: 6 }, () => ensureFolderPath(h.db, "tok", segs)));
    expect(new Set(ids).size).toBe(1);
    expect(g.files.filter((f) => f.folder).map((f) => f.name)).toEqual(segs);
    // Another server holding a claim on the same path: this one waits for its folder id.
    await q(`insert into drive_folders (path_key, folder_id) values ('KCG ERP/MiniLeaf', null)`);
    setDriveSleepForTests((ms) => new Promise((r) => setTimeout(r, Math.min(ms, 5))));
    try {
      setTimeout(() => void q(`update drive_folders set folder_id = 'folder-other' where path_key = 'KCG ERP/MiniLeaf'`), 15);
      expect(await ensureFolderPath(h.db, "tok", ["KCG ERP", "MiniLeaf"])).toBe("folder-other");
    } finally {
      setDriveSleepForTests(async () => {});
    }
    expect(g.files.filter((f) => f.folder).length).toBe(4);
    const before = g.calls.length;
    await ensureFolderPath(h.db, "tok", segs);
    expect(g.calls.length).toBe(before); // cached
  });

  it("retries a checksum mismatch and 5xx, then gives up after 3 attempts", async () => {
    g.uploadFailures = ["badmd5"];
    const up = await uploadPdf("tok", { name: "a.pdf", parentId: "p", bytes: pdf("a"), appProperties: { docType: "invoice", docId: "i", version: "1" } });
    expect(up.md5Checksum).toBe(md5Hex(pdf("a")));
    expect(g.files.filter((f) => !f.folder).length).toBe(1); // re-sent into the same file, no duplicate
    g.uploadFailures = [503, 429];
    expect((await uploadPdf("tok", { name: "b.pdf", parentId: "p", bytes: pdf("b"), appProperties: {} })).id).toMatch(/^file-/);
    g.uploadFailures = [500, 500, 500];
    await expect(uploadPdf("tok", { name: "c.pdf", parentId: "p", bytes: pdf("c"), appProperties: {} })).rejects.toThrow();
    g.uploadFailures = [403];
    await expect(uploadPdf("tok", { name: "d.pdf", parentId: "p", bytes: pdf("d"), appProperties: {} })).rejects.toThrow(/403/);
  });
});

describe("archiveDocument", () => {
  it("does nothing while the type's switch is off or Google isn't connected", async () => {
    expect(await archiveDocument(h.db, doc())).toBe("off");
    await q(`update google_connection set archive_invoices = true`);
    expect(await archiveDocument(h.db, doc())).toBe("not_connected");
    await connect();
    await q(`update google_connection set archive_invoices = false`);
    expect(await archiveDocument(h.db, doc())).toBe("off");
    expect(g.files.filter((f) => !f.folder)).toEqual([]);
    expect(await archives()).toEqual([]);
  });

  it("uploads with appProperties, skips the same content and versions new content", async () => {
    await connect();
    expect(await archiveDocument(h.db, doc())).toBe("uploaded");
    expect(await archiveDocument(h.db, doc({ pdf: pdf("invoice one") }))).toBe("duplicate"); // same content, new render
    expect(await archiveDocument(h.db, doc({ pdf: pdf("invoice one, edited") }))).toBe("uploaded");
    const rows = await archives();
    expect(rows.map((r) => [r.version, r.status, r.file_name])).toEqual([
      [1, "uploaded", "INV-1001 Corner Shop 2026-12-30.pdf"],
      [2, "uploaded", "INV-1001 Corner Shop 2026-12-30 v2.pdf"],
    ]);
    expect(rows[0].folder_path).toBe("KCG ERP/Other/Invoices/2026");
    const files = g.files.filter((f) => !f.folder);
    expect(files[0].appProperties).toEqual({ docType: "invoice", docId: "inv-1", version: "1" });
    expect(queue.size).toBe(0);
  });

  it("never throws when Drive fails; the row is failed and the cron retries it (secret required)", async () => {
    await connect();
    g.uploadFailures = [500, 500, 500];
    expect(await archiveDocument(h.db, doc())).toBe("failed");
    expect((await archives())[0]).toMatchObject({ status: "failed", attempts: 1 });
    expect(queue.size).toBe(1);
    expect((await cronRoute(req("/api/cron/drive-retry"))).status).toBe(401);
    expect((await cronRoute(req("/api/cron/drive-retry", { auth: "Bearer wrong-secret" }))).status).toBe(401);
    expect((await cronRoute(req("/api/cron/drive-retry", { token: "t-admin" }))).status).toBe(401);
    const res = await cronRoute(req("/api/cron/drive-retry", { auth: `Bearer ${ENV.CRON_SECRET}` }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ tried: 1, uploaded: 1 });
    expect((await archives())[0]).toMatchObject({ status: "uploaded", attempts: 2 });
  });

  it("stops retrying a row after 10 attempts", async () => {
    await connect();
    g.uploadFailures = [500, 500, 500];
    await archiveDocument(h.db, doc());
    await q(`update document_archives set attempts = 10`);
    expect(await retryArchives(h.db)).toMatchObject({ tried: 0 });
  });

  it("never throws even when the database fails", async () => {
    const broken = { from: () => { throw new Error("db down for owner@example.test"); } };
    await expect(archiveDocument(broken, doc())).resolves.toBe("error");
  });
});

describe("backfill", () => {
  it("archives in chunks, names regenerated files, and skips what's done", async () => {
    await connect();
    const ids = Array.from({ length: 23 }, (_, i) => `inv-${String(i + 1).padStart(2, "0")}`);
    await q(`create table if not exists invoices (id text primary key, created_at timestamptz not null default now(), deleted_at timestamptz)`);
    for (const [i, id] of ids.entries()) await q(`insert into invoices (id, created_at) values ($1, now() + $2 * interval '1 second') on conflict do nothing`, [id, i]);
    await q(`insert into invoices (id, deleted_at) values ('inv-deleted', now()) on conflict do nothing`);
    const regen: Regenerators = {
      purchase_order: async () => null,
      line_sheet: async () => null,
      invoice: async (id) => doc({ docId: id, docNumber: `INV-${id}`, pdf: pdf(id) }),
    };
    await q(`update google_connection set archive_purchase_orders = false, archive_line_sheets = false`); // only invoices are on
    const runs: number[] = [];
    let remaining = Infinity;
    for (let guard = 0; guard < 10 && remaining > 0; guard++) {
      const r = await backfillChunk(h.db, regen, "2026-12-31", 10);
      runs.push(r.processed);
      remaining = r.remaining;
    }
    expect(runs).toEqual([10, 10, 3]);
    const rows = await archives();
    expect(rows.length).toBe(23);
    expect(rows.every((r) => r.status === "uploaded" && r.file_name.endsWith(" regenerated 2026-12-31.pdf"))).toBe(true);
    expect((await backfillChunk(h.db, regen, "2026-12-31", 10)).processed).toBe(0);
    expect(rows.some((r) => r.doc_id === "inv-deleted")).toBe(false);
  });
});
