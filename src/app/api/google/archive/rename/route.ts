import { NextResponse } from "next/server";
import { guardApi } from "@/lib/access/api";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { renameCandidates, renameChunk } from "@/lib/google/archiveRename";

/**
 * Fix file names (admin only). GET: how many archived files would get a new
 * name. POST { skip?: ids that failed earlier in this run }: renames the
 * next chunk (about 20) in Drive, name only, and says how many are left.
 */
export const dynamic = "force-dynamic";
export const maxDuration = 120;

export async function GET(request: Request) {
  const denied = await guardApi(request);
  if (denied) return denied;
  if (!supabaseAdmin) return NextResponse.json({ error: "Server is not configured." }, { status: 500 });
  try {
    const c = await renameCandidates(supabaseAdmin);
    return NextResponse.json({ total: c.length, examples: c.slice(0, 3).map((x) => ({ from: x.from, to: x.to })) });
  } catch {
    return NextResponse.json({ error: "Couldn't check the file names." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const denied = await guardApi(request);
  if (denied) return denied;
  if (!supabaseAdmin) return NextResponse.json({ error: "Server is not configured." }, { status: 500 });
  const b = ((await request.json().catch(() => ({}))) ?? {}) as { skip?: unknown };
  const skip = Array.isArray(b.skip) ? b.skip.filter((x): x is string => typeof x === "string").slice(0, 1000) : [];
  try {
    return NextResponse.json({ ok: true, ...(await renameChunk(supabaseAdmin, { skip })) });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Couldn't rename this batch." }, { status: 409 });
  }
}
