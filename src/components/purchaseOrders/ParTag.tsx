import { AlertTriangle, Truck } from "lucide-react";
import { PAR_LABELS, type ParState } from "@/lib/poTracking";

/** The below-par tag in the Raw Materials QOH cell. Same colors in both themes. */
export const PAR_TAG_CLASS: Record<ParState, string> = {
  reorder: "bg-red-100 text-red-800",
  below_par_on_order: "bg-amber-100 text-amber-900",
};

export function ParTag({ state }: { state: ParState }) {
  const Icon = state === "reorder" ? AlertTriangle : Truck;
  return (
    <span data-par-state={state} className={`ml-2 inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-medium ${PAR_TAG_CLASS[state]}`}>
      <Icon aria-hidden="true" className="h-3 w-3" />
      {PAR_LABELS[state]}
    </span>
  );
}
