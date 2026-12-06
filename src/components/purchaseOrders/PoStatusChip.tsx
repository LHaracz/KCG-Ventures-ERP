import { PO_STATUS_CHIP, PO_STATUS_LABELS, poStatusOf } from "@/lib/poTracking";
import { StatusChip } from "@/components/ui/StatusChip";

/** Open, Partially received, Received, Cancelled, Before tracking. Same colors in both themes. */
export function PoStatusChip({ status }: { status: string | null | undefined }) {
  const s = poStatusOf(status);
  return <StatusChip data-po-status={s} colorClass={PO_STATUS_CHIP[s]} label={PO_STATUS_LABELS[s]} />;
}
