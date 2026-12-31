/** Shared bits for the Google routes (server). */
import { NextResponse } from "next/server";
import { baseUrlFrom } from "@/lib/teamAlerts/teamAlerts";
import { googleConfigFrom, type ConfigResult } from "./pure";

export const PAGE_PATH = "/google-workspace";
export const configFromRequest = (request: Request): ConfigResult => googleConfigFrom(process.env, baseUrlFrom(process.env, new URL(request.url).origin));
/** Back to the Google Workspace page with a short result code (?google=connected, not_configured, ...). */
export function backToPage(request: Request, result: string): NextResponse {
  const base = baseUrlFrom(process.env, new URL(request.url).origin) ?? new URL(request.url).origin;
  return NextResponse.redirect(`${base}${PAGE_PATH}?google=${encodeURIComponent(result)}`, 303);
}
