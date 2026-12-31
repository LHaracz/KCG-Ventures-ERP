import { describe, expect, it } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import {
  archiveFileName,
  authorizationUrl,
  contentHash,
  decryptToken,
  encryptToken,
  folderPathKeys,
  folderSegments,
  googleConfigFrom,
  openState,
  parseKey,
  pkceChallenge,
  pkcePair,
  safeError,
  sanitizeName,
  sealState,
  versionFor,
} from "@/lib/google/pure";

// Invented values only; nothing here is a real credential.
const KEY = randomBytes(32);
const ENV = { GOOGLE_CLIENT_ID: "test-client.example.test", GOOGLE_CLIENT_SECRET: "test-secret", GOOGLE_TOKEN_ENCRYPTION_KEY: KEY.toString("base64") };

describe("file names", () => {
  it("keeps only letters, digits, spaces and . _ -", () => {
    expect(sanitizeName("Acme & Co. / Ünïcode: <x>")).toBe("Acme Co. Unicode x");
    expect(sanitizeName("a\n\tb")).toBe("a b");
  });
  it("is {NUMBER} {counterparty} {date}.pdf with versions and regenerated", () => {
    expect(archiveFileName({ docNumber: "PO-2026-0012", counterparty: "Neo/Pac Packaging Supplies International", date: "2026-12-30", version: 1 })).toBe("PO-2026-0012 Neo Pac Packaging Supplies Int 2026-12-30.pdf");
    expect(archiveFileName({ docNumber: "INV-7", counterparty: null, date: "2026-12-30", version: 2 })).toBe("INV-7 2026-12-30 v2.pdf");
    expect(archiveFileName({ docNumber: "Fall sheet", counterparty: "Shop", date: "2026-01-02", version: 3, regeneratedOn: "2026-12-31" })).toBe("Fall sheet Shop 2026-01-02 v3 regenerated 2026-12-31.pdf");
    expect(archiveFileName({ docNumber: "***", counterparty: "", date: "2026-01-02", version: 1 })).toBe("Document 2026-01-02.pdf");
    expect(archiveFileName({ docNumber: "X", counterparty: "a\"b'c", date: "2026-01-02", version: 1 })).toMatch(/^[A-Za-z0-9 ._-]+$/);
  });
});

describe("folder paths", () => {
  it("is KCG ERP / business / type / year with a key per level", () => {
    const s = folderSegments("BotanIQals", "invoice", 2026);
    expect(s).toEqual(["KCG ERP", "BotanIQals", "Invoices", "2026"]);
    expect(folderPathKeys(s)).toEqual(["KCG ERP", "KCG ERP/BotanIQals", "KCG ERP/BotanIQals/Invoices", "KCG ERP/BotanIQals/Invoices/2026"]);
    expect(folderSegments("", "line_sheet", "2025")[1]).toBe("Other");
    expect(folderSegments("A/B", "purchase_order", 2025)).toEqual(["KCG ERP", "A B", "Purchase Orders", "2025"]);
  });
});

describe("content hash and versions", () => {
  const pdf = (date: string, id: string, body = "BT (Hello) Tj ET") => Buffer.from(`%PDF-1.3\n${body}\n/CreationDate (D:${date}Z)\n/ModDate (D:${date}Z)\n/ID [<${id}> <${id}>]\n%%EOF`, "latin1");
  it("ignores render dates and the file ID, not the content", () => {
    expect(contentHash(pdf("20261230101010", "ab12"))).toBe(contentHash(pdf("20261231232323", "cd34")));
    expect(contentHash(pdf("20261230101010", "ab12"))).not.toBe(contentHash(pdf("20261230101010", "ab12", "BT (Changed) Tj ET")));
    expect(contentHash(pdf("20261230101010", "ab12"))).toMatch(/^[0-9a-f]{64}$/);
  });
  it("skips the same content and numbers new content v2, v3", () => {
    expect(versionFor([], "a")).toEqual({ duplicate: null, version: 1 });
    const existing = [
      { content_sha256: "a", version: 1, status: "uploaded" },
      { content_sha256: "b", version: 2, status: "failed" },
    ];
    expect(versionFor(existing, "a")).toEqual({ duplicate: existing[0], version: 1 });
    expect(versionFor(existing, "b").duplicate).toBe(existing[1]);
    expect(versionFor(existing, "c")).toEqual({ duplicate: null, version: 3 });
  });
});

describe("token encryption", () => {
  it("round-trips with the right key and fails with another", () => {
    const { ciphertext, iv } = encryptToken("refresh-token-example", KEY);
    expect(ciphertext).not.toContain("refresh-token-example");
    expect(decryptToken(ciphertext, iv, KEY)).toBe("refresh-token-example");
    expect(() => decryptToken(ciphertext, iv, randomBytes(32))).toThrow();
    const again = encryptToken("refresh-token-example", KEY);
    expect(again.iv).not.toBe(iv);
  });
  it("reads a 32-byte key as base64 or hex and rejects other lengths", () => {
    expect(parseKey(KEY.toString("base64"))?.equals(KEY)).toBe(true);
    expect(parseKey(KEY.toString("hex"))?.equals(KEY)).toBe(true);
    expect(parseKey(randomBytes(16).toString("base64"))).toBeNull();
    expect(parseKey(undefined)).toBeNull();
  });
});

describe("configuration", () => {
  it("names what's missing without values", () => {
    const r = googleConfigFrom({}, "https://erp.example.test");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.missing).toEqual(expect.arrayContaining(["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GOOGLE_TOKEN_ENCRYPTION_KEY"]));
    const bad = googleConfigFrom({ ...ENV, GOOGLE_TOKEN_ENCRYPTION_KEY: "short" }, "https://erp.example.test");
    expect(bad.ok).toBe(false);
  });
  it("builds the redirect URI from the base URL", () => {
    const r = googleConfigFrom(ENV, "https://erp.example.test");
    expect(r.ok && r.config.redirectUri).toBe("https://erp.example.test/api/google/callback");
  });
});

describe("state and PKCE", () => {
  it("makes an S256 challenge of the verifier", () => {
    const { verifier, challenge } = pkcePair();
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43,128}$/);
    expect(challenge).toBe(pkceChallenge(verifier));
    // S256: base64url(SHA-256(verifier)) with no padding.
    expect(challenge).toBe(createHash("sha256").update(verifier).digest("base64url"));
    expect(challenge).not.toContain("=");
  });
  it("asks for drive.file and calendar.app.created only, offline, with consent", () => {
    const u = new URL(authorizationUrl({ clientId: "c", redirectUri: "https://erp.example.test/api/google/callback" }, "st", "ch"));
    expect(u.searchParams.get("scope")).toBe("https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/calendar.app.created");
    expect(u.searchParams.get("access_type")).toBe("offline");
    expect(u.searchParams.get("prompt")).toBe("consent");
    expect(u.searchParams.get("include_granted_scopes")).toBe("true");
    expect(u.searchParams.get("code_challenge_method")).toBe("S256");
    expect(u.searchParams.get("state")).toBe("st");
  });
  it("accepts the signed state only for the same state, admin and time", () => {
    const now = Date.now();
    const cookie = sealState({ state: "s1", verifier: "v1", uid: "u1", exp: now + 60_000 }, KEY);
    expect(openState(cookie, KEY, { state: "s1", uid: "u1", now })?.verifier).toBe("v1");
    expect(openState(cookie, KEY, { state: "s2", uid: "u1", now })).toBeNull();
    expect(openState(cookie, KEY, { state: "s1", uid: "u2", now })).toBeNull();
    expect(openState(cookie, KEY, { state: "s1", uid: "u1", now: now + 120_000 })).toBeNull();
    expect(openState(cookie, randomBytes(32), { state: "s1", uid: "u1", now })).toBeNull();
    expect(openState(`${cookie}x`, KEY, { state: "s1", uid: "u1", now })).toBeNull();
    expect(openState(null, KEY, { state: "s1", uid: "u1", now })).toBeNull();
    expect(openState(cookie, KEY, { state: null, uid: "u1", now })).toBeNull();
  });
});

describe("safe errors", () => {
  it("drops addresses and tokens and stays short", () => {
    const s = safeError(new Error(`owner person@example.test token ya29.abcDEF-123 ${"x".repeat(500)}`));
    expect(s).not.toContain("person@example.test");
    expect(s).not.toContain("ya29.abcDEF");
    expect(s.length).toBeLessThanOrEqual(300);
  });
});
