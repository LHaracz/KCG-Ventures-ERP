export const dynamic = "force-dynamic";

import { NextResponse } from "next/server";
import { callerOf, guardApi } from "@/lib/access/api";
import { requireAdmin } from "@/lib/access/access";
import { recentLog } from "@/lib/documentEmail/server";
import { emailDb, emailErrorResponse } from "@/lib/documentEmail/routeHelpers";

/** GET: the last 50 document emails (admins only). */
export async function GET(request: Request) {
  const denied = await guardApi(request);
  if (denied) return denied;
  try {
    requireAdmin(callerOf(request).access);
    return NextResponse.json({ rows: await recentLog(emailDb(), 50) });
  } catch (e) {
    return emailErrorResponse(e);
  }
}
