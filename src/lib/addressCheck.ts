/**
 * Google Maps address check for the fulfillment order page.
 *
 * googleMapsUrl: a plain search link (no API key); the shipper opens it to
 * look at the address before a label can be bought.
 * addressHash: a stable fingerprint of the shipping address, used to tell
 * whether the address that was checked is still the current one. It ignores
 * letter case and extra spaces, and covers the six editable fields (street,
 * line 2, city, state, ZIP, country). Works the same in the browser and on
 * the server (pure, synchronous).
 */

export type AddressFields = {
  address1?: string | null;
  address2?: string | null;
  city?: string | null;
  province?: string | null;
  zip?: string | null;
  country?: string | null;
};

const clean = (v: string | null | undefined) => (v ?? "").replace(/\s+/g, " ").trim();

/** The address as one line: street, line 2, city, state, ZIP, country (empty parts skipped). */
export function addressOneLine(a: AddressFields): string {
  return [a.address1, a.address2, a.city, a.province, a.zip, a.country].map(clean).filter(Boolean).join(", ");
}

export function googleMapsUrl(a: AddressFields): string {
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(addressOneLine(a))}`;
}

export function normalizedAddress(a: AddressFields): string {
  return [a.address1, a.address2, a.city, a.province, a.zip, a.country].map((v) => clean(v).toLowerCase()).join("|");
}

/** FNV-1a 64-bit of the normalized address, as 16 hex digits prefixed "a1:" (the format version). */
export function addressHash(a: AddressFields): string {
  const text = normalizedAddress(a);
  const bytes = new TextEncoder().encode(text);
  let h = BigInt("0xcbf29ce484222325");
  const prime = BigInt("0x100000001b3");
  const mask = (BigInt(1) << BigInt(64)) - BigInt(1);
  for (const b of bytes) {
    h ^= BigInt(b);
    h = (h * prime) & mask;
  }
  return `a1:${h.toString(16).padStart(16, "0")}`;
}

export type AddressVerification = {
  verifiedAt: string | null;
  verifiedByFirstName: string | null;
  hash: string | null;
};

/** True when the saved check is for this exact address. */
export function isVerifiedFor(v: AddressVerification | null | undefined, a: AddressFields | null | undefined): boolean {
  return !!(v?.verifiedAt && v.hash && a && v.hash === addressHash(a));
}

export const ADDRESS_NOT_CHECKED_MESSAGE =
  "Check the address on Google Maps first. The address has not been checked, or it changed after it was checked.";
