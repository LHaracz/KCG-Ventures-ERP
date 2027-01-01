/**
 * Activity log: who made a change that a server route writes with the
 * service role. The database trigger can't see the signed-in person there,
 * so the route's queries carry the verified employee's account id in the
 * "x-erp-actor" header. The trigger reads it only when the caller is the
 * service role and only if it names an active employee; browser sessions
 * always use auth.uid() and any header they send is ignored.
 *
 * actorDb(request) returns a per-request view of the service-role client:
 * every query it starts gets the header on that query's own builder
 * (postgrest copies its headers on setHeader), so the shared client is
 * never changed. No person known (no guarded caller, inactive, no account)
 * means no header, and the entry says "System". A missing header never
 * fails a write. Nothing else about the query changes.
 */
import { callerOf } from "@/lib/access/api";
import { supabaseAdmin } from "@/lib/supabaseAdmin";

export const ACTOR_HEADER = "x-erp-actor";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const QUERY_METHODS = new Set(["select", "insert", "update", "upsert", "delete"]);

/** The verified caller's employee account id (set by guardApi), or null. */
export function actorIdFor(request: Request | null | undefined): string | null {
  if (!request) return null;
  try {
    const { access } = callerOf(request);
    const id = access?.active ? access.accountId : null;
    return id && UUID_RE.test(id) ? id : null;
  } catch {
    return null;
  }
}

type Builder = { setHeader?: (name: string, value: string) => unknown };
const tag = <B>(b: B, id: string): B => {
  const x = b as unknown as Builder;
  if (x && typeof x.setHeader === "function") x.setHeader(ACTOR_HEADER, id);
  return b;
};

/** A view of a Supabase client whose queries and rpc calls carry the actor header (the client itself is untouched). */
export function withActor<T extends object>(db: T, actorId: string | null): T {
  if (!actorId) return db;
  const wrapTable = (qb: object) =>
    new Proxy(qb, {
      get(target, prop, receiver) {
        const v = Reflect.get(target, prop, receiver);
        if (typeof v !== "function") return v;
        if (typeof prop === "string" && QUERY_METHODS.has(prop)) return (...args: unknown[]) => tag((v as (...a: unknown[]) => unknown).apply(target, args), actorId);
        return (v as (...a: unknown[]) => unknown).bind(target);
      },
    });
  return new Proxy(db, {
    get(target, prop, receiver) {
      const v = Reflect.get(target, prop, receiver);
      if (prop === "from" && typeof v === "function") return (name: string) => wrapTable((v as (n: string) => object).call(target, name));
      if (prop === "rpc" && typeof v === "function") return (...args: unknown[]) => tag((v as (...a: unknown[]) => unknown).apply(target, args), actorId);
      return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(target) : v;
    },
  });
}

/** The service-role client for this request, crediting the verified caller (or "System"). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function actorDb(request: Request | null | undefined): any {
  if (!supabaseAdmin) return supabaseAdmin;
  return withActor(supabaseAdmin, actorIdFor(request));
}
