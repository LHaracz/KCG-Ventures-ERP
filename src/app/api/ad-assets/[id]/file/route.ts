import { NextResponse } from "next/server";
import { guardApi } from "@/lib/access/api";
import { DriveUnavailableError, driveFileResponse } from "@/lib/growth/driveAssetsServer";
import { growthDb, growthError } from "@/lib/growth/routeHelpers";

/**
 * The original of a Drive-stored asset, served by the ERP (same access as
 * viewing assets: the Marketing Hub feature). Range requests get 206 pieces
 * of at most 8 MB so playback and seeking work; ?download=1 is an attachment
 * named after the asset. Never a Drive link. Cache-Control: private.
 */
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 300;

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const denied = await guardApi(request);
  if (denied) return denied;
  try {
    const { id } = await params;
    return await driveFileResponse(growthDb(), id, request);
  } catch (error) {
    if (error instanceof DriveUnavailableError) return NextResponse.json({ error: error.message, unavailable: true }, { status: 503, headers: { "Cache-Control": "no-store" } });
    return growthError(error);
  }
}
