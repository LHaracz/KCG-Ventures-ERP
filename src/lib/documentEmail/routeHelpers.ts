/**
 * Shared by the document email routes: the service role database and JSON
 * error responses (never the stack or a Resend message, which can hold
 * addresses).
 */
import { NextResponse } from "next/server";
import { accessErrorResponse } from "@/lib/access/api";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { actorIdFor, withActor } from "@/lib/activity/actorDb";
import { DocumentEmailError } from "./server";

/* eslint-disable @typescript-eslint/no-explicit-any -- Supabase client */
export function emailDb(request?: Request): any {
  if (!supabaseAdmin) throw new DocumentEmailError("The server isn't configured for email (missing service role key).", 500, "server_config");
  // With the request, template saves credit the signed-in admin in the activity log.
  return withActor(supabaseAdmin, actorIdFor(request));
}

export function emailErrorResponse(e: unknown): NextResponse {
  const denied = accessErrorResponse(e);
  if (denied) return denied;
  if (e instanceof DocumentEmailError) return NextResponse.json({ error: e.message, code: e.code, ...(e.errors ? { errors: e.errors } : {}) }, { status: e.status });
  console.error("document email:", e instanceof Error ? e.name : "error");
  return NextResponse.json({ error: "Something went wrong. Try again.", code: "server_error" }, { status: 500 });
}
