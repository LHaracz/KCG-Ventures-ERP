"use client";

import { useEffect, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import dynamic from "next/dynamic";
import Link from "next/link";
import { AuthGuard } from "@/components/AuthGuard";
import { useSupabase } from "@/components/InstantProvider";
import { formatDate } from "@/lib/date";
import {
  fetchPurchaseOrderWithLines,
  softDeletePurchaseOrder,
  restorePurchaseOrder,
  fetchPurchaseOrderPdfBlob,
  triggerBrowserDownload,
  formatMoney,
  fetchReceivedByLine,
  recordPoReceipt,
  setPoStatus,
  type PurchaseOrderWithLines,
} from "@/lib/purchaseOrders";
import { PoReceivingSection } from "@/components/purchaseOrders/PoReceivingSection";
import { PoStatusChip } from "@/components/purchaseOrders/PoStatusChip";
import { usePageTitle } from "@/components/TabTitle";
import { poTitle } from "@/lib/pageTitle";
import { CopyButton } from "@/components/ui/CopyButton";
import { Skeleton } from "@/components/ui/Skeleton";
import { ArchiveChip } from "@/components/google/ArchiveChip";
import { EmailDocumentButton, EmailedChip } from "@/components/documentEmail/EmailDocument";
import { HistoryButton } from "@/components/activity/HistoryButton";
import { requestCalendarSync } from "@/lib/google/calendarRequest";

// pdfjs-dist touches browser-only globals (canvas, worker) — client-side only.
const PdfViewer = dynamic(() => import("@/components/PdfViewer").then((m) => m.PdfViewer), {
  ssr: false,
  loading: () => <p className="pt-8 text-center text-xs text-fg-muted">Loading viewer…</p>,
});

function Row({ label, value }: { label: string; value: string | null | undefined }) {
  if (!value) return null;
  return (
    <div className="flex justify-between gap-4 text-xs">
      <span className="text-fg-subtle">{label}</span>
      <span className="text-right text-fg-1">{value}</span>
    </div>
  );
}

export default function PurchaseOrderDetailPage() {
  const { user, supabase } = useSupabase();
  const router = useRouter();
  const params = useParams<{ id: string }>();
  const id = params.id;

  const [po, setPo] = useState<PurchaseOrderWithLines | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  usePageTitle(po ? poTitle(po.po_number) : null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [pdfBusy, setPdfBusy] = useState<"preview" | "download" | null>(null);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [emailedKey, setEmailedKey] = useState(0);
  const [received, setReceived] = useState<Map<string, number>>(new Map());

  const load = async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const data = await fetchPurchaseOrderWithLines(supabase, id);
      if (!data) setLoadError("Purchase order not found.");
      else {
        setPo(data);
        // Receipts are read separately so a failure there never hides the PO.
        try {
          setReceived(await fetchReceivedByLine(supabase, data.po_lines.map((l) => l.id)));
        } catch {
          setReceived(new Map());
        }
      }
    } catch (err: any) {
      setLoadError(err.message || "Failed to load this purchase order.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!user) return;
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, id]);

  const handleDelete = async () => {
    if (!po) return;
    setBusy(true);
    setActionError(null);
    try {
      await softDeletePurchaseOrder(supabase, po.id);
      requestCalendarSync();
      setConfirmDelete(false);
      await load();
    } catch (err: any) {
      setActionError(err.message || "Failed to delete this purchase order.");
    } finally {
      setBusy(false);
    }
  };

  const handleRestore = async () => {
    if (!po) return;
    setBusy(true);
    setActionError(null);
    try {
      await restorePurchaseOrder(supabase, po.id);
      requestCalendarSync();
      await load();
    } catch (err: any) {
      setActionError(err.message || "Failed to restore this purchase order.");
    } finally {
      setBusy(false);
    }
  };

  const getAuthToken = async (): Promise<string> => {
    const {
      data: { session },
    } = await supabase.auth.getSession();
    if (!session?.access_token) throw new Error("Unable to verify your session.");
    return session.access_token;
  };

  const handlePreview = async () => {
    if (!po) return;
    setPdfError(null);
    setPdfBusy("preview");
    try {
      const token = await getAuthToken();
      const blob = await fetchPurchaseOrderPdfBlob(token, po.id, "inline");
      setPreviewUrl(URL.createObjectURL(blob));
    } catch (err: any) {
      setPdfError(err.message || "Failed to generate the preview.");
    } finally {
      setPdfBusy(null);
    }
  };

  const closePreview = () => {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setPreviewUrl(null);
  };

  const handleDownload = async () => {
    if (!po) return;
    setPdfError(null);
    setPdfBusy("download");
    try {
      const token = await getAuthToken();
      const blob = await fetchPurchaseOrderPdfBlob(token, po.id, "attachment");
      triggerBrowserDownload(blob, `${po.po_number}.pdf`);
      await load(); // picks up the fresh last_downloaded_at
    } catch (err: any) {
      setPdfError(err.message || "Failed to download the PDF.");
    } finally {
      setPdfBusy(null);
    }
  };

  if (loading) {
    return (
      <AuthGuard>
        <div className="mx-auto max-w-4xl">
          <Skeleton variant="detail" label="Loading purchase order" />
        </div>
      </AuthGuard>
    );
  }

  if (loadError || !po) {
    return (
      <AuthGuard>
        <div className="mx-auto max-w-4xl space-y-3">
          <Link href="/inventory/purchase-orders" className="text-[11px] font-medium text-success-700 underline">
            ← Back to Purchase Orders
          </Link>
          <p className="rounded-md border border-red-300 bg-red-50 p-2 text-xs text-danger-700" role="alert">
            {loadError || "Purchase order not found."}
          </p>
        </div>
      </AuthGuard>
    );
  }

  const snapshot = po.company_snapshot;

  return (
    <AuthGuard>
      <div className="mx-auto max-w-4xl space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <Link href="/inventory/purchase-orders" className="mb-1 inline-block text-[11px] font-medium text-success-700 underline">
              ← Back to Purchase Orders
            </Link>
            <h1 className="text-2xl font-semibold text-fg-1">
              {po.po_number}
              <CopyButton text={po.po_number} what="PO number" className="ml-1" />
              {po.deleted_at && <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold leading-4 ml-2 bg-red-100 text-danger-700">Deleted</span>}
              <span className="ml-2 align-middle">
                <PoStatusChip status={po.status} />
              </span>
              <span className="ml-2 align-middle">
                <ArchiveChip docType="purchase_order" docId={po.id} />
              </span>
              <span className="ml-2 align-middle">
                <EmailedChip docType="purchase_order" docId={po.id} refreshKey={emailedKey} />
              </span>
            </h1>
            <p className="text-sm text-fg">
              {snapshot.display_name} → {po.vendor_name}
            </p>
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={pdfBusy !== null}
              onClick={handlePreview}
              className="rounded-md border border-line-strong bg-surface px-3 py-1.5 text-xs font-medium text-fg-2 shadow-sm hover:bg-surface-muted disabled:cursor-not-allowed disabled:opacity-70"
            >
              {pdfBusy === "preview" ? "Generating…" : "Preview PDF"}
            </button>
            <button
              type="button"
              disabled={pdfBusy !== null}
              onClick={handleDownload}
              className="rounded-md bg-inverse px-3 py-1.5 text-xs font-medium text-white shadow-sm hover:bg-inverse-hover disabled:cursor-not-allowed disabled:opacity-70"
            >
              {pdfBusy === "download" ? "Generating…" : "Download PDF"}
            </button>
            <EmailDocumentButton
              docType="purchase_order"
              docId={po.id}
              deleted={!!po.deleted_at}
              className="rounded-md border border-line-strong bg-surface px-3 py-1.5 text-xs font-medium text-fg-2 shadow-sm hover:bg-surface-muted disabled:cursor-not-allowed disabled:opacity-70"
              onPreviewPdf={() => void handlePreview()}
              onSent={() => setEmailedKey((k) => k + 1)}
            />
            <HistoryButton
              kind="purchase_order"
              id={po.id}
              title={`PO ${po.po_number}`}
              className="rounded-md border border-line-strong bg-surface px-3 py-1.5 text-xs font-medium text-fg-2 shadow-sm hover:bg-surface-muted"
            />
            {!po.deleted_at && (
              <>
                <Link
                  href={`/inventory/purchase-orders/new?duplicateFrom=${po.id}`}
                  className="rounded-md border border-line-strong bg-surface px-3 py-1.5 text-xs font-medium text-fg-2 shadow-sm hover:bg-surface-muted"
                >
                  Duplicate
                </Link>
                <Link
                  href={`/inventory/purchase-orders/${po.id}/edit`}
                  className="rounded-md border border-line-strong bg-surface px-3 py-1.5 text-xs font-medium text-fg-2 shadow-sm hover:bg-surface-muted"
                >
                  Edit
                </Link>
                <button
                  type="button"
                  onClick={() => setConfirmDelete(true)}
                  className="rounded-md border border-red-300 bg-surface px-3 py-1.5 text-xs font-medium text-danger-600 shadow-sm hover:bg-red-50"
                >
                  Delete
                </button>
              </>
            )}
            {po.deleted_at && (
              <button
                type="button"
                disabled={busy}
                onClick={handleRestore}
                className="rounded-md bg-emerald-700 px-3 py-1.5 text-xs font-medium text-white shadow-sm hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-70"
              >
                {busy ? "Restoring…" : "Restore"}
              </button>
            )}
          </div>
        </div>

        {actionError && (
          <p className="rounded-md border border-red-300 bg-red-50 p-2 text-xs text-danger-700" role="alert">
            {actionError}
          </p>
        )}
        {pdfError && (
          <p className="rounded-md border border-red-300 bg-red-50 p-2 text-xs text-danger-700" role="alert">
            {pdfError}
          </p>
        )}
        {po.last_downloaded_at && (
          <p className="text-[11px] text-fg-subtle">Last downloaded {formatDate(po.last_downloaded_at)}.</p>
        )}

        <section className="grid gap-4 rounded-md border border-line bg-surface p-4 sm:grid-cols-2">
          <div className="space-y-1">
            <p className="text-xs font-semibold uppercase tracking-wide text-fg-subtle">From</p>
            <p className="text-sm font-medium text-fg-1">{snapshot.legal_name}</p>
            {snapshot.address_line1 && <p className="text-xs text-fg-3">{snapshot.address_line1}</p>}
            {snapshot.address_line2 && <p className="text-xs text-fg-3">{snapshot.address_line2}</p>}
            <p className="text-xs text-fg-3">
              {[snapshot.city, snapshot.state].filter(Boolean).join(", ")} {snapshot.zip}
            </p>
            {snapshot.phone && <p className="text-xs text-fg-3">{snapshot.phone}</p>}
            {snapshot.email && <p className="text-xs text-fg-3">{snapshot.email}</p>}
          </div>
          <div className="space-y-1">
            <p className="text-xs font-semibold uppercase tracking-wide text-fg-subtle">Vendor</p>
            <p className="text-sm font-medium text-fg-1">{po.vendor_name}</p>
            {po.vendor_contact_name && <p className="text-xs text-fg-3">{po.vendor_contact_name}</p>}
            <p className="text-xs text-fg-3">{po.vendor_address_line1}</p>
            {po.vendor_address_line2 && <p className="text-xs text-fg-3">{po.vendor_address_line2}</p>}
            <p className="text-xs text-fg-3">
              {po.vendor_city}, {po.vendor_state} {po.vendor_zip}
            </p>
            {po.vendor_phone && <p className="text-xs text-fg-3">{po.vendor_phone}</p>}
            {po.vendor_email && <p className="text-xs text-fg-3">{po.vendor_email}</p>}
          </div>
        </section>

        <section className="grid gap-2 rounded-md border border-line bg-surface p-4 sm:grid-cols-2">
          <Row label="Order date" value={formatDate(po.order_date)} />
          <Row label="Needed by" value={formatDate(po.needed_by_date)} />
          <Row label="Payment terms" value={po.payment_terms} />
          <Row label="Shipping method" value={po.shipping_method} />
          <Row label="Freight terms" value={po.freight_terms} />
          <Row label="Reference #" value={po.reference_number} />
          <Row label="Prepared by" value={po.prepared_by_name} />
          <Row label="Authorized by" value={`${po.authorized_by_name} (${po.authorized_by_title})`} />
          <Row label="Buyer phone" value={po.buyer_phone} />
          <Row label="Buyer email" value={po.buyer_email} />
        </section>

        <section className="rounded-md border border-line bg-surface p-4">
          <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-fg-subtle">Ship to</p>
          <p className="text-xs text-fg-1">{po.ship_to.name}</p>
          {po.ship_to.contact_name && <p className="text-xs text-fg-3">{po.ship_to.contact_name}</p>}
          <p className="text-xs text-fg-3">{po.ship_to.address_line1}</p>
          {po.ship_to.address_line2 && <p className="text-xs text-fg-3">{po.ship_to.address_line2}</p>}
          <p className="text-xs text-fg-3">
            {po.ship_to.city}, {po.ship_to.state} {po.ship_to.zip}
          </p>
          {po.ship_to.delivery_instructions && <p className="mt-1 text-[11px] text-fg-subtle">{po.ship_to.delivery_instructions}</p>}
        </section>

        <section className="rounded-md border border-line bg-surface p-4">
          <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-fg-subtle">Line items</p>
          <div className="overflow-x-auto">
            <table className="min-w-full border-collapse text-left text-xs">
              <thead className="bg-surface-muted text-[11px] text-fg-subtle">
                <tr>
                  <th className="px-2 py-1 font-medium">Item #</th>
                  <th className="px-2 py-1 font-medium">Description</th>
                  <th className="px-2 py-1 font-medium">Qty</th>
                  <th className="px-2 py-1 font-medium">Unit</th>
                  <th className="px-2 py-1 font-medium">Unit price</th>
                  <th className="px-2 py-1 font-medium">Line total</th>
                </tr>
              </thead>
              <tbody>
                {po.po_lines.map((line) => (
                  <tr key={line.id} className="border-b border-line-soft">
                    <td className="px-2 py-1 text-fg-3">{line.item_number || "—"}</td>
                    <td className="px-2 py-1 text-fg-1">{line.description}</td>
                    <td className="px-2 py-1 text-fg-3">{line.quantity}</td>
                    <td className="px-2 py-1 text-fg-3">{line.unit}</td>
                    <td className="px-2 py-1 text-fg-3">{formatMoney(line.unit_price)}</td>
                    <td className="px-2 py-1 text-fg-3">{formatMoney(line.line_total)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="mt-3 ml-auto max-w-xs space-y-1 text-xs text-fg-3">
            <div className="flex justify-between">
              <span>Subtotal</span>
              <span>{formatMoney(po.subtotal)}</span>
            </div>
            <div className="flex justify-between">
              <span>Shipping</span>
              <span>{formatMoney(po.shipping_cost)}</span>
            </div>
            <div className="flex justify-between">
              <span>Tax{po.tax_exempt ? " (exempt)" : ` (${po.tax_rate_percent}%)`}</span>
              <span>{formatMoney(po.tax_amount)}</span>
            </div>
            <div className="flex justify-between border-t border-line pt-1 text-sm font-semibold text-fg-1">
              <span>Total</span>
              <span>{formatMoney(po.total)}</span>
            </div>
          </div>
        </section>

        <PoReceivingSection
          status={po.status}
          statusNote={po.status_note}
          statusChangedAt={po.status_changed_at}
          lines={po.po_lines}
          received={received}
          deleted={!!po.deleted_at}
          actions={{
            recordReceipt: async (args) => {
              await recordPoReceipt(supabase, args);
              await load();
            },
            setStatus: async (status, note) => {
              await setPoStatus(supabase, po.id, status, note);
              requestCalendarSync();
              await load();
            },
          }}
        />

        {(po.special_instructions || po.terms_text || po.notes_to_vendor || po.internal_notes) && (
          <section className="space-y-3 rounded-md border border-line bg-surface p-4">
            {po.special_instructions && (
              <div>
                <p className="text-xs font-semibold uppercase tracking-wide text-fg-subtle">Special instructions</p>
                <p className="mt-1 whitespace-pre-wrap text-xs text-fg-3">{po.special_instructions}</p>
              </div>
            )}
            {po.notes_to_vendor && (
              <div>
                <p className="text-xs font-semibold uppercase tracking-wide text-fg-subtle">Notes to vendor</p>
                <p className="mt-1 whitespace-pre-wrap text-xs text-fg-3">{po.notes_to_vendor}</p>
              </div>
            )}
            {po.terms_text && (
              <div>
                <p className="text-xs font-semibold uppercase tracking-wide text-fg-subtle">Terms &amp; conditions</p>
                <p className="mt-1 whitespace-pre-wrap text-xs text-fg-3">{po.terms_text}</p>
              </div>
            )}
            {po.internal_notes && (
              <div>
                <p className="text-xs font-semibold uppercase tracking-wide text-fg-subtle">Internal notes (not printed on the PO)</p>
                <p className="mt-1 whitespace-pre-wrap text-xs text-fg-3">{po.internal_notes}</p>
              </div>
            )}
          </section>
        )}

        {previewUrl && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onClick={closePreview}>
            <div className="flex h-[90vh] w-full max-w-3xl flex-col" onClick={(e) => e.stopPropagation()}>
              <div className="mb-2 flex items-center justify-between">
                <h2 className="text-sm font-semibold text-white">{po.po_number} — Preview</h2>
                <button
                  type="button"
                  onClick={closePreview}
                  className="rounded-md bg-surface px-2 py-1 text-xs font-medium text-fg-2 hover:bg-surface-strong"
                >
                  Close
                </button>
              </div>
              <div className="flex-1">
                <PdfViewer fileUrl={previewUrl} />
              </div>
            </div>
          </div>
        )}

        {confirmDelete && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={() => setConfirmDelete(false)}>
            <div className="w-full max-w-md rounded-md border border-line bg-surface p-4" onClick={(e) => e.stopPropagation()}>
              <h2 className="text-sm font-semibold text-fg-1">Delete {po.po_number}?</h2>
              <p className="mt-2 text-xs text-fg-3">
                This PO will be hidden from the list and marked deleted. Its number ({po.po_number}) is never reused. You can restore it later from the
                "Show deleted" view.
              </p>
              <div className="mt-4 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setConfirmDelete(false)}
                  className="rounded-md border border-line-strong bg-surface px-3 py-1.5 text-xs font-medium text-fg-2 hover:bg-surface-muted"
                >
                  Keep PO
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleDelete}
                  className="rounded-md bg-red-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-red-700 disabled:cursor-not-allowed disabled:opacity-70"
                >
                  {busy ? "Deleting…" : "Delete PO"}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </AuthGuard>
  );
}
