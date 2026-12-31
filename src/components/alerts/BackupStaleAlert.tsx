"use client";

/**
 * Alerts page: "Nightly backup is stale" (admins only), when backups are on
 * and the last success is more than 36 hours old. Reads only the backup
 * settings row (admins can read it); shows nothing to anyone else.
 */
import { useEffect, useState } from "react";
import Link from "next/link";
import { useAccess } from "@/components/access/AccessProvider";
import { useSupabase } from "@/components/InstantProvider";
import { isStaleBrowser } from "@/lib/backup/stale";
import { formatNyDateTime } from "@/lib/nyTime";

export function BackupStaleAlert() {
  const { supabase } = useSupabase();
  const { me } = useAccess();
  const isAdmin = !!me?.isAdmin;
  const [lastSuccess, setLastSuccess] = useState<string | null | undefined>(undefined);

  useEffect(() => {
    if (!isAdmin) return;
    let live = true;
    void (async () => {
      try {
        const { data, error } = await supabase.from("backup_settings").select("enabled, enabled_at, last_success_at").eq("id", 1).maybeSingle();
        if (!live || error || !data) return;
        setLastSuccess(isStaleBrowser(data, Date.now()) ? ((data.last_success_at as string | null) ?? null) : undefined);
      } catch {
        // No banner when it can't be read.
      }
    })();
    return () => {
      live = false;
    };
  }, [supabase, isAdmin]);

  if (!isAdmin || lastSuccess === undefined) return null;
  return (
    <div className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-black" role="alert" data-testid="backup-stale-alert">
      <p className="font-semibold">Nightly backup is stale</p>
      <p>
        No successful backup to Google Drive in over 36 hours{lastSuccess ? ` (last success ${formatNyDateTime(lastSuccess)}, New York)` : ""}.{" "}
        <Link href="/google-workspace" className="font-medium text-emerald-800 underline">
          Open Google Workspace
        </Link>
      </p>
    </div>
  );
}
