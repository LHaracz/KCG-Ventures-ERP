/**
 * Server side: the business profiles' document fields, read as the signed-in
 * caller through get_business_profile_for_documents (the function checks
 * their features; the service role is never used for this). Retail routes
 * call documentProfilesFor(request) and pass the result to the services.
 */
import { createClient } from "@supabase/supabase-js";
import { SUPABASE_ANON_KEY, SUPABASE_URL } from "@/lib/supabaseConfig";
import { BUSINESS_KEYS, type DocumentProfile } from "./profile";

type RpcClient = { rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { message: string } | null }> };

/** A client acting as the caller: their bearer token, else their session cookie. */
export async function callerClient(request: Request): Promise<RpcClient> {
  const auth = request.headers.get("authorization");
  if (auth?.startsWith("Bearer ")) {
    return createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { headers: { Authorization: auth } },
    }) as unknown as RpcClient;
  }
  const { createServerSupabase } = await import("@/lib/supabaseServer");
  return (await createServerSupabase()) as unknown as RpcClient;
}

let clientFor: (request: Request) => Promise<RpcClient> = callerClient;
/** Tests: act as a given database user. */
export function setDocumentProfileClientForTests(fn: ((request: Request) => Promise<RpcClient>) | null) {
  clientFor = fn ?? callerClient;
}

/** Both businesses' document fields. Throws (never falls back silently) if they can't be read. */
export async function loadDocumentProfiles(client: RpcClient): Promise<DocumentProfile[]> {
  const out: DocumentProfile[] = [];
  for (const key of BUSINESS_KEYS) {
    const { data, error } = await client.rpc("get_business_profile_for_documents", { p_business: key });
    if (error) throw new Error(`Couldn't read the business profiles for documents (${error.message}).`);
    const row = Array.isArray(data) ? data[0] : data;
    if (row) out.push(row as DocumentProfile);
  }
  return out;
}

const perRequest = new WeakMap<Request, Promise<DocumentProfile[]>>();
/** Read once per request (a preview builds and renders with the same values). */
export function documentProfilesFor(request: Request): Promise<DocumentProfile[]> {
  let p = perRequest.get(request);
  if (!p) {
    p = clientFor(request).then(loadDocumentProfiles);
    perRequest.set(request, p);
  }
  return p;
}
