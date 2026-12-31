import { NextResponse } from "next/server";
import { guardApi } from "@/lib/access/api";
import { driveWebLink } from "@/lib/growth/driveAssetsServer";
import { growthDb, growthError } from "@/lib/growth/routeHelpers";

/** Admins only: the asset's page in Google Drive ("Open in Drive"). Other staff never get Drive links. */
export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const denied = await guardApi(request);
  if (denied) return denied;
  try {
    const { id } = await params;
    return NextResponse.json({ url: await driveWebLink(growthDb(), id) }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return growthError(error);
  }
}
