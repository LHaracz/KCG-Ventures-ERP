/**
 * The purchase order PDF as a Buffer (server only): the PO's saved letterhead
 * and lines, with its logo when it can be read. Shared by the download route
 * and the Drive archive's "Archive existing documents".
 */
import { renderToBuffer } from "@react-pdf/renderer";
import { downloadCompanyLogoBytes } from "@/lib/companyLogoStorage";
import { PurchaseOrderPdfDocument } from "@/lib/pdf/purchaseOrderPdf";
import type { PurchaseOrderWithLines } from "@/lib/purchaseOrders";

export async function renderPurchaseOrderPdf(po: PurchaseOrderWithLines): Promise<Buffer> {
  let logoDataUri: string | null = null;
  if (po.company_snapshot.logo_path) {
    const logo = await downloadCompanyLogoBytes(po.company_snapshot.logo_path);
    if (logo) {
      logoDataUri = `data:${logo.mimeType};base64,${Buffer.from(logo.bytes).toString("base64")}`;
    }
    // A missing/unreadable logo is never fatal — the PDF just renders without one.
  }
  return renderToBuffer(<PurchaseOrderPdfDocument po={po} logoDataUri={logoDataUri} />);
}
