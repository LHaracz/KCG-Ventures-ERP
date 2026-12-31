"use client";

/** A Drive-stored asset while Google isn't connected: its poster (when there is one) and a clear message. Never breaks the page. */
import { UNAVAILABLE_MESSAGE } from "@/lib/growth/driveAssets";

export function DriveUnavailable({ poster, title }: { poster: string | null | undefined; title: string }) {
  return (
    <div className="space-y-2" data-testid="drive-unavailable">
      {poster ? (
        // eslint-disable-next-line @next/next/no-img-element -- short-lived signed URL from private storage
        <img src={poster} alt={title} className="max-h-[60vh] w-full object-contain" />
      ) : null}
      <p className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-black" role="status">
        {UNAVAILABLE_MESSAGE}
      </p>
    </div>
  );
}
