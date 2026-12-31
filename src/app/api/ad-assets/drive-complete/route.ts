import { NextResponse } from "next/server";
import { callerOf, guardApi } from "@/lib/access/api";
import { completeDriveUpload } from "@/lib/growth/driveAssetsServer";
import { actorName, growthDb, growthError, readJson } from "@/lib/growth/routeHelpers";

/** A large upload finished in Drive: check Drive's metadata against the ticket and save the asset (existing naming rules). */
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(request: Request) {
  const denied = await guardApi(request);
  if (denied) return denied;
  try {
    const asset = await completeDriveUpload(growthDb(), await readJson(request), { uid: callerOf(request).user.id, actor: actorName(request) });
    return NextResponse.json({ asset });
  } catch (error) {
    return growthError(error);
  }
}
