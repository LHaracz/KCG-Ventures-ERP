import { expLabel, isPastDate } from "@/lib/expiry";
import { nyToday } from "@/lib/nyTime";

/** Same colors in both themes. */
export const EXPIRED_CHIP = "bg-red-100 text-red-800";

/**
 * Read-only "Exp Mar 2027" for a finished batch, with a text "Expired" label
 * once the date has passed (New York). Nothing when the batch has no expiry.
 */
export function BatchExpTag({ date, today = nyToday(), className = "" }: { date: string | null | undefined; today?: string; className?: string }) {
  const label = expLabel(date);
  if (!label) return null;
  const expired = isPastDate(date, today);
  return (
    <span className={`whitespace-nowrap text-[11px] text-fg-muted ${className}`} data-testid="batch-exp" data-expired={expired ? "true" : undefined}>
      {label}
      {expired ? <span className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold leading-4 ml-1 ${EXPIRED_CHIP}`}>Expired</span> : null}
    </span>
  );
}
