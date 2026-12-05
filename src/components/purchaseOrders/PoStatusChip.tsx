import { PO_STATUS_CHIP, PO_STATUS_LABELS, poStatusOf } from "@/lib/poTracking";

/** Open, Partially received, Received, Cancelled, Before tracking. Same colors in both themes. */
export function PoStatusChip({ status }: { status: string | null | undefined }) {
  const s = poStatusOf(status);
  return (
    <span data-po-status={s} className={`inline-flex whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-medium ${PO_STATUS_CHIP[s]}`}>
      {PO_STATUS_LABELS[s]}
    </span>
  );
}
