"use client";

import "./globals.css";
import { ErrorView, retryButtonClass } from "@/components/ui/ErrorView";
import { useErrorReference } from "@/components/ui/useErrorReference";
import { THEME_INIT_SCRIPT } from "@/lib/theme";

/** When the app layout itself fails: a plain centred page (no sidebar). Never shows details. */
export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const code = useErrorReference(error);
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body className="min-h-screen bg-page p-4 text-fg antialiased">
        <ErrorView
          title="Something went wrong"
          message="The app couldn't load. Try again, or go back to the Dashboard. If it keeps happening, share the reference code."
          code={code}
          actions={
            <button type="button" onClick={reset} className={retryButtonClass}>
              Try again
            </button>
          }
        />
      </body>
    </html>
  );
}
