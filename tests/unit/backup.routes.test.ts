// @vitest-environment node
// Nightly backups against the real migrations in PGlite, with Google Drive
// mocked (invented data, example.test addresses, a random key made at test
// time): cron auth, one run at a time, chunking and self-continuation, resume
// after a crash, md5 mismatch handling, failure recording, retention only
// touching the app's own backups, the incremental weekly document copy, and
// customer data never reaching the zip.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";

const h = vi.hoisted(() => ({ db: null as unknown, tokens: new Map<string, string>() }));
vi.mock("@/lib/supabaseAdmin", () => ({
  get supabaseAdmin() {
    const db = h.db as Record<string, unknown>;
    return { ...db, from: (db as { from: (t: string) => unknown }).from, rpc: (db as { rpc: (...a: unknown[]) => unknown }).rpc, auth: { getUser: async (token: string) => ({ data: { user: h.tokens.has(token) ? { id: h.tokens.get(token) } : null }, error: h.tokens.has(token) ? null : { message: "bad token" } }) } };
  },
}));

import { GET as cronRoute } from "@/app/api/cron/backup/route";
import { GET as backupsGet, PUT as backupsPut } from "@/app/api/google/backups/route";
import { POST as runRoute } from "@/app/api/google/backups/run/route";
import { setGoogleFetchForTests } from "@/lib/google/api";
import { setDriveSleepForTests } from "@/lib/google/drive";
import { clearAccessTokenCache } from "@/lib/google/connection";
import { backupStep, setBackupDepsForTests, type StorageObject } from "@/lib/backup/run";
import { setBackupFetchForTests } from "@/lib/backup/chain";
import { PAGE_ROWS } from "@/lib/backup/pure";
import { encryptToken, googleConfigFrom, md5Hex, type GoogleConfig } from "@/lib/google/pure";
import { addEmployee, applyPolicies, asOwner, createAccessDb, migration } from "./helpers/accessDb";
import { pgliteSupabase } from "./helpers/pgliteSupabase";
import { readZip } from "./helpers/readZip";

const KEY = randomBytes(32);
const ENV = { GOOGLE_CLIENT_ID: "client-id.example.test", GOOGLE_CLIENT_SECRET: "client-secret-test", GOOGLE_TOKEN_ENCRYPTION_KEY: KEY.toString("base64"), ERP_BASE_URL: "https://erp.example.test", CRON_SECRET: "cron-secret-test-value" };
const CFG = (googleConfigFrom(ENV, ENV.ERP_BASE_URL) as { ok: true; config: GoogleConfig }).config;

let pg: PGlite;
const q = async <T = Record<string, unknown>>(sql: string, p: unknown[] = []) => (await pg.query<T>(sql, p)).rows;

// --- Fake Drive ---------------------------------------------------------------------------------
type DFile = { id: string; name: string; parents: string[]; folder: boolean; bytes: Buffer; trashed: boolean; appProperties?: Record<string, string> };
const g = {
  files: [] as DFile[],
  sessions: new Map<string, { meta: { name: string; parents: string[]; appProperties?: Record<string, string> }; size: number; chunks: Buffer[] }>(),
  badMd5: 0,
  calls: [] as string[],
  tokenFail: false,
  n: 0,
};
const json = (b: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json", ...headers } });
const bodyBuf = (init?: RequestInit) => (init?.body == null ? Buffer.alloc(0) : typeof init.body === "string" ? Buffer.from(init.body) : Buffer.from(init.body as Uint8Array));
async function fakeGoogle(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(String(input));
  const method = init?.method ?? "GET";
  g.calls.push(`${method} ${url.host}${url.pathname}`);
  const hdr = (k: string) => new Headers(init?.headers).get(k);
  if (url.href.startsWith("https://oauth2.googleapis.com/token")) return g.tokenFail ? json({ error: "backend_error" }, 503) : json({ access_token: `access-${++g.n}`, expires_in: 3600 });
  if (url.pathname === "/drive/v3/files" && method === "GET") {
    const query = url.searchParams.get("q") ?? "";
    const name = /name = '((?:[^'\\]|\\.)*)'/.exec(query)?.[1];
    const parent = /'([^']+)' in parents/.exec(query)?.[1];
    return json({ files: g.files.filter((f) => f.folder && f.name === name && f.parents.includes(parent!)).map((f) => ({ id: f.id })) });
  }
  if (url.pathname === "/drive/v3/files" && method === "POST") {
    const meta = JSON.parse(bodyBuf(init).toString());
    const f: DFile = { id: `folder-${++g.n}`, name: meta.name, parents: meta.parents ?? ["root"], folder: true, bytes: Buffer.alloc(0), trashed: false };
    g.files.push(f);
    return json({ id: f.id });
  }
  if (url.pathname === "/upload/drive/v3/files" && url.searchParams.get("uploadType") === "resumable") {
    const id = `session-${++g.n}`;
    g.sessions.set(id, { meta: JSON.parse(bodyBuf(init).toString()), size: Number(hdr("X-Upload-Content-Length")), chunks: [] });
    return new Response(null, { status: 200, headers: { location: `https://upload.example.test/${id}` } });
  }
  if (url.host === "upload.example.test" && method === "PUT") {
    const s = g.sessions.get(url.pathname.slice(1))!;
    const range = /bytes (\d+)-(\d+)\/(\d+)/.exec(hdr("Content-Range") ?? "");
    s.chunks.push(bodyBuf(init));
    const got = Buffer.concat(s.chunks);
    if (range && Number(range[2]) + 1 < s.size) return new Response(null, { status: 308, headers: { range: `bytes=0-${got.length - 1}` } });
    const f: DFile = { id: `file-${++g.n}`, name: s.meta.name, parents: s.meta.parents, folder: false, bytes: got, trashed: false, appProperties: s.meta.appProperties };
    g.files.push(f);
    const bad = g.badMd5 > 0;
    if (bad) g.badMd5--;
    return json({ id: f.id, webViewLink: `https://drive.example.test/${f.id}`, md5Checksum: bad ? "0".repeat(32) : md5Hex(got) });
  }
  if (url.pathname === "/upload/drive/v3/files" && url.searchParams.get("uploadType") === "multipart") {
    const raw = bodyBuf(init).toString("latin1");
    const meta = JSON.parse(raw.slice(raw.indexOf("{"), raw.indexOf("}\r\n") + 1));
    const start = raw.indexOf("\r\n\r\n", raw.indexOf("}\r\n")) + 4;
    const bytes = Buffer.from(raw.slice(start, raw.lastIndexOf("\r\n--")), "latin1");
    const f: DFile = { id: `doc-${++g.n}`, name: meta.name, parents: meta.parents, folder: false, bytes, trashed: false, appProperties: meta.appProperties };
    g.files.push(f);
    return json({ id: f.id, md5Checksum: md5Hex(bytes) });
  }
  let m: RegExpExecArray | null;
  if ((m = /^\/upload\/drive\/v3\/files\/([^/]+)$/.exec(url.pathname)) && method === "PATCH") {
    const f = g.files.find((x) => x.id === decodeURIComponent(m![1]))!;
    f.bytes = bodyBuf(init);
    return json({ id: f.id, md5Checksum: md5Hex(f.bytes) });
  }
  if ((m = /^\/drive\/v3\/files\/([^/]+)$/.exec(url.pathname)) && method === "PATCH") {
    const f = g.files.find((x) => x.id === decodeURIComponent(m![1]));
    if (!f) return json({ error: { code: 404 } }, 404);
    if (JSON.parse(bodyBuf(init).toString()).trashed) f.trashed = true;
    return json({ id: f.id });
  }
  return json({ error: "unexpected" }, 404);
}
const zips = () => g.files.filter((f) => !f.folder && f.name.endsWith(".zip"));

// --- Storage, parts and clock ---------------------------------------------------------------------
const parts = new Map<string, string>();
let objects: StorageObject[] = [];
const docBytes = new Map<string, Buffer>();
const clock = { t: Date.parse("2026-12-31T07:30:00Z"), step: 0 };

const req = (path: string, opts: { token?: string; method?: string; body?: unknown; auth?: string } = {}) =>
  new Request(`https://erp.example.test${path}`, {
    method: opts.method ?? "GET",
    headers: { ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}), ...(opts.auth ? { authorization: opts.auth } : {}), "content-type": "application/json" },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
async function connect() {
  const enc = encryptToken("refresh-token-test", KEY);
  await q(`update google_connection set encrypted_refresh_token = $1, token_iv = $2, status = 'connected', granted_scopes = 'https://www.googleapis.com/auth/drive.file'`, [enc.ciphertext, enc.iv]);
  await q(`update backup_settings set enabled = true, enabled_at = now()`);
}
const step = () => backupStep(h.db, { trigger: "manual" });
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- run rows in assertions
const latestRun = async () => (await q<Record<string, any>>(`select * from backup_runs order by started_at desc limit 1`))[0];
const untilDone = async () => {
  for (let i = 0; i < 40; i++) {
    const r = await step();
    if (r.status !== "continue") return r;
  }
  throw new Error("never finished");
};

beforeAll(async () => {
  for (const [k, v] of Object.entries(ENV)) vi.stubEnv(k, v);
  ({ pg } = await createAccessDb());
  const admin = (await addEmployee(pg, { roles: ["Admin"] })).userId;
  await applyPolicies(pg);
  await asOwner(pg);
  const staff = (await addEmployee(pg, { roles: [] })).userId;
  // Minimal stand-ins: suppliers (business data) and orders (with customer fields that must never be exported).
  await pg.exec(`drop table if exists orders, suppliers cascade;
    create table suppliers (id text primary key, name text, notes text);
    create table orders (id integer primary key, order_name text, customer_email text, customer_name text, billing_name text, total numeric);
    create table mystery_table (id integer primary key);`);
  await pg.exec(`grant all on all tables in schema public to service_role;`);
  await pg.exec(migration("google_workspace_archive.sql"));
  await pg.exec(migration("nightly_backups.sql"));
  await pg.exec(migration("nightly_backups.sql")); // safe to run again
  h.db = pgliteSupabase(pg);
  h.tokens.set("t-admin", admin).set("t-staff", staff);
  setGoogleFetchForTests(fakeGoogle as typeof fetch);
  setDriveSleepForTests(async () => {});
  setBackupDepsForTests({
    catalog: () => ({
      publicTables: async () => (await q<{ table_name: string }>(`select table_name from backup_public_tables()`)).map((r) => r.table_name),
      columns: (tables) => q(`select * from backup_table_columns($1::text[])`, [tables]) as never,
      parents: () => q(`select * from backup_table_parents()`) as never,
      storageObjects: async (buckets, afterB, afterN, limit) =>
        objects.filter((o) => (!buckets || buckets.includes(o.bucket_id)) && (o.bucket_id > afterB || (o.bucket_id === afterB && o.name > afterN))).sort((a, b) => (a.bucket_id + "/" + a.name).localeCompare(b.bucket_id + "/" + b.name)).slice(0, limit),
    }),
    parts: () => ({ put: async (p, t) => void parts.set(p, t), get: async (p) => parts.get(p) ?? null, remove: async (ps) => ps.forEach((p) => parts.delete(p)) }),
    downloadDocument: async (_db, b, p) => docBytes.get(`${b}/${p}`) ?? null,
    config: () => CFG,
    sleep: async () => {},
    now: () => (clock.t += clock.step),
    budgetMs: 240_000,
  });
}, 120_000);
afterAll(() => {
  setGoogleFetchForTests(null);
  setDriveSleepForTests(null);
  setBackupDepsForTests(null);
  setBackupFetchForTests(null);
  vi.unstubAllEnvs();
});
beforeEach(async () => {
  await pg.exec(`
    delete from backup_runs; delete from backup_document_copies; delete from drive_folders; delete from suppliers; delete from orders;
    update backup_settings set enabled = false, enabled_at = null, last_success_at = null, lease_until = null, last_documents_result = null, last_stale_email_on = null;
    update google_connection set encrypted_refresh_token = null, token_iv = null, status = 'disconnected';
  `);
  await q(`insert into suppliers (id, name, notes) values ('s1', 'Example Supply, Inc.', 'Line 1\nLine "2"'), ('s2', 'Other Supply', null)`);
  await q(`insert into orders (id, order_name, customer_email, customer_name, billing_name, total) select g, '#' || (1000 + g), 'buyer' || g || '@example.test', 'Customer ' || g, 'Billing ' || g, 10 + g from generate_series(1, 2500) g`);
  clearAccessTokenCache();
  Object.assign(g, { files: [], badMd5: 0, calls: [], tokenFail: false, n: 0 });
  g.sessions.clear();
  parts.clear();
  objects = [];
  docBytes.clear();
  clock.t = Date.parse("2026-12-31T07:30:00Z");
  clock.step = 0;
});

describe("before a run", () => {
  it("off by default: nothing happens", async () => {
    expect((await step()).status).toBe("disabled");
    expect(g.calls).toEqual([]);
  });
  it("one run at a time", async () => {
    await connect();
    await q(`update backup_settings set lease_until = now() + interval '5 minutes'`);
    expect((await step()).status).toBe("busy");
    await q(`update backup_settings set lease_until = null`);
    const [a, b] = await Promise.all([step(), step()]);
    expect([a.status, b.status]).toContain("busy");
  });
});

describe("a full run", () => {
  it("exports every allowlisted table in pages, zips, uploads, verifies, and never includes customer data", async () => {
    await connect();
    const r = await untilDone();
    expect(r.status).toBe("done");
    const run = await latestRun();
    expect(run).toMatchObject({ status: "succeeded", trigger: "manual" });
    expect(run.md5).toMatch(/^[0-9a-f]{32}$/);
    expect((await q(`select last_success_at from backup_settings`))[0].last_success_at).not.toBeNull();
    const [zip] = zips();
    expect(zip.name).toBe("erp-backup-2026-12-31.zip");
    expect(md5Hex(zip.bytes)).toBe(run.md5);
    const folderNames = (id: string): string[] => {
      const f = g.files.find((x) => x.id === id);
      return f ? [...folderNames(f.parents[0]), f.name] : [];
    };
    expect(folderNames(zip.parents[0])).toEqual(["KCG ERP", "Backups", "2026", "12"]);
    const entries = readZip(zip.bytes);
    expect([...entries.keys()]).toEqual(expect.arrayContaining(["tables/orders.csv", "tables/suppliers.csv", "schema.json", "manifest.json", "RESTORE.txt", "storage-objects.csv"]));
    const orders = entries.get("tables/orders.csv")!.toString();
    expect(orders.split("\r\n")[0]).toBe("id,order_name,total");
    expect(orders.trim().split("\r\n").length).toBe(2501);
    expect(orders).not.toMatch(/example\.test|Customer |Billing /);
    expect(entries.get("tables/suppliers.csv")!.toString()).toBe('id,name,notes\r\ns1,"Example Supply, Inc.","Line 1\nLine ""2"""\r\ns2,Other Supply,\r\n');
    const m = JSON.parse(entries.get("manifest.json")!.toString());
    const o = m.tables.find((t: { table: string }) => t.table === "orders");
    expect(o.rows).toBe(2500);
    expect(o.sha256).toBe(createHash("sha256").update(orders).digest("hex"));
    expect(m.excluded.map((x: { table: string; column: string | null }) => `${x.table}.${x.column}`)).toContain("orders.customer_email");
    expect(m.unlisted_tables_not_exported).toContain("mystery_table");
    expect(m.tables.map((t: { table: string }) => t.table)).not.toContain("google_connection");
    expect(Object.keys(JSON.parse(entries.get("schema.json")!.toString()).tables.orders.map((c: { column: string }) => c.column))).toHaveLength(3);
    expect(entries.get("RESTORE.txt")!.toString()).toContain("parents before children");
    expect(parts.size).toBe(0); // temporary pages removed after the verified upload
    expect(run.rows_total).toBeGreaterThanOrEqual(2502);
  });
});

describe("serverless limits", () => {
  it("works in chunks and continues itself through the route (same secret)", async () => {
    await connect();
    clock.step = 40_000; // every clock read is 40 s: a few pages per call
    const seen: string[] = [];
    setBackupFetchForTests((async (url: string, init?: RequestInit) => {
      seen.push(`${url} ${new Headers(init?.headers).get("authorization")}`);
      return cronRoute(new Request(url, { headers: init?.headers }));
    }) as typeof fetch);
    try {
      const res = await runRoute(req("/api/google/backups/run", { token: "t-admin", method: "POST" }));
      expect(res.status).toBe(202);
      for (let i = 0; i < 200 && (await latestRun())?.status !== "succeeded"; i++) await new Promise((r) => setTimeout(r, 25));
      expect((await latestRun()).status).toBe("succeeded");
      expect(seen.length).toBeGreaterThan(1);
      expect(seen.every((s) => s === `https://erp.example.test/api/cron/backup?continue=1 Bearer ${ENV.CRON_SECRET}`)).toBe(true);
      expect(zips()).toHaveLength(1);
    } finally {
      setBackupFetchForTests(null);
    }
  });

  it("resumes from the saved cursor after a crash, without duplicating rows", async () => {
    await connect();
    clock.step = 60_000;
    expect((await step()).status).toBe("continue");
    const mid = await latestRun();
    const t = mid.progress.tables.find((x: { table: string }) => x.table === "orders");
    expect(mid.status).toBe("running");
    // A crash: the lease is left behind (expired) and the run stays "running".
    await q(`update backup_settings set lease_until = now() - interval '1 minute'`);
    clock.step = 0;
    expect((await untilDone()).status).toBe("done");
    const entries = readZip(zips()[0].bytes);
    expect(entries.get("tables/orders.csv")!.toString().trim().split("\r\n").length).toBe(2501);
    expect(t === undefined || t.offset % PAGE_ROWS === 0).toBe(true);
  });
});

describe("upload verification and failures", () => {
  it("an md5 mismatch is trashed and retried; three mismatches fail the run", async () => {
    await connect();
    g.badMd5 = 1;
    expect((await untilDone()).status).toBe("done");
    expect(zips().map((f) => f.trashed)).toEqual([true, false]);
    expect((await latestRun()).status).toBe("succeeded");

    await pg.exec(`delete from backup_runs; update backup_settings set last_success_at = null`);
    g.files = [];
    g.badMd5 = 3;
    expect((await untilDone()).status).toBe("failed");
    const run = await latestRun();
    expect(run.status).toBe("failed");
    expect(run.error).toMatch(/Upload failed after 3 attempts: Drive's checksum didn't match/);
    expect(zips().every((f) => f.trashed)).toBe(true);
    expect((await q(`select last_success_at from backup_settings`))[0].last_success_at).toBeNull();
  });
  it("records other failures with a short error", async () => {
    await connect();
    g.tokenFail = true;
    const r = await untilDone();
    expect(r.status).toBe("failed");
    expect((await latestRun()).error).toMatch(/503|backend_error/);
  });
});

describe("retention", () => {
  it("moves only the app's own old backups to the trash", async () => {
    await connect();
    const mk = (id: string, date: string) => {
      g.files.push({ id, name: `erp-backup-${date}.zip`, parents: ["x"], folder: false, bytes: Buffer.alloc(1), trashed: false });
      return q(`insert into backup_runs (backup_date, status, trigger, drive_file_id, md5, finished_at) values ($1, 'succeeded', 'cron', $2, $3, now())`, [date, id, "a".repeat(32)]);
    };
    await mk("keep-recent", "2026-12-20");
    await mk("keep-first-nov", "2026-11-01");
    await mk("drop-nov", "2026-11-15");
    await mk("drop-2025", "2025-11-01");
    g.files.push({ id: "someone-elses", name: "erp-backup-2020-01-01.zip", parents: ["x"], folder: false, bytes: Buffer.alloc(1), trashed: false });
    expect((await untilDone()).status).toBe("done");
    const trashed = g.files.filter((f) => f.trashed).map((f) => f.id).sort();
    expect(trashed).toEqual(["drop-2025", "drop-nov"]);
    expect((await q(`select count(*)::int as n from backup_runs where deleted_from_drive_at is not null`))[0].n).toBe(2);
  });
});

describe("weekly compliance documents", () => {
  it("Sundays only, incremental by checksum, files over 50 MB skipped and reported", async () => {
    await connect();
    clock.t = Date.parse("2027-01-03T07:30:00Z"); // a Sunday
    objects = [
      { bucket_id: "log-entry-docs", name: "receiving/coa-lot-a.pdf", size: 10, etag: "e1", updated_at: null },
      { bucket_id: "sops", name: "sop-12/v3.pdf", size: 20, etag: "e2", updated_at: null },
      { bucket_id: "sops", name: "huge/scan.pdf", size: 60 * 1024 * 1024, etag: "e3", updated_at: null },
      { bucket_id: "marketing-assets", name: "photo.jpg", size: 5, etag: "e4", updated_at: null },
    ];
    docBytes.set("log-entry-docs/receiving/coa-lot-a.pdf", Buffer.from("%PDF coa"));
    docBytes.set("sops/sop-12/v3.pdf", Buffer.from("%PDF sop"));
    expect((await untilDone()).status).toBe("done");
    let docs = (await latestRun()).documents_result;
    expect(docs).toMatchObject({ copied: 2, updated: 0, unchanged: 0, skipped: [{ path: "sops/huge/scan.pdf", size: 60 * 1024 * 1024 }], failed: [] });
    expect(g.files.filter((f) => f.id.startsWith("doc-")).map((f) => f.name).sort()).toEqual(["receiving - coa-lot-a.pdf", "sop-12 - v3.pdf"]);
    expect(entriesOf().get("storage-objects.csv")!.toString()).toContain("marketing-assets,photo.jpg,5");

    // The next Sunday: one changed, one unchanged.
    clock.t = Date.parse("2027-01-10T07:30:00Z");
    objects[1] = { ...objects[1], etag: "e2b" };
    docBytes.set("sops/sop-12/v3.pdf", Buffer.from("%PDF sop v2"));
    const before = g.files.length;
    expect((await untilDone()).status).toBe("done");
    docs = (await latestRun()).documents_result;
    expect(docs).toMatchObject({ copied: 0, updated: 1, unchanged: 1 });
    expect(g.files.filter((f) => f.id.startsWith("doc-")).length).toBe(2);
    expect(g.files.find((f) => f.name === "sop-12 - v3.pdf")!.bytes.toString()).toBe("%PDF sop v2");
    expect(g.files.length).toBe(before + 1); // only the night's zip is new
  });
  it("not on other days", async () => {
    await connect();
    objects = [{ bucket_id: "sops", name: "a.pdf", size: 1, etag: "e", updated_at: null }];
    docBytes.set("sops/a.pdf", Buffer.from("x"));
    expect((await untilDone()).status).toBe("done");
    expect((await latestRun()).documents_result).toBeNull();
  });
});
function entriesOf() {
  return readZip(zips().at(-1)!.bytes);
}

describe("routes", () => {
  it("cron: CRON_SECRET bearer only; 202 when accepted", async () => {
    expect((await cronRoute(req("/api/cron/backup"))).status).toBe(401);
    expect((await cronRoute(req("/api/cron/backup", { auth: "Bearer nope" }))).status).toBe(401);
    expect((await cronRoute(req("/api/cron/backup", { token: "t-admin" }))).status).toBe(401);
    expect((await cronRoute(req("/api/cron/backup", { auth: `Bearer ${ENV.CRON_SECRET}` }))).status).toBe(202);
  });
  it("the card and Run now are admins only; Run now refuses while one runs", async () => {
    expect((await backupsGet(req("/api/google/backups", { token: "t-staff" }))).status).toBe(403);
    expect((await backupsPut(req("/api/google/backups", { token: "t-staff", method: "PUT", body: { enabled: true } }))).status).toBe(403);
    expect((await runRoute(req("/api/google/backups/run", { token: "t-staff", method: "POST" }))).status).toBe(403);
    expect((await runRoute(req("/api/google/backups/run", { token: "t-admin", method: "POST" }))).status).toBe(409); // off
    const on = await (await backupsPut(req("/api/google/backups", { token: "t-admin", method: "PUT", body: { enabled: true } }))).json();
    expect(on.settings.enabled).toBe(true);
    expect(JSON.stringify(on)).not.toMatch(/refresh-token-test|cron-secret|client-secret|token_iv|encrypted_refresh_token"/);
    expect(on.excluded.length).toBeGreaterThan(5);
    await q(`update backup_settings set lease_until = now() + interval '5 minutes'`);
    const busy = await runRoute(req("/api/google/backups/run", { token: "t-admin", method: "POST" }));
    expect(busy.status).toBe(409);
    expect((await busy.json()).error).toBe("A backup is already running.");
  });
});
