"use client";

/**
 * Business Profiles (Admin only): one profile per business (BotanIQals |
 * MiniLeaf, ?business=), the live "Where this appears" preview, history,
 * and the purchase order profiles not linked to either business.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useSupabase } from "@/components/InstantProvider";
import { toast } from "@/components/ui/Toast";
import { useUnsavedChangesGuard } from "@/components/ui/useUnsavedChangesGuard";
import { FieldError, Hint, btnPrimary, card, errorBox, infoBox, input, labelCls, warnBox } from "@/components/retail/RetailUi";
import { DocumentPreviews } from "./DocumentPreviews";
import { DocumentEmailsCard } from "@/components/documentEmail/DocumentEmailsCard";
import type { CompanyProfile } from "@/lib/companyProfiles";
import { formatNyDateTime } from "@/lib/nyTime";
import {
  BUSINESS_KEYS,
  BUSINESS_LABEL,
  FIELD_BY_KEY,
  INCOMPLETE_BANNER,
  PROFILE_FIELDS,
  PROFILE_SECTIONS,
  emptyValues,
  fieldLabel,
  isBusinessKey,
  missingRequired,
  validateProfile,
  valuesFromRow,
  type BusinessKey,
  type ProfileErrors,
  type ProfileFieldKey,
  type ProfileValues,
} from "@/lib/businessProfiles/profile";
import {
  OTHER_PROFILE_FIELDS,
  ProfileSaveError,
  loadHistory,
  loadProfilesPage,
  otherColumn,
  saveOtherProfile,
  saveProfile,
  type BusinessProfileRow,
  type HistoryRow,
} from "@/lib/businessProfiles/client";

const same = (a: ProfileValues, b: ProfileValues) => JSON.stringify(trimmed(a)) === JSON.stringify(trimmed(b));
function trimmed(v: ProfileValues) {
  const out: Record<string, string> = {};
  for (const [k, x] of Object.entries(v)) out[k] = x.trim();
  return out;
}

function ProfileField({
  idPrefix,
  fieldKey,
  values,
  errors,
  onChange,
  requiredOverride,
}: {
  idPrefix: string;
  fieldKey: ProfileFieldKey;
  values: ProfileValues;
  errors: ProfileErrors;
  onChange: (k: ProfileFieldKey, v: string) => void;
  requiredOverride?: boolean;
}) {
  const f = FIELD_BY_KEY[fieldKey];
  const id = `${idPrefix}-${f.key}`;
  const required = requiredOverride ?? !!f.required;
  const err = errors[f.key];
  const common = {
    id,
    name: f.key,
    value: values[f.key],
    "aria-invalid": !!err,
    "aria-describedby": `${id}-help`,
    "aria-required": required || undefined,
    className: `${input} ${err ? "border-red-500" : ""}`,
  };
  return (
    <div className={f.multiline ? "sm:col-span-2" : undefined} data-field={f.key}>
      <label htmlFor={id} className={labelCls}>
        {f.label}
        {required ? <span className="text-danger-700"> *</span> : null}
      </label>
      {f.multiline ? (
        <textarea {...common} rows={3} onChange={(e) => onChange(f.key, e.target.value)} />
      ) : (
        <input {...common} type={f.format === "email" ? "email" : f.format === "url" ? "url" : "text"} onChange={(e) => onChange(f.key, e.target.value)} />
      )}
      <div id={`${id}-help`}>
        <Hint>
          {f.helper}
          {f.max >= 150 && values[f.key].trim().length > 0 ? ` (${values[f.key].trim().length} / ${f.max})` : ""}
        </Hint>
      </div>
      <FieldError msg={err} />
    </div>
  );
}

function History({ rows, companyProfiles }: { rows: HistoryRow[] | null; companyProfiles: CompanyProfile[] }) {
  const show = (r: HistoryRow, v: string | null) => {
    if (!v) return "(blank)";
    if (r.field_name === "company_profile_id") return companyProfiles.find((c) => c.id === v)?.display_name ?? "a purchase order profile";
    return v;
  };
  return (
    <details className={`${card} text-fg`} data-testid="history">
      <summary className="cursor-pointer text-sm font-semibold">History</summary>
      {!rows ? (
        <p className="mt-2 text-xs">Loading…</p>
      ) : rows.length === 0 ? (
        <p className="mt-2 text-xs">No changes yet.</p>
      ) : (
        <div className="mt-2 overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-line">
                <th className="py-1 pr-3 font-semibold">Field</th>
                <th className="py-1 pr-3 font-semibold">Old value</th>
                <th className="py-1 pr-3 font-semibold">New value</th>
                <th className="py-1 pr-3 font-semibold">Who</th>
                <th className="py-1 font-semibold">When (New York)</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="border-b border-line align-top" data-history-row={r.field_name}>
                  <td className="py-1 pr-3">{fieldLabel(r.field_name)}</td>
                  <td className="whitespace-pre-line py-1 pr-3">{show(r, r.old_value)}</td>
                  <td className="whitespace-pre-line py-1 pr-3">{show(r, r.new_value)}</td>
                  <td className="py-1 pr-3">{r.changed_by_name ?? "Unknown"}</td>
                  <td className="py-1">{formatNyDateTime(r.changed_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </details>
  );
}

function OtherProfileForm({ profile, onSaved, onDirty }: { profile: CompanyProfile; onSaved: () => void; onDirty: (id: string, dirty: boolean) => void }) {
  const { supabase } = useSupabase();
  const initial = useMemo(() => {
    const v = emptyValues();
    for (const k of OTHER_PROFILE_FIELDS) v[k] = ((profile as unknown as Record<string, string | null>)[otherColumn(k)] ?? "") as string;
    return v;
  }, [profile]);
  const [values, setValues] = useState(initial);
  const [errors, setErrors] = useState<ProfileErrors>({});
  const [saving, setSaving] = useState(false);
  const dirty = !same(values, initial);
  useEffect(() => onDirty(profile.id, dirty), [dirty, onDirty, profile.id]);
  const save = async () => {
    // Same rules as the business form; purchase order profiles need a brand and legal name.
    const all = validateProfile(values);
    const errs: ProfileErrors = {};
    for (const k of OTHER_PROFILE_FIELDS) {
      const e = all[k];
      if (!e) continue;
      if (e.endsWith("is required.") && k !== "brand_name" && k !== "legal_name") continue;
      errs[k] = e;
    }
    setErrors(errs);
    if (Object.keys(errs).length) return;
    setSaving(true);
    try {
      await saveOtherProfile(supabase, profile.id, values);
      toast.success(`Saved ${values.brand_name.trim()}.`);
      onSaved();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSaving(false);
    }
  };
  return (
    <section className={`${card} space-y-3`} aria-labelledby={`other-${profile.id}`} data-other-profile={profile.id}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id={`other-${profile.id}`} className="text-sm font-semibold">
          {profile.display_name}
        </h3>
        <button type="button" className={btnPrimary} onClick={save} disabled={saving}>
          {saving ? "Saving…" : "Save"}
        </button>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {OTHER_PROFILE_FIELDS.map((k) => (
          <ProfileField
            key={k}
            idPrefix={`other-${profile.id}`}
            fieldKey={k}
            values={values}
            errors={errors}
            onChange={(key, v) => setValues((s) => ({ ...s, [key]: v }))}
            requiredOverride={k === "brand_name" || k === "legal_name"}
          />
        ))}
      </div>
    </section>
  );
}

export function BusinessProfilesPage() {
  const { supabase, user } = useSupabase();
  const router = useRouter();
  const params = useSearchParams();
  const business: BusinessKey = isBusinessKey(params.get("business")) ? (params.get("business") as BusinessKey) : "botaniqals";

  const [rows, setRows] = useState<BusinessProfileRow[] | null>(null);
  const [companyProfiles, setCompanyProfiles] = useState<CompanyProfile[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [values, setValues] = useState<ProfileValues>(emptyValues);
  const [errors, setErrors] = useState<ProfileErrors>({});
  const [message, setMessage] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [history, setHistory] = useState<HistoryRow[] | null>(null);
  const [otherDirty, setOtherDirty] = useState<Record<string, boolean>>({});

  const row = rows?.find((r) => r.business_key === business) ?? null;
  const saved = useMemo(() => valuesFromRow(row), [row]);
  const dirty = !!row && !same(values, saved);
  const guard = useUnsavedChangesGuard(dirty || Object.values(otherDirty).some(Boolean));
  const onOtherDirty = useCallback((id: string, d: boolean) => setOtherDirty((s) => (s[id] === d ? s : { ...s, [id]: d })), []);

  const load = useCallback(async () => {
    try {
      const data = await loadProfilesPage(supabase);
      setRows(data.profiles);
      setCompanyProfiles(data.companyProfiles);
      setLoadError(null);
    } catch (e) {
      setLoadError((e as Error).message);
    }
  }, [supabase]);
  useEffect(() => {
    if (!user) return;
    void load();
  }, [user, load]);

  // The form follows the selected business's saved row.
  useEffect(() => {
    setValues(saved);
    setErrors({});
    setMessage(null);
  }, [saved]);

  const profileId = row?.id ?? null;
  const loadRowHistory = useCallback(async () => {
    if (!profileId) return;
    try {
      setHistory(await loadHistory(supabase, profileId));
    } catch (e) {
      setHistory([]);
      toast.error((e as Error).message);
    }
  }, [supabase, profileId]);
  useEffect(() => {
    void loadRowHistory();
  }, [loadRowHistory]);

  const switchTo = async (key: BusinessKey) => {
    if (key === business) return;
    if (dirty && !(await guard.confirmLeave())) return;
    guard.release();
    setHistory(null);
    router.replace(`/business-profiles?business=${key}`);
  };

  const onChange = (k: ProfileFieldKey | "company_profile_id", v: string) => setValues((s) => ({ ...s, [k]: v }));

  const save = async () => {
    setMessage(null);
    const errs = validateProfile(values);
    setErrors(errs);
    if (Object.keys(errs).length) {
      setMessage("Check the highlighted fields.");
      return;
    }
    setSaving(true);
    try {
      const next = await saveProfile(supabase, business, values);
      setRows((rs) => (rs ?? []).map((r) => (r.business_key === business ? next : r)));
      guard.release();
      toast.success(`${BUSINESS_LABEL[business]} profile saved.`);
      void loadRowHistory();
    } catch (e) {
      if (e instanceof ProfileSaveError) {
        setErrors(e.fields);
        setMessage(e.message);
      } else setMessage((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const linkedElsewhere = new Set((rows ?? []).filter((r) => r.business_key !== business && r.company_profile_id).map((r) => r.company_profile_id!));
  const linkOptions = companyProfiles.filter((c) => (!c.archived_at || c.id === values.company_profile_id) && !linkedElsewhere.has(c.id));
  const linkedIds = new Set((rows ?? []).map((r) => r.company_profile_id).filter(Boolean) as string[]);
  const others = companyProfiles.filter((c) => !c.archived_at && !linkedIds.has(c.id));
  const incomplete = !!row && !row.completed_at;
  const missing = missingRequired(values);

  return (
    <div className="mx-auto max-w-6xl space-y-4 text-fg">
      {guard.modal}
      <div>
        <h1 className="text-2xl font-semibold">Business Profiles</h1>
        <p className="text-sm">The name, address, contacts and document details for each business. Invoices, purchase orders and wholesale line sheets use these.</p>
      </div>

      <div role="tablist" aria-label="Business" className="inline-flex rounded-md border border-line-strong bg-surface p-0.5">
        {BUSINESS_KEYS.map((k) => (
          <button
            key={k}
            type="button"
            role="tab"
            aria-selected={k === business}
            data-business-tab={k}
            onClick={() => void switchTo(k)}
            className={`rounded px-3 py-1.5 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 ${
              k === business ? "bg-emerald-700 text-white" : "text-fg hover:bg-surface-strong"
            }`}
          >
            {BUSINESS_LABEL[k]}
          </button>
        ))}
      </div>

      {loadError && (
        <p className={errorBox} role="alert">
          {loadError}
        </p>
      )}
      {!rows && !loadError && <p className="text-xs">Loading…</p>}
      {rows && !row && <p className={errorBox}>This business has no profile yet. Run the business_profiles migration.</p>}

      {row && (
        <>
          {incomplete && (
            <div className={warnBox} role="status" data-testid="incomplete-banner">
              <p className="font-semibold">{INCOMPLETE_BANNER}</p>
              <p className="mt-1">
                Until then, documents keep using the current purchase order profile and Invoice settings values.
                {missing.length ? ` Still needed: ${missing.join(", ")}.` : " Everything required is filled in: save to switch."}
              </p>
            </div>
          )}
          {message && (
            <p className={errorBox} role="alert">
              {message}
            </p>
          )}

          <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
            <form
              className={`${card} space-y-5`}
              aria-label={`${BUSINESS_LABEL[business]} profile`}
              onSubmit={(e) => {
                e.preventDefault();
                void save();
              }}
              noValidate
            >
              {PROFILE_SECTIONS.map((section) => (
                <fieldset key={section} className="space-y-3" data-section={section}>
                  <legend className="text-sm font-semibold">{section}</legend>
                  {section === "Business" && (
                    <div>
                      <label htmlFor="bp-link" className={labelCls}>
                        Linked purchase order profile
                      </label>
                      <select
                        id="bp-link"
                        value={values.company_profile_id}
                        onChange={(e) => onChange("company_profile_id", e.target.value)}
                        aria-invalid={!!errors.company_profile_id}
                        aria-describedby="bp-link-help"
                        className={`${input} ${errors.company_profile_id ? "border-red-500" : ""}`}
                      >
                        <option value="">Not linked</option>
                        {linkOptions.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.display_name} ({c.po_prefix}){c.archived_at ? " (archived)" : ""}
                          </option>
                        ))}
                      </select>
                      <div id="bp-link-help">
                        <Hint>Purchase orders, invoices and line sheets for this business use the profile linked here. Saving copies the letterhead into it; PO numbering, terms and defaults stay on Purchase Order settings.</Hint>
                      </div>
                      {!values.company_profile_id && (
                        <p className={`${warnBox} mt-1`} data-testid="link-warning">
                          Not linked: purchase orders, invoices and line sheets won&apos;t use this profile until you choose the purchase order profile for {BUSINESS_LABEL[business]}.
                        </p>
                      )}
                      <FieldError msg={errors.company_profile_id} />
                    </div>
                  )}
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    {PROFILE_FIELDS.filter((f) => f.section === section).map((f) => (
                      <ProfileField key={f.key} idPrefix="bp" fieldKey={f.key} values={values} errors={errors} onChange={onChange} />
                    ))}
                  </div>
                </fieldset>
              ))}
              <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line pt-3">
                {dirty ? <span className="text-xs">Unsaved changes</span> : row.updated_at ? <span className="text-xs">Last saved {formatNyDateTime(row.updated_at)}</span> : null}
                <button type="submit" className={btnPrimary} disabled={saving}>
                  {saving ? "Saving…" : "Save profile"}
                </button>
              </div>
            </form>
            <div className="space-y-4">
              <DocumentPreviews values={values} />
              <History rows={history} companyProfiles={companyProfiles} />
            </div>
          </div>
        </>
      )}

      {rows && <DocumentEmailsCard business={business} />}

      {rows && others.length > 0 && (
        <section className="space-y-3" aria-labelledby="other-profiles">
          <h2 id="other-profiles" className="text-lg font-semibold">
            Other profiles used on purchase orders
          </h2>
          <p className={infoBox}>These purchase order profiles aren&apos;t linked to BotanIQals or MiniLeaf. Their letterhead is edited here or on Purchase Order settings, as before.</p>
          {others.map((c) => (
            <OtherProfileForm key={c.id} profile={c} onSaved={load} onDirty={onOtherDirty} />
          ))}
        </section>
      )}
    </div>
  );
}
