// Business Profiles, pure (invented data): field validation (email, ZIP,
// URL, lengths, required), completeness, which values a document uses
// (existing ones until complete, then only the profile; a missing required
// value after completion is an error), the history diff, remit-to lines, and
// the invoice and line sheet letterheads built from each source.
import { describe, expect, it } from "vitest";
import {
  BusinessProfileIncompleteError,
  documentEmail,
  PROFILE_FIELDS,
  chooseDocumentSource,
  historyDiff,
  isComplete,
  missingRequired,
  profileForCompany,
  remitTextLines,
  resolveProfiles,
  validateProfile,
  valuesFromRow,
  type DocumentProfile,
  type ProfileValues,
} from "@/lib/businessProfiles/profile";
import { buildCompanySnapshot } from "@/lib/retail/snapshots";
import { companySnapshot } from "@/lib/retail/lineSheetService";
import { withProfileContact } from "@/lib/retail/lineSheets";
import type { Business, InvoiceSettings } from "@/lib/retail/types";

const values = (over: Partial<ProfileValues> = {}): ProfileValues => ({
  brand_name: "Brand A", legal_name: "Company A LLC", website: "https://company-a.example.test", address_line1: "100 Example Street", address_line2: "",
  city: "Testville", state: "DE", zip: "19700", country: "", phone: "(555) 010-0100", email: "hello@company-a.example.test",
  invoice_email: "", purchase_order_email: "", line_sheet_email: "",
  contact_name: "Contact A", contact_email: "contact@company-a.example.test", contact_phone: "", payable_to: "", remit_to: "PO Box 1\n\n Testville, DE 19700 ",
  payment_instructions: "", invoice_footer: "", po_footer: "", company_profile_id: "cp-a", ...over,
});
const doc = (over: Partial<DocumentProfile> = {}): DocumentProfile => {
  const v = values();
  const { company_profile_id: _c, ...fields } = v;
  void _c;
  const nulls = Object.fromEntries(Object.entries(fields).map(([k, x]) => [k, x.trim() || null])) as Record<string, string | null>;
  return { business_key: "botaniqals", company_profile_id: "cp-a", is_complete: true, ...nulls, ...over } as DocumentProfile;
};
const business: Business = {
  id: "cp-a", display_name: "BotanIQals", legal_name: "Old LLC", address_line1: "1 Old Road", address_line2: null, city: "Oldtown", state: "DE", zip: "19701",
  country: null, phone: "(555) 010-0001", email: "old@company-a.example.test", website: null, logo_path: "logos/a.png", accent_color: "#1a472a", archived_at: null,
};
const settings = {
  invoice_prefix: "KCG-INV", payable_to: "Old Payables", remit_line1: "1 Remit Way", remit_line2: null, remit_city: "Payville", remit_state: "DE", remit_zip: "19702",
  remit_country: null, payment_instructions: "Old instructions", footer_note: "Old footer",
} as InvoiceSettings;

describe("validation", () => {
  it("requires brand, legal name, address line 1, city, state, ZIP, phone and general email", () => {
    expect(PROFILE_FIELDS.filter((f) => f.required).map((f) => f.key)).toEqual(["brand_name", "legal_name", "address_line1", "city", "state", "zip", "phone", "email"]);
    const blank = Object.fromEntries(Object.keys(values()).map((k) => [k, "  "])) as ProfileValues;
    expect(validateProfile(blank)).toEqual({
      brand_name: "Brand name is required.", legal_name: "Legal name is required.", address_line1: "Address line 1 is required.", city: "City is required.",
      state: "State is required.", zip: "ZIP is required.", phone: "Phone is required.", email: "General email is required.",
    });
    expect(validateProfile(values())).toEqual({});
  });
  it("checks email, ZIP and URL formats, allowing blank optional fields", () => {
    expect(validateProfile(values({ email: "nope", contact_email: "a@b", zip: "1234", website: "company.example.test" }))).toEqual({
      email: "Enter a valid email address.", contact_email: "Enter a valid email address.", zip: "Enter a 5-digit ZIP (or ZIP+4, like 12345-6789).",
      website: "Start the website with http:// or https://.",
    });
    expect(validateProfile(values({ zip: "19700-1234", website: "http://x.example.test", contact_email: "" }))).toEqual({});
    expect(validateProfile(values({ website: "", contact_email: "", payable_to: "" }))).toEqual({});
  });
  it("limits lengths (500 for remit-to and instructions, 150 for each footer)", () => {
    expect(validateProfile(values({ remit_to: "x".repeat(500), payment_instructions: "x".repeat(500), invoice_footer: "x".repeat(150), po_footer: "x".repeat(150) }))).toEqual({});
    expect(validateProfile(values({ remit_to: "x".repeat(501), payment_instructions: "x".repeat(501), invoice_footer: "x".repeat(151), po_footer: "x".repeat(151), brand_name: "x".repeat(121) }))).toEqual({
      remit_to: "Keep it to 500 characters or fewer.", payment_instructions: "Keep it to 500 characters or fewer.", invoice_footer: "Keep it to 150 characters or fewer.",
      po_footer: "Keep it to 150 characters or fewer.", brand_name: "Keep it to 120 characters or fewer.",
    });
  });
  it("completeness: every required field filled and every value valid", () => {
    expect(isComplete(values())).toBe(true);
    expect(isComplete(values({ phone: "" }))).toBe(false);
    expect(isComplete(values({ website: "nope" }))).toBe(false);
    expect(missingRequired(values({ phone: "", zip: " " }))).toEqual(["ZIP", "Phone"]);
  });
});

describe("which values a document uses", () => {
  it("existing values until the profile is complete, then only the profile; a missing required value is an error", () => {
    expect(chooseDocumentSource(null)).toEqual({ kind: "legacy" });
    expect(chooseDocumentSource(doc({ is_complete: false, email: null }))).toEqual({ kind: "legacy" });
    expect(chooseDocumentSource(doc())).toMatchObject({ kind: "profile" });
    expect(() => chooseDocumentSource(doc({ phone: null, city: " " }))).toThrow(BusinessProfileIncompleteError);
    expect(() => chooseDocumentSource(doc({ phone: null }))).toThrow("The BotanIQals business profile is missing Phone. An admin can fill it in on Business Profiles.");
  });
  it("the profile for a document's company profile is found by its link", async () => {
    const list = [doc(), doc({ business_key: "minileaf", company_profile_id: "cp-b" })];
    expect(profileForCompany(list, "cp-b")?.business_key).toBe("minileaf");
    expect(profileForCompany(list, "cp-z")).toBeNull();
    expect(profileForCompany(undefined, "cp-a")).toBeNull();
    expect(await resolveProfiles(async () => list)).toBe(list);
    expect(await resolveProfiles(null)).toEqual([]);
  });
  it("invoice letterhead: existing values before, the profile after (logo, accent and numbering stay)", () => {
    expect(buildCompanySnapshot(business, settings, doc({ is_complete: false }))).toMatchObject({ display_name: "BotanIQals", email: "old@company-a.example.test", payable_to: "Old Payables", remit_line1: "1 Remit Way", footer_note: "Old footer" });
    const s = buildCompanySnapshot(business, settings, doc({ payable_to: "Payables A", invoice_footer: "Thanks.", payment_instructions: "ACH" }));
    expect(s).toMatchObject({
      display_name: "Brand A", legal_name: "Company A LLC", address_line1: "100 Example Street", zip: "19700", email: "hello@company-a.example.test",
      website: "https://company-a.example.test", logo_path: "logos/a.png", accent_color: "#1a472a", invoice_prefix: "KCG-INV", payable_to: "Payables A",
      remit_line1: null, remit_city: null, remit_text: "PO Box 1\n\n Testville, DE 19700", payment_instructions: "ACH", footer_note: "Thanks.",
    });
  });
  it("line sheet letterhead and Contact", () => {
    expect(companySnapshot(business, null)).toMatchObject({ display_name: "BotanIQals", email: "old@company-a.example.test" });
    expect(companySnapshot(business, doc())).toMatchObject({ display_name: "Brand A", email: "hello@company-a.example.test", logo_path: "logos/a.png" });
    const blank = { contact_name: null, contact_email: "", contact_phone: null };
    expect(withProfileContact(blank, doc())).toEqual({ contact_name: "Contact A", contact_email: "contact@company-a.example.test", contact_phone: null });
    expect(withProfileContact(blank, doc({ is_complete: false }))).toEqual(blank);
    expect(withProfileContact({ ...blank, contact_phone: "(555) 010-0300" }, doc())).toEqual({ ...blank, contact_phone: "(555) 010-0300" });
  });
});

describe("per-document emails", () => {
  it("each document prints its own address; blank falls back to the general email", () => {
    const p = { email: "hello@company-a.example.test", invoice_email: "billing@company-a.example.test", purchase_order_email: "  ", line_sheet_email: null };
    expect(documentEmail(p, "invoice")).toBe("billing@company-a.example.test");
    expect(documentEmail(p, "purchase_order")).toBe("hello@company-a.example.test");
    expect(documentEmail(p, "line_sheet")).toBe("hello@company-a.example.test");
    expect(documentEmail({ line_sheet_email: "sheets@company-a.example.test", email: "hello@company-a.example.test" }, "line_sheet")).toBe("sheets@company-a.example.test");
    expect(documentEmail({ email: " " }, "invoice")).toBeNull();
  });
  it("validates the three emails like the general email, all optional", () => {
    expect(validateProfile(values({ invoice_email: "nope", purchase_order_email: "a@b", line_sheet_email: "x".repeat(250) + "@a.io" }))).toEqual({
      invoice_email: "Enter a valid email address.", purchase_order_email: "Enter a valid email address.", line_sheet_email: "Keep it to 254 characters or fewer.",
    });
    expect(validateProfile(values({ invoice_email: "billing@company-a.example.test", purchase_order_email: "", line_sheet_email: "" }))).toEqual({});
    expect(PROFILE_FIELDS.filter((f) => f.section === "Contact").map((f) => f.key)).toEqual(["phone", "email", "invoice_email", "purchase_order_email", "line_sheet_email"]);
  });
  it("the invoice letterhead uses the invoice email and the line sheet header the line sheet email, else the general email", () => {
    expect(buildCompanySnapshot(business, settings, doc({ invoice_email: "billing@company-a.example.test" })).email).toBe("billing@company-a.example.test");
    expect(buildCompanySnapshot(business, settings, doc({ line_sheet_email: "sheets@company-a.example.test" })).email).toBe("hello@company-a.example.test");
    expect(companySnapshot(business, doc({ line_sheet_email: "sheets@company-a.example.test", invoice_email: "billing@company-a.example.test" })).email).toBe("sheets@company-a.example.test");
    expect(companySnapshot(business, doc()).email).toBe("hello@company-a.example.test");
    // Before the profile is complete: the existing value, whatever is typed in the profile.
    expect(buildCompanySnapshot(business, settings, doc({ is_complete: false, invoice_email: "billing@company-a.example.test" })).email).toBe("old@company-a.example.test");
  });
});

describe("helpers", () => {
  it("remit-to prints one line per non-blank row", () => {
    expect(remitTextLines("PO Box 1\n\n Testville, DE 19700 \r\nUSA")).toEqual(["PO Box 1", "Testville, DE 19700", "USA"]);
    expect(remitTextLines(null)).toEqual([]);
  });
  it("history diff: one change per field whose trimmed value differs, blank as null, the link last", () => {
    const before = values();
    const after = values({ email: " new@company-a.example.test ", address_line2: "  ", phone: "", company_profile_id: "cp-b", brand_name: "Brand A " });
    expect(historyDiff(before, after)).toEqual([
      { field: "phone", old_value: "(555) 010-0100", new_value: null },
      { field: "email", old_value: "hello@company-a.example.test", new_value: "new@company-a.example.test" },
      { field: "company_profile_id", old_value: "cp-a", new_value: "cp-b" },
    ]);
    expect(historyDiff(before, values())).toEqual([]);
  });
  it("values from a stored row (nulls become blank)", () => {
    expect(valuesFromRow({ brand_name: "Brand A", email: null, company_profile_id: null })).toMatchObject({ brand_name: "Brand A", email: "", company_profile_id: "", po_footer: "" });
  });
});
