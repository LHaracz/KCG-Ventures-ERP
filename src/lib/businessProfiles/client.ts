/**
 * Business Profiles page data, in the browser as the signed-in admin (row
 * level security: admins only). Saving goes through save_business_profile,
 * which validates, records history and copies the letterhead into the
 * linked purchase order profile in one transaction.
 */
import { fetchAllCompanyProfiles, type CompanyProfile } from "@/lib/companyProfiles";
import { PROFILE_FIELDS, type BusinessKey, type ProfileErrors, type ProfileFieldKey, type ProfileValues } from "./profile";

export type BusinessProfileRow = {
  id: string;
  business_key: BusinessKey;
  company_profile_id: string | null;
  completed_at: string | null;
  updated_at: string;
} & Record<ProfileFieldKey, string | null>;

export type HistoryRow = {
  id: string;
  profile_id: string;
  field_name: string;
  old_value: string | null;
  new_value: string | null;
  changed_by_name: string | null;
  changed_at: string;
};

type Sb = {
  from: (t: string) => any; // eslint-disable-line @typescript-eslint/no-explicit-any
  rpc: (fn: string, args?: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { message: string; details?: string | null; code?: string } | null }>;
};

export class ProfileSaveError extends Error {
  readonly fields: ProfileErrors;
  constructor(message: string, fields: ProfileErrors = {}) {
    super(message);
    this.fields = fields;
  }
}

const COLUMNS = ["id", "business_key", "company_profile_id", "completed_at", "updated_at", ...PROFILE_FIELDS.map((f) => f.key)].join(", ");

export async function loadProfilesPage(supabase: Sb): Promise<{ profiles: BusinessProfileRow[]; companyProfiles: CompanyProfile[] }> {
  const [p, companyProfiles] = await Promise.all([supabase.from("business_profiles").select(COLUMNS).order("business_key"), fetchAllCompanyProfiles(supabase)]);
  if (p.error) throw new Error(`Couldn't load the business profiles (${p.error.message}).`);
  return { profiles: (p.data ?? []) as BusinessProfileRow[], companyProfiles };
}

export async function loadHistory(supabase: Sb, profileId: string): Promise<HistoryRow[]> {
  const { data, error } = await supabase
    .from("business_profile_history")
    .select("id, profile_id, field_name, old_value, new_value, changed_by_name, changed_at")
    .eq("profile_id", profileId)
    .order("changed_at", { ascending: false })
    .limit(300);
  if (error) throw new Error(`Couldn't load the history (${error.message}).`);
  return (data ?? []) as HistoryRow[];
}

/** Saves through the database function; its field errors come back on the error's details (JSON). */
export async function saveProfile(supabase: Sb, business: BusinessKey, values: ProfileValues): Promise<BusinessProfileRow> {
  const { data, error } = await supabase.rpc("save_business_profile", { p_business: business, p_values: values });
  if (error) {
    let fields: ProfileErrors = {};
    try {
      fields = error.details ? (JSON.parse(error.details) as ProfileErrors) : {};
    } catch {
      fields = {};
    }
    throw new ProfileSaveError(error.message, fields);
  }
  return (Array.isArray(data) ? data[0] : data) as BusinessProfileRow;
}

/** The letterhead fields a purchase order profile not linked to a business carries (edited here too, so nothing is orphaned). */
export const OTHER_PROFILE_FIELDS: readonly ProfileFieldKey[] = [
  "brand_name",
  "legal_name",
  "address_line1",
  "address_line2",
  "city",
  "state",
  "zip",
  "country",
  "phone",
  "email",
  "website",
  "po_footer",
];
const OTHER_COLUMN: Partial<Record<ProfileFieldKey, string>> = { brand_name: "display_name", po_footer: "footer_note" };
export const otherColumn = (k: ProfileFieldKey) => OTHER_COLUMN[k] ?? k;

export async function saveOtherProfile(supabase: Sb, companyProfileId: string, values: ProfileValues): Promise<void> {
  const patch: Record<string, string | null> = {};
  for (const k of OTHER_PROFILE_FIELDS) patch[otherColumn(k)] = values[k].trim() || null;
  const { error } = await supabase.from("company_profiles").update(patch).eq("id", companyProfileId);
  if (error) throw new ProfileSaveError(error.message);
}
