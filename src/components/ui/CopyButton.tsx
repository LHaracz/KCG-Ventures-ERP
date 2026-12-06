"use client";

import { useEffect, useRef, useState } from "react";
import { Check, Copy } from "lucide-react";
import { copyTextFor, copyToClipboard } from "@/lib/clipboard";

/**
 * "Copy {what}": copies exactly the text shown. The icon turns into a check
 * for 1.5 s and "Copied" is shown and announced politely. reveal="hover"
 * (dense tables) shows it on row hover or keyboard focus; it is always
 * focusable. Put the row's container in a `group` class for hover.
 */
export function CopyButton({ text, what, reveal = "always", className = "" }: { text: string | number | null | undefined; what: string; reveal?: "always" | "hover"; className?: string }) {
  const value = copyTextFor(text);
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);
  if (!value) return null;
  const onClick = async (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const ok = await copyToClipboard(value);
    setState(ok ? "copied" : "failed");
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setState("idle"), 1500);
  };
  const Icon = state === "copied" ? Check : Copy;
  const shown = reveal === "hover" && state === "idle" ? "opacity-0 group-hover:opacity-100 focus-visible:opacity-100" : "opacity-100";
  return (
    <span className={`relative inline-flex align-middle ${className}`}>
      <button
        type="button"
        onClick={onClick}
        aria-label={`Copy ${what}`}
        title={`Copy ${what}`}
        className={`inline-flex h-6 w-6 items-center justify-center rounded text-fg-muted transition-opacity hover:bg-surface-muted hover:text-fg-1 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus-ring ${shown}`}
        data-testid="copy-button"
      >
        <Icon aria-hidden="true" className="h-3.5 w-3.5" />
      </button>
      <span aria-live="polite" className="sr-only">
        {state === "copied" ? `Copied ${what}` : state === "failed" ? `Couldn't copy ${what}` : ""}
      </span>
      {state !== "idle" ? (
        <span aria-hidden="true" className="pointer-events-none absolute -top-7 left-1/2 z-30 -translate-x-1/2 whitespace-nowrap rounded bg-inverse px-1.5 py-0.5 text-[10px] font-medium text-white shadow" data-testid="copy-tooltip">
          {state === "copied" ? "Copied" : "Couldn't copy"}
        </span>
      ) : null}
    </span>
  );
}
