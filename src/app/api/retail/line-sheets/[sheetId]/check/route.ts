// Loads photos (sharp, storage): Node only.
export const runtime = "nodejs";

import { NextResponse } from "next/server";
import { guardApi } from "@/lib/access/api";
import { checkLineSheet, getLineSheet } from "@/lib/retail/lineSheetService";
import { retailDb, retailError } from "@/lib/retail/routeHelpers";

/** Pre-flight for the line sheet screen: products with no photo or description, and photos that can't be used. Never blocks a download. */
export async function GET(request: Request, { params }: { params: Promise<{ sheetId: string }> }) {
  const denied = await guardApi(request);
  if (denied) return denied;
  try {
    const { sheetId } = await params;
    const db = retailDb();
    return NextResponse.json(await checkLineSheet(db, await getLineSheet(db, sheetId)), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return retailError(error);
  }
}
