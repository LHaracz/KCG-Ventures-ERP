"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { AuthGuard } from "@/components/AuthGuard";
import { useSupabase } from "@/components/InstantProvider";
import { formatDate, toMidnight } from "@/lib/date";
import {
  FULFILLMENT_STATUSES,
  fulfillmentStatusBadge,
  fulfillmentStatusLabel,
  type FulfillmentStatus,
} from "@/lib/fulfillmentStatus";
import { LastUpdatedNote } from "@/components/fulfillment/WarehouseUi";
import type { LoaderMeta } from "@/lib/fulfillmentOrdersLoader";
import { FeatureLink } from "@/components/access/FeatureLink";
import { isPastPickingNotFulfilled } from "@/lib/orderQueues";
import { CopyButton } from "@/components/ui/CopyButton";
import { EmptyState } from "@/components/ui/EmptyState";
import { Skeleton } from "@/components/ui/Skeleton";
import { RestoredFiltersLine, usePersistedFilters } from "@/components/ui/usePersistedFilters";

type StatusFilter = FulfillmentStatus | "all" | "flagged" | "needs_new_label";
const STATUS_OPTIONS = ["all", "flagged", "needs_new_label", ...FULFILLMENT_STATUSES] as const;
/** Remembered: status and sort (never the order # or customer search text). */
const FILTERS = {
  status: { default: "all", allowed: STATUS_OPTIONS, label: (v: string) => `Status ${v === "flagged" ? "Flagged" : v === "needs_new_label" ? "Needs new label" : fulfillmentStatusLabel(v as FulfillmentStatus)}` },
  sort: { default: "asc", allowed: ["asc", "desc"], label: (v: string) => (v === "desc" ? "Order # descending" : null) },
} as const;

type FulfillmentListRow = {
  orderId: string;
  name: string;
  createdAt: string;
  customerName: string;
  itemCount: number;
  totalProductWeightOz: number;
  totalPrice: number;
  currencyCode: string;
  status: FulfillmentStatus;
  isFlagged: boolean;
  flaggedReason: string | null;
  boxLabel: string | null;
  needsNewLabel?: boolean;
};

const flaggedBadgeClassName =
  "inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold leading-4 bg-red-600 text-white";

const inputClassName =
  "w-full rounded-md border border-line-strong bg-surface px-2 py-1.5 text-fg placeholder:text-placeholder shadow-sm focus:border-emerald-600 focus:outline-none focus:ring-1 focus:ring-emerald-600";

function formatOrderTotal(amount: number, currencyCode: string): string {
  try {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: currencyCode || "USD",
    }).format(amount);
  } catch {
    return `$${amount.toFixed(2)}`;
  }
}

export default function FulfillmentsPage() {
  const { user, supabase } = useSupabase();

  const [orders, setOrders] = useState<FulfillmentListRow[]>([]);
  const [ordersLoading, setOrdersLoading] = useState(true);
  const [ordersError, setOrdersError] = useState<string | null>(null);
  const [ordersMeta, setOrdersMeta] = useState<LoaderMeta | null>(null);

  const [orderIdFilter, setOrderIdFilter] = useState("");
  const [customerFilter, setCustomerFilter] = useState("");
  const [dateAfter, setDateAfter] = useState("");
  const [dateBefore, setDateBefore] = useState("");
  const filters = usePersistedFilters("fulfillments", FILTERS);
  const statusFilter = filters.values.status as StatusFilter;
  const sortDirection = filters.values.sort as "asc" | "desc";
  const clearFilters = () => {
    setOrderIdFilter("");
    setCustomerFilter("");
    setDateAfter("");
    setDateBefore("");
    filters.reset();
  };

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    const load = async () => {
      setOrdersLoading(true);
      setOrdersError(null);
      try {
        const {
          data: { session },
        } = await supabase.auth.getSession();
        const token = session?.access_token;
        if (!token) throw new Error("Unable to verify your session.");
        const response = await fetch("/api/fulfillments", {
          headers: { Authorization: `Bearer ${token}` },
        });
        const payload = (await response.json()) as {
          orders?: FulfillmentListRow[];
          meta?: LoaderMeta;
          error?: string;
        };
        if (!response.ok) {
          throw new Error(payload.error || "Failed to load unfulfilled orders.");
        }
        if (!cancelled) {
          setOrders(payload.orders || []);
          setOrdersMeta(payload.meta ?? null);
        }
      } catch (err: any) {
        if (!cancelled) setOrdersError(err.message || "Failed to load unfulfilled orders.");
      } finally {
        if (!cancelled) setOrdersLoading(false);
      }
    };
    load();
    return () => {
      cancelled = true;
    };
  }, [user, supabase]);

  const visibleOrders = useMemo(() => {
    const orderIdNeedle = orderIdFilter.trim().toLowerCase();
    const customerNeedle = customerFilter.trim().toLowerCase();
    const afterMs = dateAfter ? toMidnight(dateAfter).getTime() : null;
    // Inclusive of the whole "before" day.
    const beforeMs = dateBefore ? toMidnight(dateBefore).getTime() + 24 * 60 * 60 * 1000 - 1 : null;

    const filtered = orders.filter((o) => {
      if (orderIdNeedle && !o.name.toLowerCase().includes(orderIdNeedle)) return false;
      if (customerNeedle && !o.customerName.toLowerCase().includes(customerNeedle)) return false;
      if (statusFilter === "flagged") {
        if (!o.isFlagged) return false;
      } else if (statusFilter === "needs_new_label") {
        if (!o.needsNewLabel) return false;
      } else if (statusFilter !== "all" && o.status !== statusFilter) {
        return false;
      }
      if (afterMs != null || beforeMs != null) {
        const createdMs = new Date(o.createdAt).getTime();
        if (afterMs != null && createdMs < afterMs) return false;
        if (beforeMs != null && createdMs > beforeMs) return false;
      }
      return true;
    });

    return filtered.sort((a, b) => {
      // Flagged orders always float to the top, regardless of direction or
      // underlying status (even a flagged+fulfilled order).
      const aFlagged = a.isFlagged ? 0 : 1;
      const bFlagged = b.isFlagged ? 0 : 1;
      if (aFlagged !== bFlagged) return aFlagged - bFlagged;

      // Fulfilled orders always sink to the bottom, regardless of direction.
      const aFulfilled = a.status === "fulfilled" ? 1 : 0;
      const bFulfilled = b.status === "fulfilled" ? 1 : 0;
      if (aFulfilled !== bFulfilled) return aFulfilled - bFulfilled;

      const aNum = Number(a.name.replace(/[^0-9]/g, "")) || 0;
      const bNum = Number(b.name.replace(/[^0-9]/g, "")) || 0;
      return sortDirection === "asc" ? aNum - bNum : bNum - aNum;
    });
  }, [orders, orderIdFilter, customerFilter, dateAfter, dateBefore, statusFilter, sortDirection]);

  // Orders past picking and not yet fulfilled (what Shipping Assignments shows).
  const pickedNotFulfilledCount = useMemo(
    () =>
      orders.filter(isPastPickingNotFulfilled).length,
    [orders],
  );

  return (
    <AuthGuard>
      <div className="mx-auto max-w-6xl space-y-6">
        <section>
          <h1 className="mb-2 text-2xl font-semibold text-fg-1">Fulfillments</h1>
          <p className="text-sm text-fg">
            Unfulfilled Shopify orders, oldest first, with product weight for label
            planning.
          </p>
          <div className="mt-2">
            <LastUpdatedNote meta={ordersMeta} />
          </div>
        </section>

        <section>
          <Link
            href="/fulfillments/shipping-assignments"
            className="inline-flex items-center gap-2 rounded-md bg-emerald-700 px-4 py-2 text-sm font-medium text-white shadow-sm hover:bg-emerald-800"
          >
            Shipping Assignments
            <span className="rounded-full bg-white/25 px-2 py-0.5 text-xs" title="Orders picked and not yet fulfilled">
              {ordersLoading ? "…" : pickedNotFulfilledCount}
            </span>
          </Link>
        </section>

        <section className="rounded-lg border border-line bg-surface p-4 shadow-sm">
          <h2 className="mb-3 text-sm font-semibold text-fg-1">Setup</h2>
          <div className="flex flex-wrap gap-2">
            <FeatureLink feature="fulfillment.setup"
              href="/fulfillments/package-presets"
              className="rounded-md bg-emerald-700 px-3 py-1.5 text-xs font-medium text-white shadow-sm hover:bg-emerald-800"
            >
              Packaging Setup
            </FeatureLink>
            <FeatureLink feature="fulfillment.setup"
              href="/fulfillments/settings"
              className="rounded-md border border-line-strong bg-surface px-3 py-1.5 text-xs font-medium text-fg-2 shadow-sm hover:bg-surface-muted"
            >
              Fulfillments Settings
            </FeatureLink>
            <FeatureLink feature="fulfillment.setup"
              href="/settings/shipping-methods"
              className="rounded-md border border-line-strong bg-surface px-3 py-1.5 text-xs font-medium text-fg-2 shadow-sm hover:bg-surface-muted"
            >
              Shipping Methods
            </FeatureLink>
          </div>
        </section>

        <section className="rounded-lg border border-line bg-surface p-4 shadow-sm">
          <h2 className="mb-3 text-sm font-semibold text-fg-1">Filter &amp; Sort</h2>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
            <div>
              <label htmlFor="fulfillments-order-filter" className="mb-1 block text-xs font-medium text-fg-2">Order #</label>
              <input
                id="fulfillments-order-filter"
                value={orderIdFilter}
                onChange={(e) => setOrderIdFilter(e.target.value)}
                placeholder="#1082"
                className={inputClassName}
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-fg-2">Customer</label>
              <input
                value={customerFilter}
                onChange={(e) => setCustomerFilter(e.target.value)}
                placeholder="Name"
                className={inputClassName}
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-fg-2">Created after</label>
              <input
                type="date"
                value={dateAfter}
                onChange={(e) => setDateAfter(e.target.value)}
                className={inputClassName}
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-fg-2">Created before</label>
              <input
                type="date"
                value={dateBefore}
                onChange={(e) => setDateBefore(e.target.value)}
                className={inputClassName}
              />
            </div>
            <div>
              <label htmlFor="fulfillments-status-filter" className="mb-1 block text-xs font-medium text-fg-2">Status</label>
              <select
                id="fulfillments-status-filter"
                value={statusFilter}
                onChange={(e) => filters.set({ status: e.target.value })}
                className={inputClassName}
              >
                <option value="all">All</option>
                <option value="flagged">Flagged</option>
                <option value="needs_new_label">Needs new label</option>
                {FULFILLMENT_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {fulfillmentStatusLabel(s)}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-fg-2">Sort by Order #</label>
              <select
                value={sortDirection}
                onChange={(e) => filters.set({ sort: e.target.value })}
                className={inputClassName}
              >
                <option value="asc">Ascending</option>
                <option value="desc">Descending</option>
              </select>
            </div>
          </div>
        </section>

        <RestoredFiltersLine summary={filters.restored} onReset={filters.reset} />
        <section className="rounded-lg border border-line bg-surface p-4 shadow-sm">
          {ordersLoading ? (
            <Skeleton variant="table" rows={8} columns={9} label="Loading unfulfilled orders" />
          ) : ordersError ? (
            <p className="text-xs text-danger-600" role="alert">
              {ordersError}
            </p>
          ) : orders.length === 0 ? (
            <EmptyState message="No unfulfilled orders right now." />
          ) : visibleOrders.length === 0 ? (
            <EmptyState variant="filtered" message="No orders match the current filters." onClearFilters={clearFilters} />
          ) : (
            <div className="overflow-x-auto">
              <table className="min-w-full border-collapse text-left text-xs">
                <thead className="bg-surface-muted text-[11px] uppercase tracking-wide text-fg-subtle">
                  <tr>
                    <th className="px-3 py-2 font-medium">Order</th>
                    <th className="px-3 py-2 font-medium">Date</th>
                    <th className="px-3 py-2 font-medium">Customer</th>
                    <th className="px-3 py-2 font-medium">Items</th>
                    <th className="px-3 py-2 font-medium">Product Weight</th>
                    <th className="px-3 py-2 font-medium">Order Total</th>
                    <th className="px-3 py-2 font-medium">Status</th>
                    <th className="px-3 py-2 font-medium">Box</th>
                    <th className="px-3 py-2 font-medium"></th>
                  </tr>
                </thead>
                <tbody>
                  {visibleOrders.map((o) => {
                    const badge = fulfillmentStatusBadge(o.status);
                    return (
                      <tr key={o.orderId} className="group border-b border-line-soft">
                        <td className="whitespace-nowrap px-3 py-2 font-medium text-fg-1">
                          {o.name} <CopyButton text={o.name} what="order number" reveal="hover" />
                        </td>
                        <td className="px-3 py-2 text-fg-3">{formatDate(o.createdAt)}</td>
                        <td className="px-3 py-2 text-fg-3">{o.customerName}</td>
                        <td className="px-3 py-2 text-fg-3">{o.itemCount}</td>
                        <td className="px-3 py-2 text-fg-3">
                          {o.totalProductWeightOz.toFixed(1)} oz
                        </td>
                        <td className="px-3 py-2 text-fg-3">
                          {formatOrderTotal(o.totalPrice, o.currencyCode)}
                        </td>
                        <td className="px-3 py-2">
                          {o.isFlagged ? (
                            <span
                              className={flaggedBadgeClassName}
                              title={o.flaggedReason ?? undefined}
                            >
                              Flagged
                            </span>
                          ) : (
                            <span className={badge.className}>{badge.label}</span>
                          )}
                          {o.needsNewLabel && (
                            <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold leading-4 ml-1 bg-amber-200 text-fg" data-testid="needs-new-label">
                              Needs new label
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-2 font-medium text-fg-1">{o.boxLabel ?? ""}</td>
                        <td className="px-3 py-2">
                          <Link
                            href={`/fulfillments/${o.orderId}`}
                            className="text-[11px] font-medium text-success-700 underline"
                          >
                            View
                          </Link>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </AuthGuard>
  );
}
