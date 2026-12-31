/* eslint-disable @typescript-eslint/no-explicit-any -- run rows */
import { NextResponse } from "next/server";
import { guardApi } from "@/lib/access/api";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { loadConnection } from "@/lib/google/connection";
import { exclusionList } from "@/lib/backup/tables";
import { isStale } from "@/lib/backup/pure";
import { loadBackupSettings, setBackupsEnabled } from "@/lib/backup/run";

/** The Backups card (admin only): settings, the last 14 runs, what's excluded. PUT turns backups on or off. Never secrets. */
export const dynamic = "force-dynamic";

async function state() {
  const db = supabaseAdmin!;
  const [s, conn, runsRes] = await Promise.all([
    loadBackupSettings(db),
    loadConnection(db),
    db.from("backup_runs").select("id, backup_date, started_at, finished_at, status, trigger, tables_total, tables_done, rows_total, bytes, file_name, md5, error, documents_result, deleted_from_drive_at, progress").order("started_at", { ascending: false }).limit(14),
  ]);
  const runs = ((runsRes.data ?? []) as Array<Record<string, any>>).map(({ progress, ...r }) => ({
    ...r,
    phase: progress?.phase ?? null,
    tables: Array.isArray(progress?.tables) ? progress.tables.map((t: { table: string; rows: number }) => ({ table: t.table, rows: t.rows })) : [],
    unlisted: progress?.unlisted ?? [],
    warnings: progress?.warnings ?? [],
  }));
  return {
    settings: s ? { enabled: s.enabled, last_success_at: s.last_success_at, running: !!(s.lease_until && new Date(s.lease_until).getTime() > Date.now()), last_documents_result: s.last_documents_result } : null,
    stale: s ? isStale(s, Date.now()) : false,
    connected: conn?.status === "connected",
    runs,
    excluded: exclusionList(),
  };
}

export async function GET(request: Request) {
  const denied = await guardApi(request);
  if (denied) return denied;
  if (!supabaseAdmin) return NextResponse.json({ error: "Server is not configured." }, { status: 500 });
  try {
    return NextResponse.json(await state());
  } catch {
    return NextResponse.json({ error: "Couldn't load the backups. Run the backup migration first." }, { status: 500 });
  }
}

export async function PUT(request: Request) {
  const denied = await guardApi(request);
  if (denied) return denied;
  if (!supabaseAdmin) return NextResponse.json({ error: "Server is not configured." }, { status: 500 });
  const b = ((await request.json().catch(() => ({}))) ?? {}) as { enabled?: unknown };
  if (typeof b.enabled !== "boolean") return NextResponse.json({ error: "Say whether backups are on." }, { status: 400 });
  try {
    await setBackupsEnabled(supabaseAdmin, b.enabled);
    return NextResponse.json(await state());
  } catch {
    return NextResponse.json({ error: "Couldn't save the backup settings." }, { status: 500 });
  }
}
