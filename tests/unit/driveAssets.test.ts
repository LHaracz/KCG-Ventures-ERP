// Large Ad Library files in Drive (pure): threshold routing, size and MIME
// validation, Range parsing and passthrough, download names, the signed
// upload ticket and the browser MD5. Invented data only.
import { describe, expect, it } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import {
  DRIVE_MAX_BYTES,
  DRIVE_THRESHOLD_BYTES,
  RANGE_CHUNK_BYTES,
  contentDisposition,
  contentRange,
  downloadNames,
  driveRangeHeader,
  driveUploadError,
  parseRange,
  routeFor,
} from "@/lib/growth/driveAssets";
import { Md5 } from "@/lib/growth/md5";
import { openTicket, sealTicket, type Ticket } from "@/lib/growth/driveAssetsServer";

const MB = 1024 * 1024;

describe("threshold routing", () => {
  it("MP4, MOV and GIF over 45 MB go to Drive up to 1 GB; everything else keeps the existing flow", () => {
    expect(DRIVE_THRESHOLD_BYTES).toBe(45 * MB);
    expect(routeFor("mp4", 45 * MB)).toEqual({ store: "supabase" });
    expect(routeFor("mp4", 45 * MB + 1)).toEqual({ store: "drive" });
    expect(routeFor("mov", 600 * MB)).toEqual({ store: "drive" });
    expect(routeFor("gif", 46 * MB)).toEqual({ store: "drive" });
    expect(routeFor("mp4", DRIVE_MAX_BYTES)).toEqual({ store: "drive" });
    expect(routeFor("mp4", DRIVE_MAX_BYTES + 1)).toEqual({ error: "Videos and GIFs can be up to 1 GB. Paste a link for larger files." });
    for (const k of ["image", "heic", "pdf"] as const) expect(routeFor(k, 60 * MB)).toEqual({ store: "supabase" }); // existing limits decide
    expect(routeFor("mp4", 10 * MB)).toEqual({ store: "supabase" });
  });
  it("the server checks type and size", () => {
    expect(driveUploadError("video/mp4", 50 * MB)).toBeNull();
    expect(driveUploadError("video/quicktime", 50 * MB)).toBeNull();
    expect(driveUploadError("image/gif", 50 * MB)).toBeNull();
    expect(driveUploadError("image/png", 50 * MB)).toMatch(/Only MP4, MOV and GIF/);
    expect(driveUploadError("application/pdf", 50 * MB)).toMatch(/Only MP4, MOV and GIF/);
    expect(driveUploadError("text/html", 50 * MB)).toMatch(/Only MP4, MOV and GIF/);
    expect(driveUploadError("video/mp4", 10 * MB)).toMatch(/regular upload/);
    expect(driveUploadError("video/mp4", DRIVE_MAX_BYTES + 1)).toMatch(/up to 1 GB/);
    expect(driveUploadError("video/mp4", "abc")).toMatch(/size/);
    expect(driveUploadError("video/mp4", 1.5)).toMatch(/size/);
  });
});

describe("Range", () => {
  const size = 100 * MB;
  it("parses the forms browsers send and caps each answer at 8 MB", () => {
    expect(parseRange(null, size)).toBeNull();
    expect(parseRange("bytes=0-1023", size)).toEqual({ start: 0, end: 1023 });
    expect(parseRange("bytes=0-", size)).toEqual({ start: 0, end: RANGE_CHUNK_BYTES - 1 });
    expect(parseRange("bytes=99999990-", size)).toEqual({ start: 99999990, end: size - 1 });
    expect(parseRange("bytes=-500", size)).toEqual({ start: size - 500, end: size - 1 });
    expect(parseRange("bytes=10-999999999", size)).toEqual({ start: 10, end: 10 + RANGE_CHUNK_BYTES - 1 });
    expect(parseRange("bytes=0-10", 5)).toEqual({ start: 0, end: 4 });
  });
  it("rejects what can't be satisfied", () => {
    for (const h of ["bytes=200-100", `bytes=${size}-`, "bytes=-0", "bytes=-", "items=0-5", "bytes=0-5,10-20", "bytes=abc"]) expect(parseRange(h, size)).toBe("invalid");
  });
  it("passes the clamped range to Drive and builds Content-Range", () => {
    const r = parseRange("bytes=0-", size) as { start: number; end: number };
    expect(driveRangeHeader(r)).toBe(`bytes=0-${RANGE_CHUNK_BYTES - 1}`);
    expect(contentRange(r, size)).toBe(`bytes 0-${RANGE_CHUNK_BYTES - 1}/${size}`);
  });
});

describe("names", () => {
  it("downloads use the asset's ERP name with the right extension, safely", () => {
    expect(downloadNames("Reel A - Morning routine", "video/mp4")).toEqual({ utf8: "Reel A - Morning routine.mp4", ascii: "Reel A - Morning routine.mp4" });
    expect(downloadNames('Clip: "best"/<v2>', "video/quicktime").utf8).toBe("Clip bestv2.mov"); // the existing download-name rule removes unsafe characters
    expect(downloadNames("Café reel", "image/gif")).toEqual({ utf8: "Café reel.gif", ascii: "Cafe reel.gif" });
    expect(contentDisposition("Café reel", "video/mp4", true)).toBe(`attachment; filename="Cafe reel.mp4"; filename*=UTF-8''${encodeURIComponent("Café reel.mp4")}`);
    expect(contentDisposition("Reel", "video/mp4", false)).toMatch(/^inline; /);
  });
});

describe("the upload ticket", () => {
  const key = randomBytes(32);
  const t: Ticket = { nonce: "n1", mime: "video/mp4", size: 50 * MB, folder: "f1", poster: null, uid: "u1", exp: Date.now() + 60_000 };
  it("opens only unchanged, for the same person, before it expires", () => {
    const s = sealTicket(t, key);
    expect(openTicket(s, key, "u1")).toEqual(t);
    expect(openTicket(s, key, "u2")).toBeNull();
    expect(openTicket(s, randomBytes(32), "u1")).toBeNull();
    expect(openTicket(s, key, "u1", t.exp + 1)).toBeNull();
    const [body, sig] = s.split(".");
    const forged = Buffer.from(JSON.stringify({ ...t, size: 1 })).toString("base64url");
    expect(openTicket(`${forged}.${sig}`, key, "u1")).toBeNull();
    expect(openTicket(`${body}.`, key, "u1")).toBeNull();
    expect(openTicket(123, key, "u1")).toBeNull();
  });
});

describe("browser MD5", () => {
  it("matches Node's MD5 for any chunking", () => {
    for (const n of [0, 1, 55, 56, 63, 64, 65, 1000, 70001]) {
      const b = randomBytes(n);
      const m = new Md5();
      for (let i = 0; i < n; i += 37) m.update(b.subarray(i, i + 37));
      expect(m.hex()).toBe(createHash("md5").update(b).digest("hex"));
    }
    expect(new Md5().update(new TextEncoder().encode("abc")).hex()).toBe("900150983cd24fb0d6963f7d28e17f72");
  });
});
