"use client";

/**
 * "Where this appears": HTML previews of the parts of the invoice, purchase
 * order and line sheet PDFs that these fields fill, live from the form. The
 * PDF components are react-pdf (not HTML), so these mirror their text and
 * order rather than reusing them. Paper is white in both themes, like the PDFs.
 */
import { documentEmail, remitTextLines, type ProfileValues } from "@/lib/businessProfiles/profile";

const t = (s: string) => s.trim();
const cityLine = (v: ProfileValues) => [t(v.city), [t(v.state), t(v.zip)].filter(Boolean).join(" ")].filter(Boolean).join(", ");
const addressLines = (v: ProfileValues) => [t(v.address_line1), t(v.address_line2), cityLine(v), t(v.country)].filter(Boolean);

const paper = "rounded-md border border-zinc-300 bg-white p-3 text-[11px] leading-snug text-zinc-900 shadow-sm";
const muted = "text-zinc-600";
const label = "text-[9px] font-bold uppercase tracking-wide text-zinc-700";

function Placeholder({ text }: { text: string }) {
  return <span className="italic text-zinc-600">{text}</span>;
}

export function InvoicePreview({ v }: { v: ProfileValues }) {
  const legal = t(v.legal_name);
  const remit = remitTextLines(v.remit_to);
  const email = documentEmail(v, "invoice") ?? "";
  return (
    <div className={paper} data-preview="invoice" aria-label="Invoice preview">
      <div className="flex justify-between gap-3">
        <div>
          <p className="text-[15px] font-bold">{t(v.brand_name) || <Placeholder text="Brand name" />}</p>
          {legal && legal !== t(v.brand_name) ? <p className={muted}>{legal}</p> : null}
        </div>
        <p className="text-[15px] font-bold tracking-wider">INVOICE</p>
      </div>
      <div className="mt-2">
        <p className={label}>From</p>
        <p className="font-bold">{t(v.brand_name)}</p>
        {[...addressLines(v), t(v.phone), email, t(v.website)].filter(Boolean).map((l, i) => (
          <p key={i} className={muted}>
            {l}
          </p>
        ))}
      </div>
      <div className="mt-2 rounded border border-zinc-300 bg-zinc-50 p-2">
        {remit.length ? (
          <>
            <p className="font-bold">Mail checks to:</p>
            {remit.map((l, i) => (
              <p key={i} className={muted}>
                {l}
              </p>
            ))}
          </>
        ) : null}
        <p className="font-semibold">Payable to: {t(v.payable_to) || legal || <Placeholder text="Legal name" />}</p>
        {t(v.payment_instructions) ? <p className="mt-1 border-t border-zinc-300 pt-1 whitespace-pre-line">{t(v.payment_instructions)}</p> : null}
      </div>
      <div className="mt-2 border-t border-zinc-300 pt-1 text-center text-[9px] text-zinc-600">
        <p>
          {legal} · INV-0001{email ? ` · Questions about this invoice? Contact ${email}` : ""}
        </p>
        {t(v.invoice_footer) ? <p>{t(v.invoice_footer)}</p> : null}
      </div>
    </div>
  );
}

export function PurchaseOrderPreview({ v }: { v: ProfileValues }) {
  const legal = t(v.legal_name);
  return (
    <div className={paper} data-preview="purchase-order" aria-label="Purchase order preview">
      <div className="flex justify-between gap-3">
        <div>
          <p className="text-[14px] font-bold">{legal || <Placeholder text="Legal name" />}</p>
          <p className={muted}>{t(v.brand_name)}</p>
        </div>
        <p className="text-[14px] font-bold">PURCHASE ORDER</p>
      </div>
      <div className="mt-2">
        <p className={label}>Bill to</p>
        <p className="font-bold">{legal}</p>
        {[t(v.address_line1), t(v.address_line2), cityLine(v), t(v.phone), documentEmail(v, "purchase_order") ?? ""].filter(Boolean).map((l, i) => (
          <p key={i} className={muted}>
            {l}
          </p>
        ))}
      </div>
      <p className="mt-2 border-t border-zinc-300 pt-1 text-center text-[9px] text-zinc-600">
        {legal}
        {t(v.po_footer) ? ` \u2014 ${t(v.po_footer)}` : ""}
      </p>
    </div>
  );
}

export function LineSheetPreview({ v }: { v: ProfileValues }) {
  const contact = [t(v.contact_name), t(v.contact_email), t(v.contact_phone)].filter(Boolean);
  return (
    <div className={paper} data-preview="line-sheet" aria-label="Line sheet preview">
      <div className="flex justify-between gap-3">
        <div>
          <p className="text-[15px] font-bold">{t(v.brand_name) || <Placeholder text="Brand name" />}</p>
          {[t(v.address_line1), t(v.address_line2), cityLine(v), t(v.phone), documentEmail(v, "line_sheet") ?? "", t(v.website)].filter(Boolean).map((l, i) => (
            <p key={i} className={muted}>
              {l}
            </p>
          ))}
        </div>
        <p className="text-right text-[14px] font-bold tracking-wider">WHOLESALE LINE SHEET</p>
      </div>
      <div className="mt-2 rounded border border-zinc-300 bg-zinc-50 p-2">
        <p className={label}>Contact</p>
        {contact.length ? (
          contact.map((c, i) => (
            <p key={i} className={i === 0 ? "font-semibold" : ""}>
              {c}
            </p>
          ))
        ) : (
          <Placeholder text="No primary contact: sheets without their own contact leave this blank" />
        )}
      </div>
      <p className="mt-2 border-t border-zinc-300 pt-1 text-[9px] text-zinc-600">{t(v.legal_name)} · Wholesale line sheet</p>
    </div>
  );
}

export function DocumentPreviews({ values }: { values: ProfileValues }) {
  return (
    <section className="rounded-md border border-line bg-surface p-4 text-fg" aria-labelledby="where-this-appears">
      <h2 id="where-this-appears" className="text-sm font-semibold">
        Where this appears
      </h2>
      <p className="mt-1 text-xs text-fg">
        A preview of the invoice, purchase order and line sheet parts these fields fill, as you type. It mirrors the PDFs&apos; text and order (the PDFs themselves are drawn separately). Nothing changes until you save.
      </p>
      <div className="mt-3 grid gap-3 lg:grid-cols-3">
        <div>
          <p className="mb-1 text-xs font-semibold">Invoice</p>
          <InvoicePreview v={values} />
        </div>
        <div>
          <p className="mb-1 text-xs font-semibold">Purchase order</p>
          <PurchaseOrderPreview v={values} />
        </div>
        <div>
          <p className="mb-1 text-xs font-semibold">Line sheet</p>
          <LineSheetPreview v={values} />
        </div>
      </div>
    </section>
  );
}
