"use client";

/**
 * Business Profiles › "Document emails" (admins only; the routes and the
 * table also require admin). For the business picked at the top of the
 * page: one tab per document type with its subject, plain-text message,
 * placeholder chips (inserted at the cursor), the hidden-copy (BCC) list and
 * a live preview with invented sample data. Reset restores the default
 * subject and message and keeps the copy list. Saving never changes emails
 * already sent. The last 50 emails sent are listed at the bottom.
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useAccess } from "@/components/access/AccessProvider";
import { btn, btnPrimary } from "@/components/procurement/ProcurementUi";
import { Skeleton } from "@/components/ui/Skeleton";
import { StatusChip } from "@/components/ui/StatusChip";
import { toast } from "@/components/ui/Toast";
import { useUnsavedChangesGuard } from "@/components/ui/useUnsavedChangesGuard";
import { TemplateSaveError, fetchEmailLog, fetchTemplates, saveTemplate, type BusinessTemplates, type LogRow } from "@/lib/documentEmail/client";
import {
  BCC_HELP,
  BCC_MAX,
  DEFAULT_TEMPLATES,
  EMAIL_DOC_LABEL,
  EMAIL_DOC_TYPES,
  PLACEHOLDERS,
  cleanAddress,
  isValidAddress,
  paragraphs,
  sampleValues,
  segments,
  signatureLines,
  token,
  unknownPlaceholders,
  validateTemplate,
  type EmailDocType,
  type TemplateDraft,
  type TemplateErrors,
} from "@/lib/documentEmail/pure";
import { formatNyDateTime } from "@/lib/nyTime";

const inputCls =
  "w-full rounded-md border border-line-strong bg-surface px-2 py-1.5 text-xs text-fg placeholder:text-fg-muted shadow-sm focus:border-emerald-600 focus:outline-none focus:ring-1 focus:ring-emerald-600";
const labelCls = "mb-1 block text-xs font-medium text-fg-1";
const STATUS_LABEL: Record<LogRow["status"], string> = { sending: "Sending", sent: "Sent", failed: "Failed" };
const STATUS_COLOR: Record<LogRow["status"], string> = { sending: "bg-amber-100 text-black", sent: "bg-emerald-100 text-black", failed: "bg-red-100 text-red-800" };

type Drafts = Record<string, TemplateDraft>;
const dkey = (business: string, t: EmailDocType) => `${business}:${t}`;
const sameDraft = (a: TemplateDraft | undefined, b: TemplateDraft | undefined) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

export function DocumentEmailsCard({ business }: { business: string }) {
  const { me } = useAccess();
  if (!me?.isAdmin) return null;
  return <DocumentEmailsCardInner business={business} />;
}

function DocumentEmailsCardInner({ business }: { business: string }) {
  const [data, setData] = useState<BusinessTemplates[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saved, setSaved] = useState<Drafts>({});
  const [drafts, setDrafts] = useState<Drafts>({});
  const [tab, setTab] = useState<EmailDocType>("invoice");
  const [errors, setErrors] = useState<TemplateErrors>({});
  const [saving, setSaving] = useState(false);
  const [newBcc, setNewBcc] = useState("");
  const [log, setLog] = useState<LogRow[] | null>(null);
  const lastField = useRef<{ field: "subject" | "body" }>({ field: "body" });
  const subjectRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const ids = { subject: useId(), body: useId(), bcc: useId(), bccHelp: useId() };

  const load = useCallback(async () => {
    try {
      const [t, l] = await Promise.all([fetchTemplates(), fetchEmailLog().catch(() => ({ rows: [] as LogRow[] }))]);
      const s: Drafts = {};
      for (const b of t.businesses) for (const ty of EMAIL_DOC_TYPES) s[dkey(b.business_key, ty)] = { subject: b.types[ty].template.subject, body: b.types[ty].template.body, bcc_addresses: [...b.types[ty].template.bcc_addresses] };
      setData(t.businesses);
      setSaved(s);
      setDrafts((d) => ({ ...s, ...Object.fromEntries(Object.entries(d).filter(([k, v]) => !sameDraft(v, s[k]))) }));
      setLog(l.rows);
      setLoadError(null);
    } catch (e) {
      setLoadError((e as Error).message);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const k = dkey(business, tab);
  const draft = drafts[k];
  const anyDirty = Object.keys(drafts).some((x) => !sameDraft(drafts[x], saved[x]));
  const dirty = !sameDraft(draft, saved[k]);
  const guard = useUnsavedChangesGuard(anyDirty && !saving);
  const biz = data?.find((b) => b.business_key === business) ?? null;
  const info = biz?.types[tab] ?? null;

  const set = (patch: Partial<TemplateDraft>) => setDrafts((d) => ({ ...d, [k]: { ...d[k], ...patch } }));

  const insert = (name: string) => {
    if (!draft) return;
    const field = lastField.current.field;
    const el = field === "subject" ? subjectRef.current : bodyRef.current;
    const value = draft[field];
    // The field keeps its cursor after losing focus, so this inserts where the person last was.
    const at = Math.min(el?.selectionStart ?? value.length, value.length);
    const end = Math.max(at, Math.min(el?.selectionEnd ?? at, value.length));
    const next = value.slice(0, at) + token(name) + value.slice(end);
    set({ [field]: next } as Partial<TemplateDraft>);
    requestAnimationFrame(() => {
      if (!el) return;
      el.focus();
      const pos = at + token(name).length;
      el.setSelectionRange(pos, pos);
    });
  };

  const addBcc = () => {
    if (!draft) return;
    const a = cleanAddress(newBcc);
    if (!a) return;
    if (!isValidAddress(a)) return setErrors((e) => ({ ...e, bcc_addresses: `${a} isn't a valid email address.` }));
    if (draft.bcc_addresses.some((x) => x.toLowerCase() === a.toLowerCase())) return setNewBcc("");
    if (draft.bcc_addresses.length >= BCC_MAX) return setErrors((e) => ({ ...e, bcc_addresses: `Add at most ${BCC_MAX} copy addresses.` }));
    set({ bcc_addresses: [...draft.bcc_addresses, a] });
    setNewBcc("");
    setErrors((e) => ({ ...e, bcc_addresses: undefined }));
  };

  const reset = () => set({ subject: DEFAULT_TEMPLATES[tab].subject, body: DEFAULT_TEMPLATES[tab].body });

  const save = async () => {
    if (!draft) return;
    const { value, errors: errs } = validateTemplate(draft);
    setErrors(errs);
    if (Object.keys(errs).length) return;
    setSaving(true);
    try {
      const t = await saveTemplate(business, tab, value);
      const next = { subject: t.subject, body: t.body, bcc_addresses: [...t.bcc_addresses] };
      setSaved((s) => ({ ...s, [k]: next }));
      setDrafts((d) => ({ ...d, [k]: next }));
      toast.success(`${EMAIL_DOC_LABEL[tab]} email template saved.`);
    } catch (e) {
      if (e instanceof TemplateSaveError) setErrors(e.errors);
      toast.error((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const switchTab = (t: EmailDocType) => {
    setTab(t);
    setErrors({});
    setNewBcc("");
  };

  const unknown = useMemo(() => (draft ? [...new Set([...unknownPlaceholders(draft.subject, tab), ...unknownPlaceholders(draft.body, tab)])] : []), [draft, tab]);
  const samples = useMemo(() => {
    const s = sampleValues(tab);
    if (biz) {
      s.business_name = biz.signature.business_name;
      if (biz.signature.phone) s.sender_phone = biz.signature.phone;
      if (biz.signature.website) s.sender_website = biz.signature.website;
    }
    return s;
  }, [tab, biz]);

  return (
    <section className="space-y-4 rounded-md border border-line bg-surface p-4 text-xs text-fg" aria-labelledby="document-emails-title" data-testid="document-emails-card">
      {guard.modal}
      <div>
        <h2 id="document-emails-title" className="text-base font-semibold text-fg-1">
          Document emails
        </h2>
        <p>
          The email sent with an invoice, purchase order or line sheet when someone presses Email on it. Each business has its own. The sender edits a copy for each email; saving here never
          changes emails already sent.
        </p>
      </div>
      {loadError && (
        <p role="alert" className="rounded-md border border-red-300 bg-red-50 p-2 text-danger-800">
          {loadError}
        </p>
      )}
      {!data && !loadError && <Skeleton variant="card" cards={1} label="Loading document email templates" />}
      {data && draft && info && (
        <>
          <div role="tablist" aria-label="Document type" className="inline-flex rounded-md border border-line-strong bg-surface p-0.5">
            {EMAIL_DOC_TYPES.map((t) => (
              <button
                key={t}
                type="button"
                role="tab"
                aria-selected={t === tab}
                data-doc-tab={t}
                onClick={() => switchTab(t)}
                className={`rounded px-3 py-1.5 text-xs font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 ${t === tab ? "bg-emerald-700 text-white" : "text-fg-1 hover:bg-surface-strong"}`}
              >
                {EMAIL_DOC_LABEL[t]}
                {!sameDraft(drafts[dkey(business, t)], saved[dkey(business, t)]) ? " •" : ""}
              </button>
            ))}
          </div>
          <p data-testid="template-sender">
            {info.sender_address ? (
              <>
                Sent from <span className="font-medium text-fg-1">{biz!.signature.business_name} &lt;{info.sender_address}&gt;</span>, with replies going to the same address.
              </>
            ) : (
              <span className="rounded bg-amber-50 px-1 text-black">No sender address for {EMAIL_DOC_LABEL[tab].toLowerCase()}s yet: add one in the Contact section above. Until then the Email button is turned off.</span>
            )}
          </p>
          <div className="grid gap-4 lg:grid-cols-2">
            <div className="space-y-3">
              <div>
                <label htmlFor={ids.subject} className={labelCls}>
                  Subject
                </label>
                <input
                  id={ids.subject}
                  ref={subjectRef}
                  className={inputCls}
                  value={draft.subject}
                  onChange={(e) => set({ subject: e.target.value })}
                  onFocus={() => (lastField.current = { field: "subject" })}
                  aria-invalid={!!errors.subject}
                />
                {errors.subject && <p className="mt-0.5 text-danger-600">{errors.subject}</p>}
              </div>
              <div>
                <label htmlFor={ids.body} className={labelCls}>
                  Message
                </label>
                <textarea
                  id={ids.body}
                  ref={bodyRef}
                  className={`${inputCls} min-h-[200px]`}
                  value={draft.body}
                  onChange={(e) => set({ body: e.target.value })}
                  onFocus={() => (lastField.current = { field: "body" })}
                  aria-invalid={!!errors.body}
                />
                {errors.body && <p className="mt-0.5 text-danger-600">{errors.body}</p>}
                <p className="mt-0.5">Plain text. A blank line starts a new paragraph. The signature (business name, phone and website) is added automatically.</p>
              </div>
              <div>
                <p className={labelCls}>Insert a placeholder</p>
                <div className="flex flex-wrap gap-1" data-testid="placeholder-chips">
                  {PLACEHOLDERS[tab].map((p) => (
                    <button
                      key={p.key}
                      type="button"
                      className="rounded-full border border-line-strong bg-surface-muted px-2 py-0.5 font-mono text-[11px] text-fg-1 hover:bg-surface-strong"
                      title={p.label}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => insert(p.key)}
                    >
                      {token(p.key)}
                    </button>
                  ))}
                </div>
                {unknown.length > 0 && (
                  <p className="mt-1 rounded bg-amber-50 p-1 text-black" role="status" data-testid="unknown-placeholders">
                    Not a placeholder for {EMAIL_DOC_LABEL[tab].toLowerCase()}s: {unknown.map(token).join(", ")}. It will be sent as written.
                  </p>
                )}
              </div>
              <fieldset aria-describedby={ids.bccHelp}>
                <legend className={labelCls}>Copy these addresses (BCC)</legend>
                <p id={ids.bccHelp} className="mb-1">
                  {BCC_HELP}
                </p>
                <ul className="mb-1 flex flex-wrap gap-1" data-testid="bcc-list">
                  {draft.bcc_addresses.map((a) => (
                    <li key={a} className="inline-flex items-center gap-1 rounded-full border border-line-strong bg-surface px-2 py-0.5 text-fg-1">
                      {a}
                      <button type="button" aria-label={`Remove ${a}`} className="text-fg hover:text-danger-600" onClick={() => set({ bcc_addresses: draft.bcc_addresses.filter((x) => x !== a) })}>
                        ✕
                      </button>
                    </li>
                  ))}
                  {draft.bcc_addresses.length === 0 && <li>No hidden copies.</li>}
                </ul>
                <div className="flex gap-1">
                  <input
                    id={ids.bcc}
                    className={inputCls}
                    value={newBcc}
                    onChange={(e) => setNewBcc(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        addBcc();
                      }
                    }}
                    placeholder="name@example.com"
                    aria-label="Add a copy address"
                    disabled={draft.bcc_addresses.length >= BCC_MAX}
                  />
                  <button type="button" className={btn} onClick={addBcc} disabled={draft.bcc_addresses.length >= BCC_MAX || !newBcc.trim()}>
                    Add
                  </button>
                </div>
                {errors.bcc_addresses && <p className="mt-0.5 text-danger-600">{errors.bcc_addresses}</p>}
              </fieldset>
            </div>
            <div>
              <p className={labelCls}>Preview (sample data)</p>
              <div className="rounded-md border border-line bg-surface-muted p-3 text-sm leading-relaxed text-fg" data-testid="template-preview">
                <p className="mb-2 font-semibold text-fg-1">
                  <Segments text={draft.subject} values={samples} docType={tab} />
                </p>
                {paragraphs(draft.body).map((p, i) => (
                  <p key={i} className="mb-3 whitespace-pre-line">
                    <Segments text={p} values={samples} docType={tab} />
                  </p>
                ))}
                <p className="mt-3 whitespace-pre-line border-t border-line pt-2 text-xs">{signatureLines(biz!.signature).join("\n")}</p>
              </div>
              <p className="mt-1">A PDF of the document is attached.</p>
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line pt-3">
            {dirty ? <span>Unsaved changes</span> : info.template.saved && info.template.updated_at ? <span>Last saved {formatNyDateTime(info.template.updated_at)}</span> : <span>Using the default</span>}
            <button type="button" className={btn} onClick={reset} data-testid="reset-template">
              Reset to default
            </button>
            <button type="button" className={btnPrimary} onClick={() => void save()} disabled={saving || !dirty} data-testid="save-template">
              {saving ? "Saving…" : "Save"}
            </button>
          </div>
        </>
      )}
      {data && <EmailLog rows={log} />}
    </section>
  );
}

function Segments({ text, values, docType }: { text: string; values: Record<string, string>; docType: EmailDocType }) {
  return (
    <>
      {segments(text, values, docType).map((s, i) =>
        s.kind === "unresolved" ? (
          <mark key={i} className="rounded bg-amber-100 px-0.5 text-black" data-testid="unresolved-mark">
            {s.text}
          </mark>
        ) : (
          <span key={i}>{s.text}</span>
        ),
      )}
    </>
  );
}

function EmailLog({ rows }: { rows: LogRow[] | null }) {
  return (
    <div className="space-y-2 border-t border-line pt-3" data-testid="email-log">
      <h3 className="text-sm font-semibold text-fg-1">Email log</h3>
      <p>The last 50 document emails, newest first (New York time). Admins only.</p>
      {!rows ? (
        <Skeleton variant="table" rows={3} columns={6} label="Loading the email log" />
      ) : rows.length === 0 ? (
        <p>No document emails yet.</p>
      ) : (
        <div className="overflow-x-auto rounded-md border border-line">
          <table className="w-full text-left text-xs">
            <thead className="bg-surface-muted text-fg-1">
              <tr>
                <th className="px-2 py-1.5 font-semibold">Date</th>
                <th className="px-2 py-1.5 font-semibold">Type</th>
                <th className="px-2 py-1.5 font-semibold">Number</th>
                <th className="px-2 py-1.5 font-semibold">Sender</th>
                <th className="px-2 py-1.5 font-semibold">Recipients</th>
                <th className="px-2 py-1.5 font-semibold">Status</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="border-t border-line-soft align-top">
                  <td className="whitespace-nowrap px-2 py-1.5">{formatNyDateTime(r.created_at)}</td>
                  <td className="px-2 py-1.5">{EMAIL_DOC_LABEL[r.doc_type]}</td>
                  <td className="px-2 py-1.5">{r.doc_number ?? "—"}</td>
                  <td className="px-2 py-1.5">{r.sender_name}</td>
                  <td className="px-2 py-1.5">
                    {r.recipients.join(", ")}
                    {r.hidden_copies ? <span className="block">+ {r.hidden_copies} hidden {r.hidden_copies === 1 ? "copy" : "copies"}</span> : null}
                  </td>
                  <td className="px-2 py-1.5">
                    <StatusChip label={STATUS_LABEL[r.status]} colorClass={STATUS_COLOR[r.status]} title={r.error_code ?? undefined} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
