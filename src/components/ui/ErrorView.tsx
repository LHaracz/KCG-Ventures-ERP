import Link from "next/link";
import type { ReactNode } from "react";

/** The shared look for error, not-found and access-denied screens. */
export function ErrorView({ title, message, code, actions, testId = "error-view" }: { title: string; message: string; code?: string | null; actions?: ReactNode; testId?: string }) {
  return (
    <div className="mx-auto mt-16 max-w-md rounded-lg border border-line bg-surface p-6 text-center text-fg shadow-sm" data-testid={testId}>
      <h1 className="text-lg font-semibold text-fg-1">{title}</h1>
      <p className="mt-2 text-sm text-fg">{message}</p>
      {code ? (
        <p className="mt-3 text-xs text-fg-muted" data-testid="error-code">
          Reference code: <span className="font-mono font-semibold text-fg-1">{code}</span>
        </p>
      ) : null}
      <div className="mt-4 flex flex-wrap justify-center gap-2">
        {actions}
        <Link href="/" className="inline-block rounded-md bg-emerald-700 px-3 py-1.5 text-sm font-medium text-white hover:bg-emerald-800">
          Back to Dashboard
        </Link>
      </div>
    </div>
  );
}

export const retryButtonClass = "rounded-md border border-line-strong bg-surface px-3 py-1.5 text-sm font-medium text-fg-2 shadow-sm hover:bg-surface-muted";
