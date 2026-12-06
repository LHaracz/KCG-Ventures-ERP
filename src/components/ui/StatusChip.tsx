import type { ReactNode } from "react";

/**
 * The one chip shape: rounded, small bold text, the same padding and height
 * everywhere, a text label always present and an optional small icon. The
 * colors stay each status's own (passed in), so no status changes color.
 */
export const CHIP_SHAPE = "inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold leading-4";

export function StatusChip({
  label,
  colorClass,
  icon,
  className = "",
  title,
  ...data
}: {
  label: ReactNode;
  /** The status's existing color classes, unchanged (e.g. "bg-green-100 text-green-800"). */
  colorClass: string;
  icon?: ReactNode;
  className?: string;
  title?: string;
} & { [k: `data-${string}`]: string | undefined }) {
  return (
    <span className={`${CHIP_SHAPE} ${colorClass} ${className}`} title={title} {...data}>
      {icon ? <span aria-hidden="true" className="inline-flex h-3 w-3 items-center justify-center [&>svg]:h-3 [&>svg]:w-3">{icon}</span> : null}
      {label}
    </span>
  );
}
