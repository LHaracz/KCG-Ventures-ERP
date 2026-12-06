"use client";

import { EmptyState } from "@/components/ui/EmptyState";
import { Skeleton } from "@/components/ui/Skeleton";
import { PageSizeSelect, RestoredFiltersLine, usePersistedFilters } from "@/components/ui/usePersistedFilters";
import { pageSizeOptions } from "@/lib/persistedFilters";
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { AuthGuard } from "@/components/AuthGuard";
import { useSupabase } from "@/components/InstantProvider";
import { formatDate, toMidnight } from "@/lib/date";
import { fetchAllRows } from "@/lib/supabasePagination";
import {
  buildComponentsByLineitemName,
  buildBusinessByLineitemName,
  resolveOrderBusinessTag,
} from "@/lib/salesAttribution";

type OrderRow = {
  id: string;
  shopify_order_id: string;
  order_name: string;
  created_at: string;
  financial_status: string | null;
  fulfillment_status: string | null;
  customer_email: string | null;
  customer_name: string | null;
  total: number | null;
};

type LineItemRow = {
  order_id: string;
  lineitem_name: string;
  quantity: number;
  position: number;
};

type MappingComponent = { product_id: string; qty_per_unit: number };

type MapRow = {
  lineitem_name: string;
  business: "minileaf" | "botaniqals";
  components: MappingComponent[];
};

type ProductOption = {
  id: string;
  name: string;
};

type UnmappedRow = {
  id: string;
  lineitem_name: string;
  first_seen_at: string;
  order_count: number;
};

type BusinessTag = "botaniqals" | "minileaf" | "Mixed" | "Unmapped";

const PAGE_SIZE = 100;
const SIZE_OPTIONS = pageSizeOptions(PAGE_SIZE);
/** Remembered: business and rows per page (never order/customer search text, dates or page). */
const FILTERS = {
  business: { default: "all", allowed: ["all", "botaniqals", "minileaf", "Mixed", "Unmapped"], label: (v: string) => `Business ${v === "all" ? "All" : businessLabel(v as BusinessTag)}` },
  size: { default: String(PAGE_SIZE), allowed: SIZE_OPTIONS.map(String), label: (v: string) => `${v} rows per page` },
} as const;

const inputClassName =
  "w-full rounded-md border border-line-strong bg-surface px-2 py-1.5 text-fg placeholder:text-placeholder shadow-sm focus:border-emerald-600 focus:outline-none focus:ring-1 focus:ring-emerald-600";

function businessLabel(tag: BusinessTag): string {
  if (tag === "botaniqals") return "BotanIQals";
  if (tag === "minileaf") return "MiniLeaf";
  return tag;
}

function formatTotal(amount: number | null): string {
  if (amount == null) return "—";
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(amount);
  } catch {
    return `$${amount.toFixed(2)}`;
  }
}

export default function SalesDataPage() {
  const { user, supabase } = useSupabase();

  const [orders, setOrders] = useState<OrderRow[]>([]);
  const [lineItems, setLineItems] = useState<LineItemRow[]>([]);
  const [variantMap, setVariantMap] = useState<MapRow[]>([]);
  const [unmapped, setUnmapped] = useState<UnmappedRow[]>([]);
  const [products, setProducts] = useState<ProductOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [importSince, setImportSince] = useState("");
  const [importUntil, setImportUntil] = useState("");
  const [importing, setImporting] = useState(false);
  const [importMessage, setImportMessage] = useState<string | null>(null);
  const [importError, setImportError] = useState<string | null>(null);

  const [csvFile, setCsvFile] = useState<File | null>(null);
  const [csvImporting, setCsvImporting] = useState(false);
  const [csvMessage, setCsvMessage] = useState<string | null>(null);
  const [csvError, setCsvError] = useState<string | null>(null);

  const [clearing, setClearing] = useState(false);
  const [clearMessage, setClearMessage] = useState<string | null>(null);
  const [clearError, setClearError] = useState<string | null>(null);

  const [orderNameFilter, setOrderNameFilter] = useState("");
  const [customerFilter, setCustomerFilter] = useState("");
  const [dateAfter, setDateAfter] = useState("");
  const [dateBefore, setDateBefore] = useState("");
  const filters = usePersistedFilters("sales-data", FILTERS);
  const businessFilter = filters.values.business as "all" | BusinessTag;
  const pageSize = Number(filters.values.size) || PAGE_SIZE;
  const [currentPage, setCurrentPage] = useState(1);

  const loadAll = async () => {
    const [ordersResult, lineItemsResult, mapResult, unmappedResult, productsResult] = await Promise.all([
      fetchAllRows<OrderRow>((from, to) =>
        supabase.from("orders").select("*").order("created_at", { ascending: false }).range(from, to),
      ),
      fetchAllRows<LineItemRow>((from, to) =>
        supabase
          .from("order_line_items")
          .select("order_id, lineitem_name, quantity, position")
          .order("order_id", { ascending: true })
          .order("position", { ascending: true })
          .range(from, to),
      ),
      supabase.from("variant_component_map").select("lineitem_name, business, components"),
      supabase.from("unmapped_line_items").select("*").order("order_count", { ascending: false }),
      // Not filtered to is_microgreen=false — variant mappings can now point
      // at MiniLeaf microgreens too, so this needs every product to resolve
      // names for the Products column below.
      supabase.from("products").select("id, name"),
    ]);
    if (
      ordersResult.error ||
      lineItemsResult.error ||
      mapResult.error ||
      unmappedResult.error ||
      productsResult.error
    ) {
      setLoadError(
        [
          ordersResult.error?.message,
          lineItemsResult.error?.message,
          mapResult.error?.message,
          unmappedResult.error?.message,
          productsResult.error?.message,
        ]
          .filter(Boolean)
          .join(" | "),
      );
    }
    setOrders(ordersResult.data);
    setLineItems(lineItemsResult.data);
    setVariantMap((mapResult.data || []) as MapRow[]);
    setUnmapped((unmappedResult.data || []) as UnmappedRow[]);
    setProducts((productsResult.data || []) as ProductOption[]);
  };

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    const load = async () => {
      setLoading(true);
      setLoadError(null);
      await loadAll();
      if (!cancelled) setLoading(false);
    };
    load();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, supabase]);

  // Reset to page 1 whenever a filter changes, so the page index never gets
  // stranded past the end of a newly-narrowed result set.
  useEffect(() => {
    setCurrentPage(1);
  }, [orderNameFilter, customerFilter, dateAfter, dateBefore, businessFilter, pageSize]);

  const lineItemsByOrderId = useMemo(() => {
    const map = new Map<string, LineItemRow[]>();
    for (const li of lineItems) {
      const arr = map.get(li.order_id) ?? [];
      arr.push(li);
      map.set(li.order_id, arr);
    }
    for (const arr of map.values()) {
      arr.sort((a, b) => a.position - b.position);
    }
    return map;
  }, [lineItems]);

  const productNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of products) map.set(p.id, p.name);
    return map;
  }, [products]);

  const componentsByLineitemName = useMemo(() => buildComponentsByLineitemName(variantMap), [variantMap]);

  const businessByLineitemName = useMemo(() => buildBusinessByLineitemName(variantMap), [variantMap]);

  const businessTagByOrderId = useMemo(() => {
    const map = new Map<string, BusinessTag>();
    for (const order of orders) {
      const items = lineItemsByOrderId.get(order.id) ?? [];
      const names = items.map((li) => li.lineitem_name);
      map.set(order.id, resolveOrderBusinessTag(names, businessByLineitemName));
    }
    return map;
  }, [orders, lineItemsByOrderId, businessByLineitemName]);

  // orders.shopify_order_id is the only de-dup key (UNIQUE + upsert
  // onConflict). Two rows sharing the same order_name but a different
  // shopify_order_id are almost always the same real Shopify order counted
  // twice — most commonly from a CSV "Id" column that got mangled (e.g. by
  // opening the export in Excel before uploading). Surfacing this directly
  // is the fastest way to confirm that's what happened, since this session
  // can't query the database directly.
  const duplicateOrderNameGroups = useMemo(() => {
    const byName = new Map<string, OrderRow[]>();
    for (const o of orders) {
      const arr = byName.get(o.order_name) ?? [];
      arr.push(o);
      byName.set(o.order_name, arr);
    }
    return Array.from(byName.values())
      .filter((rows) => rows.length > 1)
      .sort((a, b) => a[0].order_name.localeCompare(b[0].order_name, undefined, { numeric: true }));
  }, [orders]);

  const authedFetch = async (path: string, body: unknown) => {
    const {
      data: { session },
    } = await supabase.auth.getSession();
    const token = session?.access_token;
    if (!token) throw new Error("Unable to verify your session.");
    const response = await fetch(path, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
    const payload = await response.json();
    if (!response.ok) {
      throw new Error(payload.error || "Request failed.");
    }
    return payload;
  };

  const handleImport = async () => {
    setImporting(true);
    setImportError(null);
    setImportMessage(null);
    try {
      const payload = await authedFetch("/api/sales-data/import", {
        since: importSince || null,
        until: importUntil || null,
      });
      setImportMessage(
        `Imported ${payload.importedOrders} order(s). ${payload.newUnmappedCount} new unmapped line item(s) found.`,
      );
      await loadAll();
      setCurrentPage(1);
    } catch (err: any) {
      setImportError(err.message || "Import failed.");
    } finally {
      setImporting(false);
    }
  };

  const handleCsvImport = async () => {
    if (!csvFile) {
      setCsvError("Choose a CSV file first.");
      return;
    }
    setCsvImporting(true);
    setCsvError(null);
    setCsvMessage(null);
    try {
      const csvText = await csvFile.text();
      const payload = await authedFetch("/api/sales-data/import-csv", { csv: csvText });
      const summaryParts = [
        `Imported ${payload.importedOrders} order(s).`,
        `${payload.newUnmappedCount} new unmapped line item(s) found.`,
      ];
      if (payload.skippedRowCount > 0) {
        summaryParts.push(`${payload.skippedRowCount} row(s) skipped.`);
      }
      setCsvMessage(summaryParts.join(" "));
      if (Array.isArray(payload.parseErrors) && payload.parseErrors.length > 0) {
        const shown = payload.parseErrors.slice(0, 5);
        const extra = payload.parseErrors.length - shown.length;
        setCsvError(shown.join(" · ") + (extra > 0 ? ` (+${extra} more)` : ""));
      }
      await loadAll();
      setCurrentPage(1);
      setCsvFile(null);
    } catch (err: any) {
      setCsvError(err.message || "CSV import failed.");
    } finally {
      setCsvImporting(false);
    }
  };

  // Wipes imported Sales Data (orders + their line items, via ON DELETE
  // CASCADE) and the unmapped-line-item queue derived from them, and resets
  // the "since last import" watermark so a future Import Orders re-pulls
  // Shopify's full current rolling window instead of resuming from wherever
  // the old watermark was. Deliberately does NOT touch variant_component_map
  // (mapping config, not sales data) or any finished-goods inventory
  // transaction/on-hand numbers already recorded from these orders — a
  // clear here cannot undo an inventory decrement that already happened.
  const handleClearSalesData = async () => {
    const confirmed =
      typeof window !== "undefined"
        ? window.confirm(
            `Delete all ${orders.length} imported order(s) and their line items? This cannot be ` +
              `undone. Your variant mapping (Settings → Variant Mapping) is not affected, and any ` +
              `finished-goods inventory already decremented from these orders will NOT be restored ` +
              `— check Finished Products Inventory afterward if you suspect double-counted sales.`,
          )
        : true;
    if (!confirmed) return;

    setClearing(true);
    setClearError(null);
    setClearMessage(null);
    try {
      // order_line_items cascades on orders' deletion (ON DELETE CASCADE),
      // so deleting every orders row is sufficient for both tables.
      const { error: ordersError } = await supabase.from("orders").delete().not("id", "is", null);
      if (ordersError) throw new Error(ordersError.message);

      const { error: unmappedError } = await supabase
        .from("unmapped_line_items")
        .delete()
        .not("id", "is", null);
      if (unmappedError) throw new Error(unmappedError.message);

      const { error: watermarkError } = await supabase
        .from("sales_import_state")
        .update({ last_imported_at: null })
        .eq("id", "d0000000-0000-0000-0000-000000000001");
      if (watermarkError) throw new Error(watermarkError.message);

      setClearMessage("Sales data cleared. Re-import from Shopify or CSV to start fresh.");
      await loadAll();
      setCurrentPage(1);
    } catch (err: any) {
      setClearError(err.message || "Failed to clear sales data.");
    } finally {
      setClearing(false);
    }
  };

  const visibleOrders = useMemo(() => {
    const orderNeedle = orderNameFilter.trim().toLowerCase();
    const customerNeedle = customerFilter.trim().toLowerCase();
    const afterMs = dateAfter ? toMidnight(dateAfter).getTime() : null;
    const beforeMs = dateBefore ? toMidnight(dateBefore).getTime() + 24 * 60 * 60 * 1000 - 1 : null;

    return orders.filter((o) => {
      if (orderNeedle && !o.order_name.toLowerCase().includes(orderNeedle)) return false;
      if (
        customerNeedle &&
        !(o.customer_name ?? "").toLowerCase().includes(customerNeedle) &&
        !(o.customer_email ?? "").toLowerCase().includes(customerNeedle)
      ) {
        return false;
      }
      if (afterMs != null || beforeMs != null) {
        const createdMs = new Date(o.created_at).getTime();
        if (afterMs != null && createdMs < afterMs) return false;
        if (beforeMs != null && createdMs > beforeMs) return false;
      }
      if (businessFilter !== "all" && businessTagByOrderId.get(o.id) !== businessFilter) return false;
      return true;
    });
  }, [orders, orderNameFilter, customerFilter, dateAfter, dateBefore, businessFilter, businessTagByOrderId]);

  const totalPages = Math.max(1, Math.ceil(visibleOrders.length / pageSize));

  useEffect(() => {
    if (currentPage > totalPages) setCurrentPage(totalPages);
  }, [currentPage, totalPages]);

  const pagedOrders = useMemo(() => {
    const start = (currentPage - 1) * pageSize;
    return visibleOrders.slice(start, start + pageSize);
  }, [visibleOrders, currentPage, pageSize]);

  return (
    <AuthGuard>
      <div className="mx-auto max-w-6xl space-y-6">
        <section>
          <h1 className="mb-2 text-2xl font-semibold text-fg-1">Sales Data</h1>
          <p className="text-sm text-fg">
            Imported Shopify orders, mapped to products by line item name so sales can be tracked
            by business.
          </p>
        </section>

        {duplicateOrderNameGroups.length > 0 && (
          <section className="rounded-lg border border-red-300 bg-red-50 p-4 shadow-sm">
            <h2 className="mb-2 text-sm font-semibold text-fg-1">
              Possible Duplicate Orders ({duplicateOrderNameGroups.length})
            </h2>
            <p className="mb-3 text-xs text-danger-800">
              These order numbers appear more than once, each time with a different Shopify order
              ID — almost always the same real order imported twice under two different IDs (a
              common cause: a CSV re-saved in Excel before upload, which mangles large ID numbers).
              This is what inflates Sales Stats. Use Clear Sales Data below, then re-import.
            </p>
            <div className="max-h-48 space-y-1 overflow-y-auto text-xs">
              {duplicateOrderNameGroups.map((rows) => (
                <div key={rows[0].order_name} className="rounded border border-red-200 bg-surface px-2 py-1">
                  <span className="font-medium text-fg-1">{rows[0].order_name}</span>
                  <span className="ml-2 text-fg-muted">
                    {rows.length} rows — IDs: {rows.map((r) => r.shopify_order_id).join(", ")}
                  </span>
                </div>
              ))}
            </div>
          </section>
        )}

        <section className="rounded-lg border border-line bg-surface p-4 shadow-sm">
          <h2 className="mb-3 text-sm font-semibold text-fg-1">Setup</h2>
          <div className="flex flex-wrap gap-2">
            <Link
              href="/settings/variant-mapping"
              className="rounded-md bg-emerald-700 px-3 py-1.5 text-xs font-medium text-white shadow-sm hover:bg-emerald-800"
            >
              Variant Mapping
            </Link>
          </div>
        </section>

        <section className="rounded-lg border border-amber-300 bg-amber-50 p-4 shadow-sm">
          <h2 className="mb-3 text-sm font-semibold text-fg-1">
            Unmapped Line Items {unmapped.length > 0 && `(${unmapped.length})`}
          </h2>
          {unmapped.length === 0 ? (
            <p className="text-xs text-fg-3">
              Nothing needs mapping right now — every imported line item resolves to a product.
            </p>
          ) : (
            <div className="space-y-2">
              {unmapped.map((u) => (
                <div
                  key={u.id}
                  className="flex items-center justify-between rounded border border-amber-200 bg-surface px-3 py-2 text-xs"
                >
                  <div>
                    <div className="font-medium text-fg-1">{u.lineitem_name}</div>
                    <div className="text-[11px] text-fg-muted">
                      Seen on {u.order_count} order{u.order_count === 1 ? "" : "s"} · first seen{" "}
                      {formatDate(u.first_seen_at)}
                    </div>
                  </div>
                  <Link
                    href={`/settings/variant-mapping?lineitem=${encodeURIComponent(u.lineitem_name)}`}
                    className="rounded-md bg-amber-700 px-3 py-1.5 text-[11px] font-medium text-white shadow-sm hover:bg-amber-800"
                  >
                    Map this
                  </Link>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="rounded-lg border border-line bg-surface p-4 shadow-sm">
          <h2 className="mb-3 text-sm font-semibold text-fg-1">Import Orders</h2>
          <p className="mb-3 text-xs text-fg-muted">
            Pulls from Shopify&apos;s API directly — keeps recent orders current, but Shopify only
            exposes a rolling recent window this way. For anything older, use Import from CSV
            below.
          </p>
          <div className="flex flex-wrap items-end gap-3">
            <div>
              <label className="mb-1 block text-xs font-medium text-fg-2">
                Since (blank = since last import)
              </label>
              <input
                type="date"
                value={importSince}
                onChange={(e) => setImportSince(e.target.value)}
                className={`${inputClassName} w-auto`}
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-fg-2">Until (optional)</label>
              <input
                type="date"
                value={importUntil}
                onChange={(e) => setImportUntil(e.target.value)}
                className={`${inputClassName} w-auto`}
              />
            </div>
            <button
              type="button"
              onClick={handleImport}
              disabled={importing}
              className="rounded-md bg-emerald-700 px-3 py-1.5 text-xs font-medium text-white shadow-sm hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-70"
            >
              {importing ? "Importing…" : "Import Orders"}
            </button>
          </div>
          {importMessage && <p className="mt-2 text-xs text-success-700">{importMessage}</p>}
          {importError && (
            <p className="mt-2 text-xs text-danger-600" role="alert">
              {importError}
            </p>
          )}
        </section>

        <section className="rounded-lg border border-line bg-surface p-4 shadow-sm">
          <h2 className="mb-3 text-sm font-semibold text-fg-1">Import from CSV</h2>
          <p className="mb-3 text-xs text-fg-muted">
            For order history Shopify&apos;s API won&apos;t return. In Shopify admin, go to Orders
            → Export → export the date range you need as a CSV, then upload that file here as-is.
            Uses the same order de-duplication as Import Orders above, so re-uploading an
            overlapping date range is safe.
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <input
              type="file"
              accept=".csv"
              onChange={(e) => setCsvFile(e.target.files?.[0] ?? null)}
              className="text-xs text-fg-3 file:mr-3 file:rounded-md file:border-0 file:bg-surface-strong file:px-3 file:py-1.5 file:text-xs file:font-medium file:text-fg-2 hover:file:bg-surface-stronger"
            />
            <button
              type="button"
              onClick={handleCsvImport}
              disabled={csvImporting || !csvFile}
              className="rounded-md bg-emerald-700 px-3 py-1.5 text-xs font-medium text-white shadow-sm hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-70"
            >
              {csvImporting ? "Importing…" : "Upload CSV"}
            </button>
          </div>
          {csvMessage && <p className="mt-2 text-xs text-success-700">{csvMessage}</p>}
          {csvError && (
            <p className="mt-2 text-xs text-danger-600" role="alert">
              {csvError}
            </p>
          )}
        </section>

        <section className="rounded-lg border border-red-300 bg-surface p-4 shadow-sm">
          <h2 className="mb-1 text-sm font-semibold text-fg-1">Danger Zone</h2>
          <p className="mb-3 text-xs text-fg-muted">
            Permanently deletes every imported order and line item ({orders.length} order
            {orders.length === 1 ? "" : "s"} right now), so you can re-import cleanly after fixing
            duplicates. Does not affect Variant Mapping, and does not reverse any finished-goods
            inventory already decremented from these orders.
          </p>
          <button
            type="button"
            onClick={handleClearSalesData}
            disabled={clearing || orders.length === 0}
            className="rounded-md bg-red-600 px-3 py-1.5 text-xs font-medium text-white shadow-sm hover:bg-red-700 disabled:cursor-not-allowed disabled:opacity-70"
          >
            {clearing ? "Clearing…" : "Clear Sales Data"}
          </button>
          {clearMessage && <p className="mt-2 text-xs text-success-700">{clearMessage}</p>}
          {clearError && (
            <p className="mt-2 text-xs text-danger-600" role="alert">
              {clearError}
            </p>
          )}
        </section>

        <section className="rounded-lg border border-line bg-surface p-4 shadow-sm">
          <h2 className="mb-3 text-sm font-semibold text-fg-1">Filter &amp; Sort</h2>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
            <div>
              <label className="mb-1 block text-xs font-medium text-fg-2">Order #</label>
              <input
                value={orderNameFilter}
                onChange={(e) => setOrderNameFilter(e.target.value)}
                placeholder="#1082"
                className={inputClassName}
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-fg-2">Customer</label>
              <input
                value={customerFilter}
                onChange={(e) => setCustomerFilter(e.target.value)}
                placeholder="Name or email"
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
              <label className="mb-1 block text-xs font-medium text-fg-2">Business</label>
              <select
                value={businessFilter}
                onChange={(e) => filters.set({ business: e.target.value })}
                className={inputClassName}
              >
                <option value="all">All</option>
                <option value="botaniqals">BotanIQals</option>
                <option value="minileaf">MiniLeaf</option>
                <option value="Mixed">Mixed</option>
                <option value="Unmapped">Unmapped</option>
              </select>
            </div>
          </div>
        </section>

        <RestoredFiltersLine summary={filters.restored} onReset={filters.reset} />
        <section className="rounded-lg border border-line bg-surface p-4 shadow-sm">
          {loading ? (
            <Skeleton variant="table" rows={8} columns={7} label="Loading orders" />
          ) : loadError ? (
            <p className="text-xs text-danger-600" role="alert">
              {loadError}
            </p>
          ) : orders.length === 0 ? (
            <EmptyState message="No orders imported yet. Use Import Orders above." />
          ) : visibleOrders.length === 0 ? (
            <EmptyState
              variant="filtered"
              message="No orders match the current filters."
              onClearFilters={() => {
                setOrderNameFilter("");
                setCustomerFilter("");
                setDateAfter("");
                setDateBefore("");
                filters.reset();
              }}
            />
          ) : (
            <>
              <div className="overflow-x-auto">
                <table className="min-w-full border-collapse text-left text-xs">
                  <thead className="bg-surface-muted text-[11px] uppercase tracking-wide text-fg-subtle">
                    <tr>
                      <th className="px-3 py-2 font-medium">Order</th>
                      <th className="px-3 py-2 font-medium">Date</th>
                      <th className="px-3 py-2 font-medium">Customer</th>
                      <th className="px-3 py-2 font-medium">Total</th>
                      <th className="px-3 py-2 font-medium">Business</th>
                      <th className="px-3 py-2 font-medium">Line Item Name</th>
                      <th className="px-3 py-2 font-medium">Products (Qty)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pagedOrders.map((o) => {
                      const items = lineItemsByOrderId.get(o.id) ?? [];
                      return (
                        <tr key={o.id} className="border-b border-line-soft">
                          <td className="px-3 py-2 align-top font-medium text-fg-1">{o.order_name}</td>
                          <td className="px-3 py-2 align-top text-fg-3">{formatDate(o.created_at)}</td>
                          <td className="px-3 py-2 align-top text-fg-3">
                            {o.customer_name || o.customer_email || "—"}
                          </td>
                          <td className="px-3 py-2 align-top text-fg-3">{formatTotal(o.total)}</td>
                          <td className="px-3 py-2 align-top text-fg-3">
                            {businessLabel(businessTagByOrderId.get(o.id) ?? "Unmapped")}
                          </td>
                          <td className="px-3 py-2 align-top text-fg-3">
                            {items.length === 0 ? (
                              "—"
                            ) : (
                              <div className="divide-y divide-line-soft">
                                {items.map((li, i) => (
                                  <div key={i} className="py-1 first:pt-0 last:pb-0">
                                    {li.lineitem_name}
                                  </div>
                                ))}
                              </div>
                            )}
                          </td>
                          <td className="px-3 py-2 align-top text-fg-3">
                            {items.length === 0 ? (
                              "—"
                            ) : (
                              <div className="divide-y divide-line-soft">
                                {items.map((li, i) => {
                                  const components = componentsByLineitemName.get(li.lineitem_name) ?? [];
                                  return (
                                    <div key={i} className="py-1 first:pt-0 last:pb-0">
                                      {components.length === 0 ? (
                                        <span className="text-fg-faint">Unmapped</span>
                                      ) : (
                                        <div className="space-y-0.5">
                                          {components.map((c, j) => (
                                            // Name and quantity are rendered together in a single
                                            // flex row, keyed off the same `components` array the
                                            // name comes from, so there is no second, independently
                                            // stacked list that can end up with a different number
                                            // of rows (or drift out of alignment) from this one.
                                            <div key={j} className="flex items-baseline justify-between gap-3">
                                              <span>{productNameById.get(c.product_id) ?? "Unknown product"}</span>
                                              <span className="shrink-0 tabular-nums text-fg-subtle">
                                                ×{c.qty_per_unit * li.quantity}
                                              </span>
                                            </div>
                                          ))}
                                        </div>
                                      )}
                                    </div>
                                  );
                                })}
                              </div>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-fg-muted">
                <span>
                  Page {currentPage} of {totalPages} ({visibleOrders.length} order
                  {visibleOrders.length === 1 ? "" : "s"})
                </span>
                <div className="flex items-center gap-2">
                  <PageSizeSelect id="sales-page-size" value={pageSize} options={SIZE_OPTIONS} onChange={(n) => filters.set({ size: String(n) })} />
                  <button
                    type="button"
                    onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                    disabled={currentPage <= 1}
                    className="rounded-md border border-line-strong bg-surface px-3 py-1.5 text-xs font-medium text-fg-2 shadow-sm hover:bg-surface-muted disabled:cursor-not-allowed disabled:opacity-70"
                  >
                    Prev
                  </button>
                  <button
                    type="button"
                    onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                    disabled={currentPage >= totalPages}
                    className="rounded-md border border-line-strong bg-surface px-3 py-1.5 text-xs font-medium text-fg-2 shadow-sm hover:bg-surface-muted disabled:cursor-not-allowed disabled:opacity-70"
                  >
                    Next
                  </button>
                </div>
              </div>
            </>
          )}
        </section>
      </div>
    </AuthGuard>
  );
}
