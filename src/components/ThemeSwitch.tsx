"use client";

import { useState, useSyncExternalStore } from "react";
import { applyTheme, currentTheme, subscribeTheme, type Theme } from "@/lib/theme";

/** Light / Dark choice with visible labels; the selected option is announced to screen readers. */
export function ThemeSwitch() {
  const theme = useSyncExternalStore(subscribeTheme, currentTheme, () => "light" as Theme);
  const [announcement, setAnnouncement] = useState("");

  const choose = (next: Theme) => {
    if (next === theme) return;
    applyTheme(next);
    setAnnouncement(next === "dark" ? "Dark theme on." : "Light theme on.");
  };

  const option = (value: Theme, label: string) => {
    const selected = theme === value;
    return (
      <button
        type="button"
        role="radio"
        aria-checked={selected}
        onClick={() => choose(value)}
        className={`rounded-md px-4 py-1.5 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 ${
          selected ? "bg-emerald-700 text-white" : "text-fg hover:bg-surface-strong"
        }`}
      >
        <span aria-hidden="true" className="mr-1.5 inline-block w-3">
          {selected ? "✓" : ""}
        </span>
        {label}
      </button>
    );
  };

  return (
    <div>
      <div
        role="radiogroup"
        aria-label="Theme"
        className="inline-flex gap-1 rounded-lg border border-input-border bg-surface p-1"
        data-testid="theme-switch"
      >
        {option("light", "Light")}
        {option("dark", "Dark")}
      </div>
      <p className="sr-only" role="status" aria-live="polite" data-testid="theme-announcement">
        {announcement}
      </p>
    </div>
  );
}
