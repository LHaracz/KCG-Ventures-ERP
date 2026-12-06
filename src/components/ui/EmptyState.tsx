"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { Inbox, SearchX } from "lucide-react";
import { useAccess } from "@/components/access/AccessProvider";
import type { FeatureKey } from "@/lib/access/catalog";

type Action = { label: string; href?: string; onClick?: () => void; /** Shown only to holders of this feature. */ feature?: FeatureKey };

const actionClass = "inline-flex items-center rounded-md bg-emerald-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-800";

/**
 * An empty list or table: icon, one line, and (only for people who have the
 * feature) the primary action. variant="filtered" says no results match
 * the filters, with a Clear filters link.
 */
export function EmptyState({
  message,
  icon,
  action,
  variant = "empty",
  onClearFilters,
  className = "",
}: {
  message?: string;
  icon?: ReactNode;
  action?: Action;
  variant?: "empty" | "filtered";
  onClearFilters?: () => void;
  className?: string;
}) {
  const { has } = useAccess();
  const showAction = action && (!action.feature || has(action.feature));
  const text = message ?? (variant === "filtered" ? "No results match your filters." : "Nothing here yet.");
  return (
    <div className={`flex flex-col items-center gap-2 px-4 py-8 text-center ${className}`} data-testid="empty-state" data-variant={variant}>
      <span aria-hidden="true" className="text-fg-muted [&>svg]:h-6 [&>svg]:w-6">
        {icon ?? (variant === "filtered" ? <SearchX /> : <Inbox />)}
      </span>
      <p className="text-sm text-fg">{text}</p>
      {variant === "filtered" && onClearFilters ? (
        <button type="button" onClick={onClearFilters} className="text-xs font-medium text-success-700 underline">
          Clear filters
        </button>
      ) : null}
      {variant === "empty" && showAction ? (
        action.href ? (
          <Link href={action.href} className={actionClass}>
            {action.label}
          </Link>
        ) : (
          <button type="button" onClick={action.onClick} className={actionClass}>
            {action.label}
          </button>
        )
      ) : null}
    </div>
  );
}
