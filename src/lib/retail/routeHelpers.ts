/**
 * Shared handling for the /api/retail routes (Admin only). Every route calls
 * guardApi() first, then a service function with the service-role client.
 */
import { BusinessProfileIncompleteError } from "@/lib/businessProfiles/profile";
import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { callerOf } from "@/lib/access/api";
import { actorIdFor, withActor } from "@/lib/activity/actorDb";
import { RetailError, type Db } from "./service";

/** The service-role client; with the request, its writes credit the signed-in person in the activity log. */
export function retailDb(request?: Request): Db {
  if (!supabaseAdmin) throw new Error("The server isn't configured for Retail (missing service role key).");
  return withActor(supabaseAdmin, actorIdFor(request)) as unknown as Db;
}

/** "Updated by" / "Created by": the signed-in Admin, from the session (never from the browser). */
export const actorName = (request: Request) => callerOf(request).access.fullName;

export async function readJson(request: Request): Promise<Record<string, unknown>> {
  const body = await request.json().catch(() => null);
  return body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
}

export function retailError(error: unknown): NextResponse {
  if (error instanceof BusinessProfileIncompleteError) return NextResponse.json({ error: error.message }, { status: 409 });
  if (error instanceof RetailError) {
    return NextResponse.json({ error: error.message, fields: error.fields ?? null, conflict: error.conflict ?? null }, { status: error.status });
  }
  const message = error instanceof Error ? error.message : "Unexpected server error.";
  return NextResponse.json({ error: message }, { status: 500 });
}
