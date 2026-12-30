/** The text on each page of a rendered PDF (pdfjs), with zero-width break hints removed. */
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

export async function pdfPageTexts(buf: Uint8Array | Buffer): Promise<string[]> {
  const doc = await getDocument({ data: new Uint8Array(buf), useSystemFonts: false, isEvalSupported: false }).promise;
  const out: string[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const tc = await page.getTextContent();
    out.push(
      (tc.items as Array<{ str?: string }>)
        .map((x) => x.str ?? "")
        .join(" ")
        .replace(/\u200b/g, "")
        .replace(/\s+/g, " "),
    );
  }
  await doc.destroy();
  return out;
}
