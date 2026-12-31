import { NextResponse } from "next/server";
import { guardApi } from "@/lib/access/api";
import { signedAssetUrls } from "@/lib/growth/marketingService";
import { growthDb, growthError, readJson } from "@/lib/growth/routeHelpers";
import { loadConnection } from "@/lib/google/connection";

/**
 * Short-lived signed URLs: { ids, download? }. Drive-stored originals are
 * ERP file-route URLs; drive_unavailable says Google isn't connected right
 * now (the viewer then shows the poster and a message).
 */
export async function POST(request: Request) {
  const denied = await guardApi(request);
  if (denied) return denied;
  try {
    const body = await readJson(request);
    const db = growthDb();
    const urls = await signedAssetUrls(db, body.ids, { download: body.download === true, variant: body.variant });
    const driveUnavailable = Object.values(urls).some((u) => u.startsWith("/api/ad-assets/")) ? (await loadConnection(db).catch(() => null))?.status !== "connected" : false;
    return NextResponse.json({ urls, drive_unavailable: driveUnavailable });
  } catch (error) {
    return growthError(error);
  }
}
