// Google Maps link and the address fingerprint for the order page's
// address check. Invented addresses only.
import { describe, expect, it } from "vitest";
import { addressHash, googleMapsUrl, isVerifiedFor } from "@/lib/addressCheck";

const base = {
  address1: "100 Example Street",
  address2: "Suite 2",
  city: "Testville",
  province: "DE",
  zip: "19700",
  country: "US",
};

describe("googleMapsUrl", () => {
  it("encodes the full address as a search query", () => {
    expect(googleMapsUrl(base)).toBe(
      "https://www.google.com/maps/search/?api=1&query=100%20Example%20Street%2C%20Suite%202%2C%20Testville%2C%20DE%2C%2019700%2C%20US",
    );
  });
  it("skips an empty line 2 and extra spaces", () => {
    const url = googleMapsUrl({ ...base, address2: "  ", address1: " 100  Example Street " });
    expect(decodeURIComponent(url.split("query=")[1])).toBe("100 Example Street, Testville, DE, 19700, US");
  });
  it("escapes special characters", () => {
    const url = googleMapsUrl({ ...base, address1: "12 A&B Lane #3", address2: null, city: "Test/Ville?" });
    expect(url).toContain("12%20A%26B%20Lane%20%233");
    expect(url).toContain("Test%2FVille%3F");
    expect(url).not.toContain("&B");
  });
});

describe("addressHash", () => {
  it("is stable for equal addresses and ignores case and extra spaces", () => {
    expect(addressHash(base)).toBe(addressHash({ ...base }));
    expect(addressHash(base)).toBe(
      addressHash({ ...base, address1: "  100   EXAMPLE street ", city: "testville", country: "us" }),
    );
    expect(addressHash(base)).toMatch(/^a1:[0-9a-f]{16}$/);
  });
  it("changes when any field changes", () => {
    const h = addressHash(base);
    for (const key of Object.keys(base) as (keyof typeof base)[]) {
      expect(addressHash({ ...base, [key]: `${base[key]}x` })).not.toBe(h);
    }
    expect(addressHash({ ...base, address2: null })).not.toBe(h);
  });
  it("isVerifiedFor needs a saved check for this exact address", () => {
    const v = { verifiedAt: "2026-12-01T15:00:00Z", verifiedByFirstName: "Tester", hash: addressHash(base) };
    expect(isVerifiedFor(v, base)).toBe(true);
    expect(isVerifiedFor(v, { ...base, zip: "19701" })).toBe(false);
    expect(isVerifiedFor(null, base)).toBe(false);
    expect(isVerifiedFor({ ...v, verifiedAt: null }, base)).toBe(false);
  });
});
