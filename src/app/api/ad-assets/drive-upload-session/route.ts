import { NextResponse } from "next/server";
import { callerOf, guardApi } from "@/lib/access/api";
import { createDriveUploadSession } from "@/lib/growth/driveAssetsServer";
import { growthDb, growthError, readJson } from "@/lib/growth/routeHelpers";

/**
 * A large Ad Library file (over 45 MB): starts a Google Drive resumable
 * upload for the browser. Signed in with the Marketing Hub feature. The
 * browser gets the session URL (and a signed ticket), never a token.
 */
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** This site's origin (the browser's Origin header only when it is this same site). */
function siteOrigin(request: Request): string {
  const own = new URL(request.url).origin;
  const header = request.headers.get("origin");
  try {
    return header && new URL(header).host === new URL(own).host ? new URL(header).origin : own;
  } catch {
    return own;
  }
}

export async function POST(request: Request) {
  const denied = await guardApi(request);
  if (denied) return denied;
  try {
    const out = await createDriveUploadSession(growthDb(), await readJson(request), { origin: siteOrigin(request), uid: callerOf(request).user.id });
    return NextResponse.json(out, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return growthError(error);
  }
}
