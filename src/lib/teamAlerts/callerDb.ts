/**
 * A database client acting as the signed-in caller (their bearer token), so
 * row level security applies (team alert settings are admin only there too).
 */
import { createClient } from "@supabase/supabase-js";
import { SUPABASE_ANON_KEY, SUPABASE_URL } from "@/lib/supabaseConfig";

/* eslint-disable @typescript-eslint/no-explicit-any -- Supabase client */
let factory: (request: Request) => Promise<any> = async (request) =>
  createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: request.headers.get("authorization") ?? "" } },
  });

export const callerDb = (request: Request): Promise<any> => factory(request);
/** Tests: act as a given database user. */
export function setCallerDbForTests(fn: ((request: Request) => Promise<any>) | null) {
  factory =
    fn ??
    (async (request) =>
      createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
        auth: { persistSession: false, autoRefreshToken: false },
        global: { headers: { Authorization: request.headers.get("authorization") ?? "" } },
      }));
}
