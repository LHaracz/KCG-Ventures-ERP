/**
 * Rebuilds past documents' PDFs for "Archive existing documents" (server).
 * Purchase orders and invoices print from the details saved with them; line
 * sheets use today's product content and business profile (as when they
 * are downloaded now).
 */
import { fetchPurchaseOrderWithLines } from "@/lib/purchaseOrders";
import { renderPurchaseOrderPdf } from "@/lib/pdf/renderPurchaseOrderPdf";
import { getInvoice } from "@/lib/retail/service";
import { renderInvoicePdf } from "@/lib/retail/renderInvoicePdf";
import { getLineSheet, renderLineSheetPdf, retailerNameOf } from "@/lib/retail/lineSheetService";
import { documentProfilesFor } from "@/lib/businessProfiles/server";
import { nyDateKey } from "./pure";
import type { Regenerators } from "./archive";

/* eslint-disable @typescript-eslint/no-explicit-any -- Supabase client */
export function regeneratorsFor(db: any, request: Request): Regenerators {
  return {
    async purchase_order(id) {
      const po = await fetchPurchaseOrderWithLines(db, id);
      if (!po) return null;
      const pdf = await renderPurchaseOrderPdf(po);
      return { docType: "purchase_order", docId: po.id, docNumber: po.po_number, companyProfileId: po.company_profile_id, counterparty: po.vendor_name, docDate: nyDateKey(po.order_date), pdf };
    },
    async invoice(id) {
      const inv = await getInvoice(db, id);
      const pdf = await renderInvoicePdf(inv);
      return { docType: "invoice", docId: inv.id, docNumber: inv.invoice_number, companyProfileId: inv.company_profile_id, counterparty: inv.retailer_snapshot?.name ?? null, docDate: nyDateKey(inv.invoice_date), pdf };
    },
    async line_sheet(id) {
      const sheet = await getLineSheet(db, id);
      const retailerName = await retailerNameOf(db, sheet.retailer_id);
      const pdf = await renderLineSheetPdf(db, sheet, { retailerName, profiles: () => documentProfilesFor(request) });
      return {
        docType: "line_sheet",
        docId: sheet.id,
        docNumber: sheet.name,
        companyProfileId: sheet.company_profile_id,
        counterparty: retailerName ?? sheet.prepared_for ?? null,
        docDate: nyDateKey(sheet.prices_saved_at ?? sheet.created_at),
        pdf,
      };
    },
  };
}
