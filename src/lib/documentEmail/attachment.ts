/**
 * The attachment's file name: the same name the Drive archive gives a
 * document's first version (server side: the archive helpers use Node).
 */
import { archiveFileName, typeLabelFor } from "@/lib/google/pure";
import type { EmailDocType } from "./pure";

export function attachmentName(docType: EmailDocType, docNumber: string, counterparty: string | null, date: string): string {
  return archiveFileName({ docNumber, counterparty, date, version: 1, typeLabel: typeLabelFor(docType) });
}
