"use client";

import { useEffect, useState } from "react";
import { cleanPath, codeFromDigest, randomCode } from "@/lib/errorReport";

/**
 * The reference code for an error screen. Server errors: the first 8
 * characters of Next's digest (already in the server log). Browser errors: a
 * random code, sent once to /api/client-errors (fire and forget; a failure
 * never affects the page).
 */
// Each error is reported once, even if the screen renders again (or effects run twice in development).
const reported = new WeakSet<object>();

export function useErrorReference(error: Error & { digest?: string }, getToken?: () => Promise<string | null>): string {
  const [code] = useState(() => codeFromDigest(error.digest) ?? randomCode());
  useEffect(() => {
    if (error.digest || reported.has(error)) return;
    reported.add(error);
    (async () => {
      try {
        const token = getToken ? await getToken() : null;
        await fetch("/api/client-errors", {
          method: "POST",
          headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
          body: JSON.stringify({ code, path: cleanPath(window.location.pathname), message: String(error.message ?? "").slice(0, 200) }),
          keepalive: true,
        });
      } catch {
        // Never affects the page.
      }
    })();
    // Once per error.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [error]);
  return code;
}
