"use client";

/**
 * The "Email" button on an invoice, purchase order or line sheet, its dialog
 * (editable preview), and the "Emailed {date}" chip.
 *
 * The button shows only for people with Send document emails (Admins always)
 * who can view the document type; the server checks both again. It is
 * disabled, with a note, when the business has no sender address. Edits in
 * the dialog apply to this email only. One press of Send sends once (a key
 * per dialog); a failure keeps the dialog and its edits.
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useAccess } from "@/components/access/AccessProvider";
import { useSupabase } from "@/components/InstantProvider";
import { Dialog } from "@/components/procurement/ProcurementForms";
import { btn, btnPrimary } from "@/components/procurement/ProcurementUi";
import { Skeleton } from "@/components/ui/Skeleton";
import { StatusChip } from "@/components/ui/StatusChip";
import { toast } from "@/components/ui/Toast";
import { useUnsavedChangesGuard } from "@/components/ui/useUnsavedChangesGuard";
import { SendError, fetchSenderStatus, prepareEmail, sendEmail, type Prepared } from "@/lib/documentEmail/client";
import { EMAIL_DOC_LABEL, NO_SENDER_MESSAGE, formatBytes, longNyDate, paragraphs, segments, unresolvedIn, validateSend, type EmailDocType, type SendErrors } from "@/lib/documentEmail/pure";
import { formatNyDateTime } from "@/lib/nyTime";

const inputCls =
  "w-full rounded-md border border-line-strong bg-surface px-2 py-1.5 text-xs text-fg placeholder:text-fg-muted shadow-sm focus:border-emerald-600 focus:outline-none focus:ring-1 focus:ring-emerald-600 read-only:bg-surface-muted";
const labelCls = "mb-1 block text-xs font-medium text-fg-1";
const markCls = "rounded bg-amber-100 px-0.5 text-black";

/** Who can view each type: purchase orders with Purchase Orders, invoices and line sheets admin only (as the pages). */
export function useCanEmail(docType: EmailDocType): boolean {
  const { me, has } = useAccess();
  if (!me?.active) return false;
  const canView = docType === "purchase_order" ? has("inventory.purchase_orders") : me.isAdmin;
  return canView && has("documents.send_emails");
}

const newKey = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : "10000000-1000-4000-8000-100000000000".replace(/[018]/g, (c) => (Number(c) ^ (Math.floor(Math.random() * 16) >> (Number(c) / 4))).toString(16));

export function EmailDocumentButton({
  docType,
  docId,
  deleted,
  className = btn,
  onPreviewPdf,
  onSent,
}: {
  docType: EmailDocType;
  docId: string;
  deleted?: boolean;
  className?: string;
  /** Opens the document's own PDF preview (the attachment is that PDF). */
  onPreviewPdf?: () => void;
  onSent?: () => void;
}) {
  const allowed = useCanEmail(docType);
  const [sender, setSender] = useState<"loading" | "none" | "ok">("loading");
  const [open, setOpen] = useState(false);
  const noteId = useId();

  useEffect(() => {
    if (!allowed || deleted) return;
    let cancelled = false;
    fetchSenderStatus(docType, docId)
      .then((r) => !cancelled && setSender(r.sender ? "ok" : "none"))
      .catch(() => !cancelled && setSender("ok")); // the dialog reports any problem
    return () => {
      cancelled = true;
    };
  }, [allowed, deleted, docType, docId]);

  if (!allowed || deleted) return null;
  const noSender = sender === "none";
  return (
    <span className="inline-flex flex-col items-start">
      <button type="button" className={className} disabled={sender !== "ok"} aria-describedby={noSender ? noteId : undefined} onClick={() => setOpen(true)} data-testid="email-document-button">
        Email
      </button>
      {noSender && (
        <span id={noteId} className="mt-0.5 text-[11px] text-fg" data-testid="email-no-sender">
          {NO_SENDER_MESSAGE}
        </span>
      )}
      {open && (
        <EmailDocumentDialog
          docType={docType}
          docId={docId}
          onPreviewPdf={onPreviewPdf}
          onClose={() => setOpen(false)}
          onSent={() => {
            setOpen(false);
            onSent?.();
          }}
        />
      )}
    </span>
  );
}

function Highlighted({ text }: { text: string }) {
  // Every {name} left in the text is unresolved here (the server filled the known ones).
  return (
    <>
      {segments(text, {}, "invoice").map((s, i) =>
        s.kind === "unresolved" ? (
          <mark key={i} className={markCls} data-testid="unresolved-mark">
            {s.text}
          </mark>
        ) : (
          <span key={i}>{s.text}</span>
        ),
      )}
    </>
  );
}

export function EmailDocumentDialog({ docType, docId, onClose, onSent, onPreviewPdf }: { docType: EmailDocType; docId: string; onClose: () => void; onSent: () => void; onPreviewPdf?: () => void }) {
  const [prep, setPrep] = useState<Prepared | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [to, setTo] = useState("");
  const [cc, setCc] = useState("");
  const [bccOn, setBccOn] = useState<Record<string, boolean>>({});
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [rendered, setRendered] = useState(false);
  const [sendAgain, setSendAgain] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [sending, setSending] = useState(false);
  const [errors, setErrors] = useState<SendErrors>({});
  const [sendError, setSendError] = useState<string | null>(null);
  const keyRef = useRef(newKey());
  const inFlight = useRef(false);
  const base = useRef<string>("");
  const ids = { to: useId(), cc: useId(), subject: useId(), body: useId(), again: useId() };

  useEffect(() => {
    let cancelled = false;
    prepareEmail(docType, docId)
      .then((p) => {
        if (cancelled) return;
        setPrep(p);
        setTo(p.to.join(", "));
        setBccOn(Object.fromEntries(p.bcc.map((a) => [a, true])));
        setSubject(p.subject);
        setBody(p.body);
        base.current = JSON.stringify([p.to.join(", "), "", p.bcc, p.subject, p.body]);
      })
      .catch((e: Error) => !cancelled && setLoadError(e.message));
    return () => {
      cancelled = true;
    };
  }, [docType, docId]);

  const bcc = useMemo(() => Object.entries(bccOn).filter(([, on]) => on).map(([a]) => a), [bccOn]);
  const dirty = !!prep && JSON.stringify([to, cc, bcc, subject, body]) !== base.current;
  const guard = useUnsavedChangesGuard(dirty && !sending);
  const unresolved = useMemo(() => [...new Set([...unresolvedIn(subject), ...unresolvedIn(body)])], [subject, body]);
  const label = EMAIL_DOC_LABEL[docType].toLowerCase();

  const close = useCallback(async () => {
    if (sending) return;
    if (dirty && !(await guard.confirmLeave())) return;
    onClose();
  }, [dirty, guard, onClose, sending]);

  const send = async () => {
    if (!prep || inFlight.current) return;
    const check = validateSend({ to, cc, bcc, subject, body }, prep.bcc);
    setErrors(check.errors);
    if (Object.keys(check.errors).length) return;
    if (prep.last && !sendAgain) {
      setErrors({ recipients: "This was already emailed. Tick Send again to send it once more." });
      return;
    }
    if (unresolved.length && !confirming) {
      setConfirming(true);
      return;
    }
    inFlight.current = true;
    setSending(true);
    setSendError(null);
    try {
      const r = await sendEmail({ doc_type: docType, doc_id: docId, idempotency_key: keyRef.current, ...check.value, send_again: sendAgain });
      guard.release();
      toast.success(`Email sent to ${r.to}`);
      onSent();
    } catch (e) {
      const err = e as SendError;
      setErrors(err.errors ?? {});
      setSendError(err.message);
      // The next press is a new attempt (the failed one is recorded).
      if (err.code !== "in_progress") keyRef.current = newKey();
    } finally {
      inFlight.current = false;
      setSending(false);
      setConfirming(false);
    }
  };

  return (
    <Dialog title={`Email ${label}`} onClose={() => void close()} wide>
      {guard.modal}
      {!prep && !loadError && <Skeleton variant="detail" label="Preparing the email" />}
      {loadError && (
        <p role="alert" className="rounded-md border border-red-300 bg-red-50 p-2 text-xs text-danger-800">
          {loadError}
        </p>
      )}
      {prep && !prep.sender && (
        <p role="alert" className="rounded-md border border-amber-300 bg-amber-50 p-2 text-xs text-black" data-testid="dialog-no-sender">
          {NO_SENDER_MESSAGE}.
        </p>
      )}
      {prep?.sender && (
        <form
          className="space-y-3 text-xs text-fg"
          onSubmit={(e) => {
            e.preventDefault();
            void send();
          }}
          data-testid="email-dialog"
        >
          {prep.last && (
            <div className="rounded-md border border-line bg-surface-muted p-2" data-testid="last-emailed">
              <p>
                Last emailed {longNyDate(prep.last.sent_at)} by {prep.last.sender_name}
                {prep.last.first_recipient ? ` to ${prep.last.first_recipient}` : ""}.
              </p>
              <label htmlFor={ids.again} className="mt-1 flex items-center gap-2 font-medium text-fg-1">
                <input id={ids.again} type="checkbox" className="h-4 w-4" checked={sendAgain} onChange={(e) => setSendAgain(e.target.checked)} />
                Send again
              </label>
            </div>
          )}
          <div>
            <span className={labelCls}>From</span>
            <input className={inputCls} value={prep.from ?? ""} readOnly aria-label="From" />
          </div>
          <div>
            <label htmlFor={ids.to} className={labelCls}>
              To
            </label>
            <input id={ids.to} className={inputCls} value={to} onChange={(e) => setTo(e.target.value)} placeholder="name@example.com (separate several with commas)" aria-invalid={!!errors.to} required />
            {errors.to && <p className="mt-0.5 text-danger-600">{errors.to}</p>}
          </div>
          <div>
            <label htmlFor={ids.cc} className={labelCls}>
              CC <span className="font-normal text-fg">(optional)</span>
            </label>
            <input id={ids.cc} className={inputCls} value={cc} onChange={(e) => setCc(e.target.value)} aria-invalid={!!errors.cc} />
            {errors.cc && <p className="mt-0.5 text-danger-600">{errors.cc}</p>}
          </div>
          {prep.bcc.length > 0 && (
            <fieldset>
              <legend className={labelCls}>Hidden copies (BCC, from Business Profiles)</legend>
              <div className="flex flex-wrap gap-1">
                {prep.bcc.map((a) => (
                  <label key={a} className="inline-flex items-center gap-1 rounded-full border border-line-strong bg-surface px-2 py-0.5 text-fg-1">
                    <input type="checkbox" className="h-3.5 w-3.5" checked={!!bccOn[a]} onChange={(e) => setBccOn((m) => ({ ...m, [a]: e.target.checked }))} aria-label={`Send a hidden copy to ${a}`} />
                    {a}
                  </label>
                ))}
              </div>
              {errors.bcc && <p className="mt-0.5 text-danger-600">{errors.bcc}</p>}
            </fieldset>
          )}
          {errors.recipients && <p className="text-danger-600">{errors.recipients}</p>}
          <div>
            <label htmlFor={ids.subject} className={labelCls}>
              Subject
            </label>
            <input id={ids.subject} className={inputCls} value={subject} onChange={(e) => setSubject(e.target.value)} aria-invalid={!!errors.subject} />
            {errors.subject && <p className="mt-0.5 text-danger-600">{errors.subject}</p>}
          </div>
          <div>
            <div className="mb-1 flex items-center justify-between">
              <label htmlFor={ids.body} className="text-xs font-medium text-fg-1">
                Message
              </label>
              <label className="flex items-center gap-1 text-fg-1">
                <input type="checkbox" className="h-3.5 w-3.5" checked={rendered} onChange={(e) => setRendered(e.target.checked)} />
                Rendered preview
              </label>
            </div>
            {rendered ? (
              <div className="rounded-md border border-line bg-surface-muted p-3 text-sm leading-relaxed text-fg" data-testid="rendered-preview">
                <p className="mb-2 font-semibold text-fg-1">
                  <Highlighted text={subject} />
                </p>
                {paragraphs(body).map((p, i) => (
                  <p key={i} className="mb-3 whitespace-pre-line">
                    <Highlighted text={p} />
                  </p>
                ))}
                <p className="mt-3 border-t border-line pt-2 text-xs whitespace-pre-line">{prep.signature.join("\n")}</p>
              </div>
            ) : (
              <textarea id={ids.body} className={`${inputCls} min-h-[180px]`} value={body} onChange={(e) => setBody(e.target.value)} aria-invalid={!!errors.body} />
            )}
            {errors.body && <p className="mt-0.5 text-danger-600">{errors.body}</p>}
            <p className="mt-0.5">Blank lines start a new paragraph. The signature ({prep.signature.join(", ")}) is added below.</p>
          </div>
          {unresolved.length > 0 && (
            <div className="rounded-md border border-amber-300 bg-amber-50 p-2 text-black" data-testid="unresolved-list">
              Still has placeholders with no value: {unresolved.map((k) => `{${k}}`).join(", ")}. Edit them or send as is.
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2 rounded-md border border-line p-2">
            <span aria-hidden="true">📎</span>
            <span className="font-medium text-fg-1" data-testid="attachment-name">
              {prep.attachment.name}
            </span>
            <span>{formatBytes(prep.attachment.size)}</span>
            {onPreviewPdf && (
              <button type="button" className="font-medium text-success-800 underline" onClick={onPreviewPdf}>
                Preview PDF
              </button>
            )}
            {prep.attachment.tooLarge && <span className="text-danger-600">Too large to attach (over 25 MB).</span>}
          </div>
          {sendError && (
            <p role="alert" className="rounded-md border border-red-300 bg-red-50 p-2 text-danger-800" data-testid="send-error">
              {sendError}
            </p>
          )}
          {confirming && (
            <p className="rounded-md border border-amber-300 bg-amber-50 p-2 text-black" role="alert" data-testid="confirm-unresolved">
              Some placeholders have no value and will be sent as written. Press Send anyway to continue.
            </p>
          )}
          <div className="flex justify-end gap-2">
            <button type="button" className={btn} onClick={() => void close()} disabled={sending}>
              Cancel
            </button>
            <button type="submit" className={btnPrimary} disabled={sending || prep.attachment.tooLarge} aria-busy={sending} data-testid="send-button">
              {sending ? "Sending…" : confirming ? "Send anyway" : "Send"}
            </button>
          </div>
        </form>
      )}
    </Dialog>
  );
}

/** "Emailed {date}": the last successful send (emailed_status_for_document), for anyone who can view the document. */
export function EmailedChip({ docType, docId, refreshKey = 0 }: { docType: EmailDocType; docId: string; refreshKey?: number }) {
  const { supabase } = useSupabase();
  const [row, setRow] = useState<{ sent_at: string; sender_name: string; first_recipient: string | null } | null>(null);
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const { data, error } = await supabase.rpc("emailed_status_for_document", { p_doc_type: docType, p_doc_id: docId });
        const r = error ? null : ((Array.isArray(data) ? data[0] : data) ?? null);
        if (!cancelled) setRow(r);
      } catch {
        // Nothing to show.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [supabase, docType, docId, refreshKey]);
  if (!row?.sent_at) return null;
  return (
    <StatusChip
      label={`Emailed ${longNyDate(row.sent_at)}`}
      colorClass="border border-input-border bg-surface text-fg"
      title={`Emailed ${formatNyDateTime(row.sent_at)} (New York) by ${row.sender_name}${row.first_recipient ? ` to ${row.first_recipient}` : ""}`}
      data-testid="emailed-chip"
    />
  );
}

