import { NextResponse } from "next/server";
import { callerOf, guardApi } from "@/lib/access/api";
import { logLine, parseClientError } from "@/lib/errorReport";

/**
 * Browser error reports from the error page. Signed in only. Accepts exactly
 * { code, path, message } (1 KB max), writes one sanitized server log line,
 * stores nothing and returns 204. Rate limit: 5 per minute per user and 60 per
 * minute overall, kept in memory per server instance (no new service).
 */
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store, max-age=0" };
const WINDOW_MS = 60_000;
const PER_USER = 5;
const GLOBAL = 60;
const hits = new Map<string, number[]>();
let globalHits: number[] = [];

/** For tests. */
export function resetClientErrorLimits() {
  hits.clear();
  globalHits = [];
}

function limited(userId: string, now: number): boolean {
  globalHits = globalHits.filter((t) => now - t < WINDOW_MS);
  const mine = (hits.get(userId) ?? []).filter((t) => now - t < WINDOW_MS);
  if (mine.length >= PER_USER || globalHits.length >= GLOBAL) {
    hits.set(userId, mine);
    return true;
  }
  mine.push(now);
  globalHits.push(now);
  hits.set(userId, mine);
  if (hits.size > 5000) for (const [k, v] of hits) if (!v.some((t) => now - t < WINDOW_MS)) hits.delete(k);
  return false;
}

export async function POST(request: Request) {
  const denied = await guardApi(request);
  if (denied) return denied;
  const text = await request.text().catch(() => "");
  if (new TextEncoder().encode(text).length > 1024) return new NextResponse(null, { status: 400, headers: NO_STORE });
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return new NextResponse(null, { status: 400, headers: NO_STORE });
  }
  const body = parseClientError(parsed);
  if (!body) return new NextResponse(null, { status: 400, headers: NO_STORE });
  const { user } = callerOf(request);
  if (limited(user?.id ?? "unknown", Date.now())) return new NextResponse(null, { status: 429, headers: NO_STORE });
  console.error(logLine(body));
  return new NextResponse(null, { status: 204, headers: NO_STORE });
}
