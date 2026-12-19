"use client";

/**
 * Marketing Hub tabs: Calendar (list and month views; entries are scheduled
 * from the Ad Library and open in a popover), Claims (review is Admin
 * only), Products (profiles and hashtags), Templates and Settings (Admin
 * only).
 */
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { CharCounter } from "@/components/ui/CharCounter";
import { limitCounter } from "@/lib/descriptionLimit";
import {
  createClaimApi,
  reviewClaimApi,
  saveProfileApi,
  saveRiskyWordApi,
  saveTemplateApi,
  signedAssetUrlsApi,
  submitClaimApi,
  updateClaimApi,
  type GrowthApiError,
  type MarketingData,
} from "@/lib/growth/client";
import { TEMPLATE_PLACEHOLDERS, applyTemplate, scanText } from "@/lib/growth/text";
import { addDays, todayNy } from "@/lib/growth/dates";
import type { Asset, Claim, Post, Template } from "@/lib/growth/marketingService";
import { useUrlParams } from "./useUrlParams";
import { AvoidListSection, EntryPopover, PillarMixStrip, ScheduleDialog, entryChip, rhythmLabel } from "./LibraryCalendar";
import { HashtagField, useToast } from "./LibraryCaptions";
import { ClosingLinesSection } from "./LibraryTabs";
import { Badge, Checkbox, Chip, ConfirmDialog, Dialog, ErrorSummary, Select, TextArea, TextField, btn, btnPrimary, card, errorBox, fmtDate, infoBox, input, warnBox } from "./GrowthUi";

type TabProps = { data: MarketingData; reload: () => Promise<void> };

export const PLATFORMS = [
  { value: "instagram", label: "Instagram" },
  { value: "tiktok", label: "TikTok" },
  { value: "facebook", label: "Facebook" },
  { value: "youtube", label: "YouTube" },
  { value: "other", label: "Other" },
];
const POST_STATUSES = [
  { value: "idea", label: "Idea", tone: "zinc" },
  { value: "scripting", label: "Scripting", tone: "blue" },
  { value: "filming", label: "Filming", tone: "blue" },
  { value: "editing", label: "Editing", tone: "amber" },
  { value: "ready", label: "Ready", tone: "green" },
  { value: "scheduled", label: "Scheduled", tone: "green" },
  { value: "posted", label: "Posted", tone: "green" },
] as const;
const BUSINESSES = [
  { value: "botaniqals", label: "BotanIQals" },
  { value: "minileaf", label: "MiniLeaf" },
  { value: "brand", label: "Brand (both)" },
];
const CLAIM_TYPES = [
  { value: "ingredient_fact", label: "Ingredient fact" },
  { value: "benefit", label: "Benefit" },
  { value: "comparison", label: "Comparison" },
  { value: "certification", label: "Certification" },
  { value: "other", label: "Other" },
];
const CLAIM_STATUS: Record<string, { label: string; tone: "zinc" | "blue" | "green" | "red" | "amber" }> = {
  draft: { label: "Draft", tone: "zinc" },
  in_review: { label: "In review", tone: "blue" },
  approved: { label: "Approved", tone: "green" },
  rejected: { label: "Rejected", tone: "red" },
  retired: { label: "Retired", tone: "zinc" },
};
export const CLAIMS_BANNER =
  "Claims must be reviewed against the rules that apply to each product (supplements and cosmetics are regulated differently). Approval here does not replace a regulatory review.";

const label = (list: ReadonlyArray<{ value: string; label: string }>, v: string | null) => list.find((x) => x.value === v)?.label ?? v ?? "—";
const statusChip = (s: string) => {
  const x = POST_STATUSES.find((p) => p.value === s);
  return <Chip tone={x?.tone ?? "zinc"}>{x?.label ?? s}</Chip>;
};

export function CopyButton({ text, labelText = "Copy" }: { text: string; labelText?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className={btn}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        } catch {
          setDone(false);
        }
      }}
    >
      {done ? "Copied" : labelText}
    </button>
  );
}

export function RiskyWarnings({ texts, words }: { texts: Array<string | null | undefined>; words: string[] }) {
  const found = [...new Set(texts.flatMap((t) => scanText(t, words).map((m) => m.phrase)))];
  if (found.length === 0) return null;
  return (
    <p className={warnBox} data-testid="risky-warning">
      Words to check: {found.map((w) => `"${w}"`).join(", ")}. These may need review (for example disease or cure claims).
    </p>
  );
}

const activeWords = (data: MarketingData) => data.riskyWords.filter((w) => !w.archived_at).map((w) => w.phrase);

// --- Products --------------------------------------------------------------------------------
export function ProductsTab({ data, reload }: TabProps) {
  const [editing, setEditing] = useState<string | null>(null);
  const images = data.assets.filter((a) => a.source === "upload" && (a.mime_type ?? "").startsWith("image/") && a.status !== "archived");
  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  const primaryIds = data.profiles.map((p) => p.primary_asset_id).filter((x): x is string => !!x);
  const key = primaryIds.join(",");
  useEffect(() => {
    if (!key) return;
    void signedAssetUrlsApi(key.split(","), false, "thumb").then((r) => setThumbs(r.urls)).catch(() => undefined);
  }, [key]);
  if (data.products.length === 0) return <p className="rounded-md border border-dashed border-line-strong p-6 text-center text-sm">No BotanIQals products in Formulation yet.</p>;
  return (
    <section className="grid grid-cols-1 gap-4 lg:grid-cols-2" data-testid="product-cards">
      <p className={`${infoBox} lg:col-span-2`}>BotanIQals products from Formulation, including ones still in development. MiniLeaf has no product profiles. Ingredients here are typed as they appear on the label; nothing is read from formulas.</p>
      {data.products.map((p) => {
        const profile = data.profiles.find((x) => x.formulation_product_id === p.id) ?? null;
        const approved = data.claims.filter((c) => c.status === "approved" && c.formulation_product_id === p.id);
        const words = activeWords(data);
        return (
          <div key={p.id} className={`${card} space-y-2`} data-testid="product-card">
            <div className="flex items-start justify-between gap-2">
              <div className="flex gap-3">
                {profile?.primary_asset_id && thumbs[profile.primary_asset_id] ? (
                  // eslint-disable-next-line @next/next/no-img-element -- short-lived signed URL from private storage
                  <img src={thumbs[profile.primary_asset_id]} alt={`${p.name} primary photo`} className="h-16 w-16 rounded object-cover" />
                ) : (
                  <div className="flex h-16 w-16 items-center justify-center rounded bg-surface-strong text-[10px]">No photo</div>
                )}
                <div>
                  <h2 className="text-base font-semibold">{p.name}</h2>
                  {p.in_development && <Badge tone="amber">In development</Badge>}
                  <p className="text-sm">{profile?.tagline ?? "No tagline yet"}</p>
                </div>
              </div>
              <button type="button" className={btn} onClick={() => setEditing(p.id)}>Edit profile</button>
            </div>
            {profile?.short_description && <p className="text-sm">{profile.short_description}</p>}
            <RiskyWarnings texts={[profile?.tagline, profile?.short_description, profile?.long_description, profile?.key_points, profile?.hashtags]} words={words} />
            <div>
              <p className="text-xs font-semibold">Approved claims</p>
              {approved.length === 0 ? (
                <p className="text-xs">None yet.</p>
              ) : (
                <ul className="space-y-1">
                  {approved.map((c) => (
                    <li key={c.id} className="flex items-center justify-between gap-2 text-sm">
                      <span>{c.claim_text}</span>
                      <CopyButton text={c.claim_text} />
                    </li>
                  ))}
                </ul>
              )}
            </div>
            {editing === p.id && <ProfileDialog productName={p.name} productId={p.id} profile={profile} images={images} words={words} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); void reload(); }} />}
          </div>
        );
      })}
    </section>
  );
}

export function ProfileDialog({
  productName,
  productId,
  profile,
  images,
  words,
  onClose,
  onSaved,
}: {
  productName: string;
  productId: string;
  profile: MarketingData["profiles"][number] | null;
  images: Asset[];
  words: string[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [v, setV] = useState({
    tagline: profile?.tagline ?? "",
    short_description: profile?.short_description ?? "",
    long_description: profile?.long_description ?? "",
    label_ingredients: profile?.label_ingredients ?? "",
    key_points: profile?.key_points ?? "",
    hashtags: profile?.hashtags ?? "",
    do_not_say: profile?.do_not_say ?? "",
    primary_asset_id: profile?.primary_asset_id ?? "",
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<string | null>(null);
  const set = (k: keyof typeof v) => (x: string) => setV((s) => ({ ...s, [k]: x }));
  const save = async () => {
    // Typed text is never cut: over the limit, saving waits until it's shortened.
    const counter = limitCounter(v.short_description);
    if (counter.state === "over") {
      setMessage("Some fields are missing or not valid.");
      setErrors({ short_description: `Short description: ${counter.message}` });
      return;
    }
    try {
      await saveProfileApi(productId, { ...v, primary_asset_id: v.primary_asset_id || null });
      onSaved();
    } catch (e) {
      setMessage((e as Error).message);
      setErrors((e as GrowthApiError).fields ?? {});
    }
  };
  return (
    <Dialog title={`Profile: ${productName}`} onClose={onClose} wide>
      <div className="space-y-3 text-fg">
        <ErrorSummary message={message} errors={errors} />
        <TextField name="p-tagline" label={`Tagline (${v.tagline.length}/150)`} value={v.tagline} onChange={set("tagline")} error={errors.tagline} />
        <TextArea
          name="p-short"
          label="Short description (printed on line sheets)"
          value={v.short_description}
          onChange={set("short_description")}
          rows={3}
          error={errors.short_description}
          hint={<CharCounter text={v.short_description} id="p-short-counter" />}
        />
        <TextArea name="p-long" label="Long description" value={v.long_description} onChange={set("long_description")} rows={4} error={errors.long_description} />
        <TextArea name="p-ingredients" label="Ingredients as they appear on the label" value={v.label_ingredients} onChange={set("label_ingredients")} rows={3} error={errors.label_ingredients} hint="Typed by hand from the label. Never read from the formula." />
        <TextArea name="p-points" label="Key points" value={v.key_points} onChange={set("key_points")} rows={3} error={errors.key_points} />
        <HashtagField name="p-hashtags" value={v.hashtags} onChange={set("hashtags")} error={errors.hashtags} />
        <TextArea name="p-dont" label="Do not say" value={v.do_not_say} onChange={set("do_not_say")} rows={2} error={errors.do_not_say} />
        <Select
          name="p-photo"
          label="Primary photo"
          value={v.primary_asset_id}
          onChange={set("primary_asset_id")}
          options={[{ value: "", label: "None" }, ...images.map((a) => ({ value: a.id, label: a.title }))]}
          error={errors.primary_asset_id}
          hint="Uploaded images from the Assets tab."
        />
        <RiskyWarnings texts={[v.tagline, v.short_description, v.long_description, v.key_points, v.hashtags]} words={words} />
        <div className="flex justify-end gap-2">
          <button type="button" className={btn} onClick={onClose}>Cancel</button>
          <button type="button" className={btnPrimary} onClick={save}>Save profile</button>
        </div>
      </div>
    </Dialog>
  );
}

// --- Claims ----------------------------------------------------------------------------------
export function ClaimsTab({ data, reload }: TabProps) {
  const today = todayNy();
  const [status, setStatus] = useState("");
  const [product, setProduct] = useState("");
  const [editing, setEditing] = useState<Claim | "new" | null>(null);
  const [reviewing, setReviewing] = useState<{ claim: Claim; action: "approve" | "reject" | "retire" } | null>(null);
  const [history, setHistory] = useState<Claim | null>(null);
  const [error, setError] = useState<string | null>(null);
  const productName = (id: string | null) => (id ? data.products.find((p) => p.id === id)?.name ?? "Unknown product" : "Brand-wide");
  const rows = data.claims.filter((c) => (!status || c.status === status) && (!product || (product === "brand" ? !c.formulation_product_id : c.formulation_product_id === product)));
  const act = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
      await reload();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <section className="space-y-3">
      <p className={warnBox} data-testid="claims-banner">{CLAIMS_BANNER}</p>
      {error && <p className={errorBox} role="alert">{error}</p>}
      <div className="flex flex-wrap items-end gap-2">
        <select aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)} className={`${input} w-40`}>
          <option value="">All statuses</option>
          {Object.entries(CLAIM_STATUS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
        </select>
        <select aria-label="Product" value={product} onChange={(e) => setProduct(e.target.value)} className={`${input} w-48`}>
          <option value="">All products</option>
          <option value="brand">Brand-wide</option>
          {data.products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        <button type="button" className={`${btnPrimary} ml-auto`} onClick={() => setEditing("new")}>New claim</button>
      </div>
      {rows.length === 0 ? (
        <p className="rounded-md border border-dashed border-line-strong p-6 text-center text-sm">No claims match.</p>
      ) : (
        <div className="overflow-x-auto rounded-md border border-line bg-surface">
          <table className="min-w-full text-left text-xs" data-testid="claims-table">
            <thead className="bg-surface-muted">
              <tr>{["Claim", "Product", "Type", "Status", "Reviewed by", "Review again on", ""].map((h) => <th key={h || "a"} className="px-3 py-2 font-semibold">{h || <span className="sr-only">Actions</span>}</th>)}</tr>
            </thead>
            <tbody>
              {rows.map((c) => {
                const due = c.status === "approved" && c.review_again_on && c.review_again_on <= today;
                return (
                  <tr key={c.id} className={`border-t border-line-soft align-top ${due ? "bg-amber-50" : ""}`} data-testid="claim-row">
                    <td className="max-w-md px-3 py-2">
                      {c.claim_text}
                      {c.review_note && <p className="mt-1 text-[11px]">Review note: {c.review_note}</p>}
                    </td>
                    <td className="px-3 py-2">{productName(c.formulation_product_id)}</td>
                    <td className="px-3 py-2">{label(CLAIM_TYPES, c.claim_type)}</td>
                    <td className="px-3 py-2"><Chip tone={CLAIM_STATUS[c.status].tone}>{CLAIM_STATUS[c.status].label}</Chip></td>
                    <td className="px-3 py-2">{c.reviewed_by_name ?? "—"}</td>
                    <td className="px-3 py-2">{fmtDate(c.review_again_on)}{due && <div><Badge tone="amber">Review due</Badge></div>}</td>
                    <td className="whitespace-nowrap px-3 py-2">
                      <div className="flex flex-wrap justify-end gap-1">
                        {c.status === "approved" && <CopyButton text={c.claim_text} />}
                        {c.status !== "retired" && <button type="button" className={btn} onClick={() => setEditing(c)}>Edit</button>}
                        {(c.status === "draft" || c.status === "rejected") && <button type="button" className={btn} onClick={() => act(() => submitClaimApi(c.id))}>Submit for review</button>}
                        {data.is_admin && c.status !== "approved" && c.status !== "retired" && <button type="button" className={btn} onClick={() => setReviewing({ claim: c, action: "approve" })}>Approve</button>}
                        {data.is_admin && (c.status === "in_review" || c.status === "approved") && <button type="button" className={btn} onClick={() => setReviewing({ claim: c, action: "reject" })}>Reject</button>}
                        {data.is_admin && c.status !== "retired" && <button type="button" className={btn} onClick={() => setReviewing({ claim: c, action: "retire" })}>Retire</button>}
                        <button type="button" className={btn} onClick={() => setHistory(c)}>History</button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {editing && <ClaimDialog data={data} claim={editing === "new" ? null : editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); void reload(); }} />}
      {reviewing && <ReviewDialog r={reviewing} onClose={() => setReviewing(null)} onDone={() => { setReviewing(null); void reload(); }} />}
      {history && (
        <Dialog title="Claim history" onClose={() => setHistory(null)} wide>
          <ul className="space-y-1 text-xs text-fg" data-testid="claim-history">
            {data.claimEvents.filter((e) => e.claim_id === history.id).map((e) => (
              <li key={e.id}>
                <span className="font-medium">{new Date(e.created_at).toLocaleString("en-US", { timeZone: "America/New_York", dateStyle: "medium", timeStyle: "short" })}</span> · {e.actor_name ?? "Unknown"} · {e.event.replace(/_/g, " ")}
                {e.note ? ` (${e.note})` : ""}
                {e.claim_text_snapshot && <div className="pl-3">“{e.claim_text_snapshot}”</div>}
              </li>
            ))}
          </ul>
        </Dialog>
      )}
    </section>
  );
}

function ClaimDialog({ data, claim, onClose, onSaved }: { data: MarketingData; claim: Claim | null; onClose: () => void; onSaved: () => void }) {
  const [v, setV] = useState({
    claim_text: claim?.claim_text ?? "",
    formulation_product_id: claim?.formulation_product_id ?? "",
    claim_type: claim?.claim_type ?? "benefit",
    evidence_note: claim?.evidence_note ?? "",
    evidence_url: claim?.evidence_url ?? "",
    review_again_on: claim?.review_again_on ?? "",
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<string | null>(null);
  const set = (k: keyof typeof v) => (x: string) => setV((s) => ({ ...s, [k]: x }));
  const textChanged = !!claim && claim.status === "approved" && v.claim_text.trim() !== claim.claim_text;
  const save = async (submit: boolean) => {
    try {
      const body = { ...v, formulation_product_id: v.formulation_product_id || null };
      if (claim) {
        await updateClaimApi(claim.id, body);
        if (submit) await submitClaimApi(claim.id);
      } else await createClaimApi({ ...body, submit });
      onSaved();
    } catch (e) {
      setMessage((e as Error).message);
      setErrors((e as GrowthApiError).fields ?? {});
    }
  };
  return (
    <Dialog title={claim ? "Edit claim" : "New claim"} onClose={onClose} wide>
      <div className="space-y-3 text-fg">
        <ErrorSummary message={message} errors={errors} />
        <TextArea name="c-text" label={`Claim (${v.claim_text.length}/500)`} value={v.claim_text} onChange={set("claim_text")} rows={3} error={errors.claim_text} />
        {textChanged && <p className={warnBox} data-testid="reset-warning">This will reset it to draft and it must be approved again.</p>}
        <RiskyWarnings texts={[v.claim_text]} words={activeWords(data)} />
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Select name="c-product" label="Product" value={v.formulation_product_id} onChange={set("formulation_product_id")} options={[{ value: "", label: "Brand-wide" }, ...data.products.map((p) => ({ value: p.id, label: p.name }))]} error={errors.formulation_product_id} />
          <Select name="c-type" label="Type" value={v.claim_type} onChange={set("claim_type")} options={CLAIM_TYPES} />
          <TextField name="c-url" label="Evidence link" value={v.evidence_url} onChange={set("evidence_url")} placeholder="https://" error={errors.evidence_url} />
          <TextField name="c-again" label="Review again on" type="date" value={v.review_again_on} onChange={set("review_again_on")} error={errors.review_again_on} />
        </div>
        <TextArea name="c-evidence" label="Evidence note" value={v.evidence_note} onChange={set("evidence_note")} rows={3} error={errors.evidence_note} />
        <div className="flex justify-end gap-2">
          <button type="button" className={btn} onClick={onClose}>Cancel</button>
          <button type="button" className={btn} onClick={() => save(false)}>Save as draft</button>
          <button type="button" className={btnPrimary} onClick={() => save(true)}>Save and submit for review</button>
        </div>
      </div>
    </Dialog>
  );
}

function ReviewDialog({ r, onClose, onDone }: { r: { claim: Claim; action: "approve" | "reject" | "retire" }; onClose: () => void; onDone: () => void }) {
  const [note, setNote] = useState("");
  const [again, setAgain] = useState(r.claim.review_again_on ?? addDays(todayNy(), 365));
  const [error, setError] = useState<string | null>(null);
  const titles = { approve: "Approve claim", reject: "Reject claim", retire: "Retire claim" };
  return (
    <ConfirmDialog
      title={titles[r.action]}
      confirmLabel={titles[r.action].split(" ")[0]}
      busy={false}
      error={error}
      onConfirm={async () => {
        try {
          await reviewClaimApi(r.claim.id, { action: r.action, note, review_again_on: r.action === "approve" ? again : undefined });
          onDone();
        } catch (e) {
          setError((e as Error).message);
        }
      }}
      onClose={onClose}
    >
      <p className="text-sm">“{r.claim.claim_text}”</p>
      <TextArea name="review-note" label={r.action === "reject" ? "Note (required)" : "Note"} value={note} onChange={setNote} rows={2} />
      {r.action === "approve" && <TextField name="review-again" label="Review again on" type="date" value={again} onChange={setAgain} />}
      <p className="text-[11px]">{CLAIMS_BANNER}</p>
    </ConfirmDialog>
  );
}

// --- Calendar ----------------------------------------------------------------------------------
export function CalendarTab({ data, reload }: TabProps) {
  const today = todayNy();
  const [view, setView] = useState<"list" | "month">("list");
  const [month, setMonth] = useState(today.slice(0, 7));
  const [f, setF] = useState({ platform: "", status: "", owner: "", product: "", business: "", mine: false });
  const [opened, setOpened] = useState<Post | null>(null);
  const [scheduling, setScheduling] = useState<{ entry: Post | null } | null>(null);
  const [toastNode, toast] = useToast();
  const url = useUrlParams();
  const showRhythm = url.get("cal_rhythm") !== "0";
  const deepLink = url.get("post");
  useEffect(() => {
    if (!deepLink) return;
    const p = data.posts.find((x) => x.id === deepLink);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- open the entry named in the URL once the data is loaded
    if (p) setOpened(p);
  }, [deepLink, data.posts]);
  const close = () => {
    setOpened(null);
    if (deepLink) url.set({ post: null });
  };
  const me = data.me;
  const rows = data.posts.filter(
    (p) =>
      !p.archived_at &&
      (!f.platform || p.platform === f.platform) &&
      (!f.status || p.status === f.status) &&
      (!f.owner || p.owner_account_id === f.owner) &&
      (!f.product || p.formulation_product_id === f.product) &&
      (!f.business || p.business === f.business) &&
      (!f.mine || (me && p.owner_account_id === me)),
  );
  const sorted = [...rows].sort((a, b) => (a.scheduled_date ?? "9999").localeCompare(b.scheduled_date ?? "9999") || (a.scheduled_time ?? "").localeCompare(b.scheduled_time ?? ""));
  const owner = (id: string | null) => data.employees.find((e) => e.id === id)?.name ?? "—";
  const changed = async (message: string) => {
    close();
    setScheduling(null);
    toast(message);
    await reload();
  };
  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-end gap-2">
        <div className="flex rounded-md border border-line-strong" role="group" aria-label="View">
          <button type="button" className={`px-3 py-1.5 text-xs ${view === "list" ? "bg-surface-strong font-semibold" : ""}`} aria-pressed={view === "list"} onClick={() => setView("list")}>List</button>
          <button type="button" className={`px-3 py-1.5 text-xs ${view === "month" ? "bg-surface-strong font-semibold" : ""}`} aria-pressed={view === "month"} onClick={() => setView("month")}>Month</button>
        </div>
        <select aria-label="Platform" value={f.platform} onChange={(e) => setF({ ...f, platform: e.target.value })} className={`${input} w-32`}><option value="">All platforms</option>{PLATFORMS.map((x) => <option key={x.value} value={x.value}>{x.label}</option>)}</select>
        <select aria-label="Status" value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })} className={`${input} w-32`}><option value="">All statuses</option>{POST_STATUSES.map((x) => <option key={x.value} value={x.value}>{x.label}</option>)}</select>
        <select aria-label="Owner" value={f.owner} onChange={(e) => setF({ ...f, owner: e.target.value })} className={`${input} w-36`}><option value="">Anyone</option>{data.employees.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
        <select aria-label="Product" value={f.product} onChange={(e) => setF({ ...f, product: e.target.value })} className={`${input} w-36`}><option value="">All products</option>{data.products.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
        <select aria-label="Business" value={f.business} onChange={(e) => setF({ ...f, business: e.target.value })} className={`${input} w-32`}><option value="">All businesses</option>{BUSINESSES.map((x) => <option key={x.value} value={x.value}>{x.label}</option>)}</select>
        <Checkbox name="mine" label="Mine" checked={f.mine} onChange={(v) => setF({ ...f, mine: v })} />
        <Checkbox name="cal-rhythm" label="Show rhythm hints" checked={showRhythm} onChange={(v) => url.set({ cal_rhythm: v ? null : "0" })} />
        <div className="ml-auto">
          <button type="button" className={btnPrimary} onClick={() => setScheduling({ entry: null })}>New post</button>
        </div>
      </div>
      <PillarMixStrip data={data} />
      {showRhythm && view === "list" && <UpcomingRhythm data={data} posts={rows} today={today} />}
      {view === "list" ? (
        sorted.length === 0 ? (
          <p className="rounded-md border border-dashed border-line-strong p-6 text-center text-sm">No posts match.</p>
        ) : (
          <div className="overflow-x-auto rounded-md border border-line bg-surface">
            <table className="min-w-full text-left text-xs" data-testid="posts-table">
              <thead className="bg-surface-muted"><tr>{["Date", "Post", "Platform", "Status", "Owner"].map((h) => <th key={h} className="px-3 py-2 font-semibold">{h}</th>)}</tr></thead>
              <tbody>
                {sorted.map((p) => (
                  <tr key={p.id} className="border-t border-line-soft align-top">
                    <td className="px-3 py-2">{fmtDate(p.scheduled_date)}{p.scheduled_time ? ` ${p.scheduled_time}` : ""}</td>
                    <td className="px-3 py-2"><button type="button" className="font-medium underline" onClick={() => setOpened(p)} data-testid="entry-chip">{entryChip(data, p)}</button></td>
                    <td className="px-3 py-2">{label(PLATFORMS, p.platform)}</td>
                    <td className="px-3 py-2">{statusChip(p.status)}</td>
                    <td className="px-3 py-2">{owner(p.owner_account_id)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      ) : (
        <MonthGrid month={month} setMonth={setMonth} posts={rows} today={today} onOpen={setOpened} chip={(p) => entryChip(data, p)} rhythmFor={showRhythm ? (d) => rhythmLabel(data, d) : undefined} />
      )}
      {opened && <EntryPopover data={data} post={opened} onClose={close} onEdit={() => { const e = opened; close(); setScheduling({ entry: e }); }} onChanged={changed} />}
      {scheduling && <ScheduleDialog data={data} entry={scheduling.entry} onClose={() => setScheduling(null)} onDone={changed} />}
      {toastNode}
    </section>
  );
}

/** List view: the active rhythm label for empty days in the next 14 days. */
function UpcomingRhythm({ data, posts, today }: { data: MarketingData; posts: Post[]; today: string }) {
  const days = Array.from({ length: 14 }, (_, i) => addDays(today, i)).filter((d) => !posts.some((p) => p.scheduled_date === d));
  const hints = days.map((d) => ({ d, label: rhythmLabel(data, d) })).filter((x) => x.label);
  if (hints.length === 0) return null;
  return (
    <div className="rounded-md border border-line bg-surface p-2 text-[11px]" data-testid="upcoming-rhythm">
      <p className="mb-1 font-semibold">Open days in the next 14 days, with the rhythm</p>
      <ul className="flex flex-wrap gap-x-4 gap-y-1">
        {hints.map((h) => <li key={h.d}>{fmtDate(h.d)}: {h.label}</li>)}
      </ul>
    </div>
  );
}

function MonthGrid({ month, setMonth, posts, today, onOpen, chip, rhythmFor }: { month: string; setMonth: (m: string) => void; posts: Post[]; today: string; onOpen: (p: Post) => void; chip: (p: Post) => string; rhythmFor?: (date: string) => string | null }) {
  const [y, m] = month.split("-").map(Number);
  const first = `${month}-01`;
  const startDow = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
  const daysIn = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const cells: Array<string | null> = [...Array(startDow).fill(null), ...Array.from({ length: daysIn }, (_, i) => addDays(first, i))];
  while (cells.length % 7) cells.push(null);
  const shift = (d: number) => {
    const t = new Date(Date.UTC(y, m - 1 + d, 1));
    setMonth(`${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, "0")}`);
  };
  const title = new Date(Date.UTC(y, m - 1, 1)).toLocaleString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
  const unscheduled = posts.filter((p) => !p.scheduled_date);
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <button type="button" className={btn} onClick={() => shift(-1)} aria-label="Previous month">←</button>
        <h2 className="w-40 text-center text-sm font-semibold">{title}</h2>
        <button type="button" className={btn} onClick={() => shift(1)} aria-label="Next month">→</button>
      </div>
      <div className="grid grid-cols-7 gap-px overflow-hidden rounded-md border border-line bg-surface-stronger text-xs" data-testid="month-grid">
        {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d) => <div key={d} className="bg-surface-muted px-1 py-1 text-center font-semibold">{d}</div>)}
        {cells.map((d, i) => (
          <div key={i} className={`min-h-24 bg-surface p-1 ${d === today ? "ring-2 ring-inset ring-emerald-600" : ""}`}>
            {d && <div className="text-right text-[11px]">{Number(d.slice(8))}</div>}
            {d && rhythmFor && !posts.some((p) => p.scheduled_date === d) && rhythmFor(d) && <p className="text-[10px] leading-tight" data-testid="rhythm-hint">{rhythmFor(d)}</p>}
            {d && posts.filter((p) => p.scheduled_date === d).map((p) => (
              <button key={p.id} type="button" onClick={() => onOpen(p)} className="mb-0.5 block w-full truncate rounded border border-line px-1 text-left">
                {statusChip(p.status)} {chip(p)}
              </button>
            ))}
          </div>
        ))}
      </div>
      {unscheduled.length > 0 && <p className="text-xs">No date yet: {unscheduled.map((p, i) => <span key={p.id}>{i > 0 && ", "}<button type="button" className="underline" onClick={() => onOpen(p)}>{chip(p)}</button></span>)}</p>}
    </div>
  );
}

function templateVars(data: MarketingData, productId: string) {
  const product = data.products.find((p) => p.id === productId);
  const profile = data.profiles.find((p) => p.formulation_product_id === productId);
  return { product_name: product?.name, tagline: profile?.tagline, short_description: profile?.short_description, hashtags: profile?.hashtags, link: "" };
}

export function TemplatesTab({ data, reload }: TabProps) {
  const [editing, setEditing] = useState<Template | "new" | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const rows = data.templates.filter((t) => !!t.archived_at === showArchived);
  return (
    <section className="space-y-3">
      <p className={infoBox}>Placeholders: {TEMPLATE_PLACEHOLDERS.map((p) => `{${p}}`).join(", ")}. They fill from the product&apos;s profile when you use a template on a post.</p>
      {error && <p className={errorBox} role="alert">{error}</p>}
      <div className="flex items-center justify-between">
        <Checkbox name="tpl-archived" label="Show archived" checked={showArchived} onChange={setShowArchived} />
        <button type="button" className={btnPrimary} onClick={() => setEditing("new")}>New template</button>
      </div>
      {rows.length === 0 ? (
        <p className="rounded-md border border-dashed border-line-strong p-6 text-center text-sm">No templates.</p>
      ) : (
        <ul className="space-y-2">
          {rows.map((t) => (
            <li key={t.id} className={`${card} space-y-1`}>
              <div className="flex items-center justify-between gap-2">
                <p className="font-medium">{t.name} {t.platform && <Badge>{label(PLATFORMS, t.platform)}</Badge>}</p>
                <div className="flex gap-1">
                  {!t.archived_at && <button type="button" className={btn} onClick={() => setEditing(t)}>Edit</button>}
                  <button
                    type="button"
                    className={btn}
                    onClick={async () => {
                      setError(null);
                      try {
                        await saveTemplateApi(t.id, t.archived_at ? { restore: true } : { archive: true });
                        await reload();
                      } catch (e) {
                        setError((e as Error).message);
                      }
                    }}
                  >
                    {t.archived_at ? "Restore" : "Archive"}
                  </button>
                </div>
              </div>
              <pre className="whitespace-pre-wrap text-xs">{t.body}</pre>
            </li>
          ))}
        </ul>
      )}
      {editing && <TemplateDialog data={data} template={editing === "new" ? null : editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); void reload(); }} />}
      <ClosingLinesSection data={data} reload={reload} />
    </section>
  );
}

function TemplateDialog({ data, template, onClose, onSaved }: { data: MarketingData; template: Template | null; onClose: () => void; onSaved: () => void }) {
  const [v, setV] = useState({ name: template?.name ?? "", platform: template?.platform ?? "", body: template?.body ?? "" });
  const [product, setProduct] = useState(data.products[0]?.id ?? "");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const preview = useMemo(() => applyTemplate(v.body, templateVars(data, product)), [v.body, data, product]);
  return (
    <Dialog title={template ? "Edit template" : "New template"} onClose={onClose} wide>
      <div className="space-y-3 text-fg">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <TextField name="t-name" label="Name" value={v.name} onChange={(x) => setV({ ...v, name: x })} required error={errors.name} />
          <Select name="t-platform" label="Platform" value={v.platform} onChange={(x) => setV({ ...v, platform: x })} options={[{ value: "", label: "Any" }, ...PLATFORMS]} />
        </div>
        <TextArea name="t-body" label={`Template (${v.body.length}/2000)`} value={v.body} onChange={(x) => setV({ ...v, body: x })} rows={6} error={errors.body} hint={`Placeholders: ${TEMPLATE_PLACEHOLDERS.map((p) => `{${p}}`).join(", ")}`} />
        <Select name="t-preview-product" label="Preview with" value={product} onChange={setProduct} options={data.products.map((p) => ({ value: p.id, label: p.name }))} />
        <Preview title="Preview">
          <pre className="whitespace-pre-wrap text-xs">{preview.text}</pre>
          {preview.unknown.length > 0 && <p className="text-[11px] text-danger-700">Unknown: {preview.unknown.map((u) => `{${u}}`).join(", ")}</p>}
          {preview.missing.length > 0 && <p className="text-[11px]">No value: {preview.missing.map((u) => `{${u}}`).join(", ")}</p>}
        </Preview>
        <div className="flex justify-end gap-2">
          <button type="button" className={btn} onClick={onClose}>Cancel</button>
          <button
            type="button"
            className={btnPrimary}
            onClick={async () => {
              try {
                await saveTemplateApi(template?.id ?? null, v);
                onSaved();
              } catch (e) {
                setErrors((e as GrowthApiError).fields ?? { name: (e as Error).message });
              }
            }}
          >
            Save template
          </button>
        </div>
      </div>
    </Dialog>
  );
}

function Preview({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="rounded-md border border-line bg-surface-muted p-2">
      <p className="mb-1 text-xs font-semibold">{title}</p>
      {children}
    </div>
  );
}

// --- Settings (Admin only) ---------------------------------------------------------------------
export function SettingsTab({ data, reload }: TabProps) {
  const [phrase, setPhrase] = useState("");
  const [note, setNote] = useState("");
  const [editing, setEditing] = useState<{ id: string; phrase: string; note: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
      await reload();
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    }
  };
  return (
    <section className="space-y-3">
      <h2 className="text-sm font-semibold">Watch words</h2>
      <p className={infoBox}>A starter list to catch wording that may need review. It is not a legal check.</p>
      {error && <p className={errorBox} role="alert">{error}</p>}
      <div className="flex flex-wrap items-end gap-2">
        <TextField name="rw-phrase" label="Word or phrase" value={phrase} onChange={setPhrase} />
        <TextField name="rw-note" label="Note (optional)" value={note} onChange={setNote} />
        <button type="button" className={btnPrimary} onClick={async () => { if (await run(() => saveRiskyWordApi(null, { phrase, note }))) { setPhrase(""); setNote(""); } }}>Add</button>
      </div>
      <ul className="divide-y divide-line-soft rounded-md border border-line bg-surface" data-testid="risky-words">
        {data.riskyWords.map((w) => (
          <li key={w.id} className={`flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm ${w.archived_at ? "opacity-60" : ""}`}>
            {editing?.id === w.id ? (
              <span className="flex flex-1 gap-2">
                <input aria-label="Phrase" value={editing.phrase} onChange={(e) => setEditing({ ...editing, phrase: e.target.value })} className={input} />
                <input aria-label="Note" value={editing.note} onChange={(e) => setEditing({ ...editing, note: e.target.value })} className={input} />
              </span>
            ) : (
              <span>
                <span className="font-medium">{w.phrase}</span>
                {w.note && <span className="ml-2 text-xs">{w.note}</span>}
                {w.archived_at && <span className="ml-2"><Badge>Archived</Badge></span>}
              </span>
            )}
            <span className="flex gap-1">
              {editing?.id === w.id ? (
                <>
                  <button type="button" className={btnPrimary} onClick={async () => { if (await run(() => saveRiskyWordApi(w.id, { phrase: editing.phrase, note: editing.note }))) setEditing(null); }}>Save</button>
                  <button type="button" className={btn} onClick={() => setEditing(null)}>Cancel</button>
                </>
              ) : (
                <>
                  {!w.archived_at && <button type="button" className={btn} onClick={() => setEditing({ id: w.id, phrase: w.phrase, note: w.note ?? "" })}>Edit</button>}
                  <button type="button" className={btn} onClick={() => run(() => saveRiskyWordApi(w.id, w.archived_at ? { restore: true } : { archive: true }))}>{w.archived_at ? "Restore" : "Archive"}</button>
                </>
              )}
            </span>
          </li>
        ))}
      </ul>
      <AvoidListSection data={data} reload={reload} />
    </section>
  );
}
