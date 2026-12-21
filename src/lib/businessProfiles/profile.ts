/**
 * Business Profiles (pure): the fields, their rules (the same as
 * save_business_profile in business_profiles.sql), completeness, which
 * source a document uses (the profile once complete, the existing values
 * before), and the history diff. No I/O.
 */

export const BUSINESS_KEYS = ["botaniqals", "minileaf"] as const;
export type BusinessKey = (typeof BUSINESS_KEYS)[number];
export const BUSINESS_LABEL: Record<BusinessKey, string> = { botaniqals: "BotanIQals", minileaf: "MiniLeaf" };
export const isBusinessKey = (v: unknown): v is BusinessKey => typeof v === "string" && (BUSINESS_KEYS as readonly string[]).includes(v);

export type ProfileFieldKey =
  | "brand_name"
  | "legal_name"
  | "website"
  | "address_line1"
  | "address_line2"
  | "city"
  | "state"
  | "zip"
  | "country"
  | "phone"
  | "email"
  | "invoice_email"
  | "purchase_order_email"
  | "line_sheet_email"
  | "contact_name"
  | "contact_email"
  | "contact_phone"
  | "payable_to"
  | "remit_to"
  | "payment_instructions"
  | "invoice_footer"
  | "po_footer";

export type ProfileSection = "Business" | "Address" | "Contact" | "Primary contact" | "Invoices" | "Documents";
export const PROFILE_SECTIONS: readonly ProfileSection[] = ["Business", "Address", "Contact", "Primary contact", "Invoices", "Documents"];

export type ProfileField = {
  key: ProfileFieldKey;
  label: string;
  section: ProfileSection;
  max: number;
  required?: boolean;
  format?: "email" | "zip" | "url";
  multiline?: boolean;
  /** Where it appears. */
  helper: string;
};

const EVERYWHERE = "Shown on invoices, purchase orders and line sheets.";
export const PROFILE_FIELDS: readonly ProfileField[] = [
  { key: "brand_name", label: "Brand name", section: "Business", max: 120, required: true, helper: "The name at the top of invoices, purchase orders and line sheets." },
  { key: "legal_name", label: "Legal name", section: "Business", max: 160, required: true, helper: "Shown on purchase orders and in invoice and line sheet footers; invoices use it for \u201cPayable to\u201d when that is blank." },
  { key: "website", label: "Website", section: "Business", max: 300, format: "url", helper: "Shown on invoices and line sheets. Start with http:// or https://." },
  { key: "address_line1", label: "Address line 1", section: "Address", max: 200, required: true, helper: EVERYWHERE },
  { key: "address_line2", label: "Address line 2", section: "Address", max: 200, helper: EVERYWHERE },
  { key: "city", label: "City", section: "Address", max: 100, required: true, helper: EVERYWHERE },
  { key: "state", label: "State", section: "Address", max: 60, required: true, helper: EVERYWHERE },
  { key: "zip", label: "ZIP", section: "Address", max: 10, required: true, format: "zip", helper: `${EVERYWHERE} 5 digits, or ZIP+4.` },
  { key: "country", label: "Country", section: "Address", max: 60, helper: "Shown on invoices and purchase orders when filled in." },
  { key: "phone", label: "Phone", section: "Contact", max: 40, required: true, helper: EVERYWHERE },
  { key: "email", label: "General email", section: "Contact", max: 254, required: true, format: "email", helper: `${EVERYWHERE} Invoices also show it in the \u201cQuestions about this invoice?\u201d footer.` },
  { key: "invoice_email", label: "Invoice email", section: "Contact", max: 254, format: "email", helper: "Shown on invoices; leave blank to use the general email." },
  { key: "purchase_order_email", label: "Purchase order email", section: "Contact", max: 254, format: "email", helper: "Shown on purchase orders; leave blank to use the general email." },
  { key: "line_sheet_email", label: "Line sheet email", section: "Contact", max: 254, format: "email", helper: "Shown in the line sheet header; leave blank to use the general email." },
  { key: "contact_name", label: "Contact name", section: "Primary contact", max: 120, helper: "Line sheets: the Contact box, when a sheet has no contact of its own." },
  { key: "contact_email", label: "Contact email", section: "Primary contact", max: 254, format: "email", helper: "Line sheets: the Contact box, when a sheet has no contact of its own." },
  { key: "contact_phone", label: "Contact phone", section: "Primary contact", max: 40, helper: "Line sheets: the Contact box, when a sheet has no contact of its own." },
  { key: "payable_to", label: "Payable to", section: "Invoices", max: 200, helper: "Invoices: who checks are made out to. Blank uses the legal name." },
  { key: "remit_to", label: "Remit-to address", section: "Invoices", max: 500, multiline: true, helper: "Invoices: \u201cMail checks to\u201d, one line per row. Blank leaves it off." },
  { key: "payment_instructions", label: "Payment instructions", section: "Invoices", max: 500, multiline: true, helper: "Invoices: printed under the payment box (for example ACH or online payment details)." },
  { key: "invoice_footer", label: "Invoice footer", section: "Documents", max: 150, helper: "Invoices: small print at the bottom of every page." },
  { key: "po_footer", label: "Purchase order footer", section: "Documents", max: 150, helper: "Purchase orders: added after the legal name at the bottom of every page." },
];
export const FIELD_BY_KEY = Object.fromEntries(PROFILE_FIELDS.map((f) => [f.key, f])) as Record<ProfileFieldKey, ProfileField>;
export const REQUIRED_FIELDS: readonly ProfileFieldKey[] = PROFILE_FIELDS.filter((f) => f.required).map((f) => f.key);

/** The form's values: every field as text (blank = empty), plus the linked purchase order profile ("" = none). */
export type ProfileValues = Record<ProfileFieldKey, string> & { company_profile_id: string };
export type ProfileErrors = Partial<Record<ProfileFieldKey | "company_profile_id", string>>;

export const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
export const ZIP_RE = /^[0-9]{5}(-[0-9]{4})?$/;
export const URL_RE = /^https?:\/\/\S+$/i;

export function emptyValues(): ProfileValues {
  const v = { company_profile_id: "" } as ProfileValues;
  for (const f of PROFILE_FIELDS) v[f.key] = "";
  return v;
}

/** Values from a stored row (nulls become ""). */
export function valuesFromRow(row: Partial<Record<ProfileFieldKey | "company_profile_id", string | null>> | null | undefined): ProfileValues {
  const v = emptyValues();
  if (!row) return v;
  for (const f of PROFILE_FIELDS) v[f.key] = row[f.key] ?? "";
  v.company_profile_id = row.company_profile_id ?? "";
  return v;
}

const t = (s: string | null | undefined) => (s ?? "").trim();

/** Field errors, keyed by field (same wording as the database function). Empty when valid. */
export function validateProfile(values: ProfileValues): ProfileErrors {
  const errors: ProfileErrors = {};
  for (const f of PROFILE_FIELDS) {
    const v = t(values[f.key]);
    if (!v) {
      if (f.required) errors[f.key] = `${f.label} is required.`;
      continue;
    }
    if (v.length > f.max) {
      errors[f.key] = `Keep it to ${f.max} characters or fewer.`;
      continue;
    }
    if (f.format === "email" && !EMAIL_RE.test(v)) errors[f.key] = "Enter a valid email address.";
    if (f.format === "zip" && !ZIP_RE.test(v)) errors[f.key] = "Enter a 5-digit ZIP (or ZIP+4, like 12345-6789).";
    if (f.format === "url" && !URL_RE.test(v)) errors[f.key] = "Start the website with http:// or https://.";
  }
  return errors;
}

/** Required fields that are blank (labels, in form order). */
export function missingRequired(values: Partial<Record<ProfileFieldKey, string | null>>): string[] {
  return PROFILE_FIELDS.filter((f) => f.required && !t(values[f.key])).map((f) => f.label);
}

/** Every required field filled in and every value valid. */
export const isComplete = (values: ProfileValues) => Object.keys(validateProfile(values)).length === 0;

/** What the database function returns: document fields only. */
export type DocumentProfile = {
  business_key: BusinessKey;
  company_profile_id: string | null;
  is_complete: boolean;
} & Record<ProfileFieldKey, string | null>;

export class BusinessProfileIncompleteError extends Error {
  readonly missing: string[];
  constructor(business: string, missing: string[]) {
    super(`The ${business} business profile is missing ${missing.join(", ")}. An admin can fill it in on Business Profiles.`);
    this.name = "BusinessProfileIncompleteError";
    this.missing = missing;
  }
}

export type DocumentSource = { kind: "legacy" } | { kind: "profile"; profile: DocumentProfile };

/**
 * Which values a document uses: the existing ones (company profile and
 * Invoice settings) until the profile is complete, then only the profile.
 * After completion a missing required value is an error, never a blank or
 * a silent fallback.
 */
export function chooseDocumentSource(profile: DocumentProfile | null | undefined): DocumentSource {
  if (!profile || !profile.is_complete) return { kind: "legacy" };
  const missing = missingRequired(profile);
  if (missing.length) throw new BusinessProfileIncompleteError(BUSINESS_LABEL[profile.business_key] ?? profile.business_key, missing);
  return { kind: "profile", profile };
}

/** The business profile that feeds a document's company profile (by link), if any. */
export function profileForCompany(profiles: readonly DocumentProfile[] | null | undefined, companyProfileId: string | null | undefined): DocumentProfile | null {
  if (!profiles || !companyProfileId) return null;
  return profiles.find((p) => p.company_profile_id === companyProfileId) ?? null;
}

/** Profiles for a request: already loaded, or a loader called only when a document actually needs them. */
export type ProfilesSource = readonly DocumentProfile[] | (() => Promise<readonly DocumentProfile[]>) | null | undefined;
export async function resolveProfiles(src: ProfilesSource): Promise<readonly DocumentProfile[]> {
  if (!src) return [];
  return typeof src === "function" ? src() : src;
}

export type DocumentKind = "invoice" | "purchase_order" | "line_sheet";
const DOCUMENT_EMAIL: Record<DocumentKind, ProfileFieldKey> = { invoice: "invoice_email", purchase_order: "purchase_order_email", line_sheet: "line_sheet_email" };

/** The email a document prints: its own address, else the general email (blank = not set). */
export function documentEmail(p: Partial<Record<ProfileFieldKey, string | null>>, kind: DocumentKind): string | null {
  const own = (p[DOCUMENT_EMAIL[kind]] ?? "").trim();
  return own || (p.email ?? "").trim() || null;
}

/** Remit-to text as printed lines (blank lines dropped). */
export const remitTextLines = (text: string | null | undefined): string[] =>
  (text ?? "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

export type HistoryChange = { field: ProfileFieldKey | "company_profile_id"; old_value: string | null; new_value: string | null };

/** One change per field whose trimmed value differs (blank = null), in form order; the link last. Matches the history trigger. */
export function historyDiff(before: ProfileValues, after: ProfileValues): HistoryChange[] {
  const n = (s: string) => t(s) || null;
  const out: HistoryChange[] = [];
  for (const f of PROFILE_FIELDS) {
    if (n(before[f.key]) !== n(after[f.key])) out.push({ field: f.key, old_value: n(before[f.key]), new_value: n(after[f.key]) });
  }
  if (n(before.company_profile_id) !== n(after.company_profile_id))
    out.push({ field: "company_profile_id", old_value: n(before.company_profile_id), new_value: n(after.company_profile_id) });
  return out;
}

export const fieldLabel = (key: string) => (key === "company_profile_id" ? "Linked purchase order profile" : FIELD_BY_KEY[key as ProfileFieldKey]?.label ?? key);

/** The banner while a profile isn't complete yet. */
export const INCOMPLETE_BANNER = "Fill in the required fields to switch your documents to this profile.";
export const MANAGED_NOTE = "Managed in Business Profiles";
