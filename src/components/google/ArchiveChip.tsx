"use client";

/**
 * "Archived to Drive" / "Archiving failed" next to a document, or nothing
 * (not archived, still in progress, or the archive is off). Reads only the
 * status (archive_status_for_document). Admins also get "Open in Drive",
 * which works for the Google account that owns the file.
 */
import { useCallback, useEffect, useState } from "react";
import { useAccess } from "@/components/access/AccessProvider";
import { useSupabase } from "@/components/InstantProvider";
import { formatNyDateTime } from "@/lib/nyTime";
import type { DocType } from "@/lib/google/pure";

type Status = { status: "pending" | "uploaded" | "failed"; uploaded_at: string | null } | null;

export function ArchiveChip({ docType, docId }: { docType: DocType; docId: string }) {
  const { supabase } = useSupabase();
  const { me } = useAccess();
  const isAdmin = !!me?.isAdmin;
  const [status, setStatus] = useState<Status>(null);
  const [link, setLink] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      let href: string | null = null;
      const { data, error } = await supabase.rpc("archive_status_for_document", { p_doc_type: docType, p_doc_id: docId });
      const row = error ? null : (((Array.isArray(data) ? data[0] : data) as Status) ?? null);
      if (isAdmin && row?.status === "uploaded") {
        const { data: a } = await supabase
          .from("document_archives")
          .select("drive_web_link")
          .eq("doc_type", docType)
          .eq("doc_id", docId)
          .eq("status", "uploaded")
          .order("uploaded_at", { ascending: false })
          .limit(1);
        href = ((a ?? []) as Array<{ drive_web_link: string | null }>)[0]?.drive_web_link ?? null;
      }
      setStatus(row);
      setLink(href);
    } catch {
      // Nothing to show: the chip stays as it was.
    }
  }, [supabase, docType, docId, isAdmin]);

  useEffect(() => {
    // Load now (from a callback) and again whenever the tab regains focus, e.g. after a download.
    const first = window.setTimeout(() => void load(), 0);
    const onFocus = () => void load();
    window.addEventListener("focus", onFocus);
    return () => {
      window.clearTimeout(first);
      window.removeEventListener("focus", onFocus);
    };
  }, [load]);

  if (!status || status.status === "pending") return null;
  if (status.status === "failed")
    return (
      <span data-testid="archive-chip" data-state="failed" className="inline-flex items-center gap-1 rounded-full border border-red-300 bg-red-50 px-2 py-0.5 text-[11px] font-semibold text-danger-700">
        Archiving failed
      </span>
    );
  return (
    <span data-testid="archive-chip" data-state="uploaded" className="inline-flex items-center gap-1.5 rounded-full border border-input-border bg-surface px-2 py-0.5 text-[11px] font-semibold text-fg" title={status.uploaded_at ? `Archived ${formatNyDateTime(status.uploaded_at)} (New York)` : undefined}>
      Archived to Drive
      {isAdmin && link ? (
        <a href={link} target="_blank" rel="noopener noreferrer" className="font-medium text-success-700 underline">
          Open in Drive
        </a>
      ) : null}
    </span>
  );
}
