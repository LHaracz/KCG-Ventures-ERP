"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { useSupabase } from "@/components/InstantProvider";
import { formatNyDate } from "@/lib/nyTime";
import {
  formatQty,
  formatUnits,
  ingredientCalculator,
  productCapacity,
  productsUsingIngredient,
  weeksOfCover,
  type CapacityBomLine,
  type CapacityItem,
  type CapacityProduct,
  type IngredientRow,
} from "@/lib/ingredientCapacity";
import { matchesWordsInAnyOrder } from "@/lib/listFilters";
import { onOrderByMaterial, onOrderFor, type TrackedLine } from "@/lib/poTracking";

/**
 * Ingredient capacity (Optimization tab): for a product, how many more
 * units each ingredient allows with current stock and which one is the
 * bottleneck; and how many units any amount of an ingredient can make.
 * Read-only; loads fresh data every time it is opened.
 *
 * "Include incoming purchase orders" (off by default) adds what's left on
 * open purchase order lines to on hand (same numbers as Raw Materials' On
 * order). A material whose on-order total can't be converted counts as
 * unknown, so the result is still marked incomplete rather than guessed.
 */

type RunRow = { run_at: string; results: Array<{ productId: string; dailyDemandRate?: number }> | null };

const card = "rounded-lg border border-line bg-surface p-4 shadow-sm";
const inputClass =
  "rounded-md border border-line-strong bg-surface px-2 py-1.5 text-xs text-fg focus:border-emerald-600 focus:outline-none focus:ring-1 focus:ring-emerald-600";

const joinNames = (names: string[]) =>
  names.length <= 1 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;

function UnitsBar({ units, max }: { units: number; max: number }) {
  const pct = max > 0 ? Math.max(units > 0 ? 2 : 0, Math.min(100, (units / max) * 100)) : 0;
  return (
    <div className="flex items-center gap-2" data-testid="units-cell">
      <div className="h-2 w-28 shrink-0 overflow-hidden rounded bg-surface-stronger" aria-hidden="true">
        <div className="h-full rounded bg-emerald-700" style={{ width: `${pct}%` }} data-testid="units-bar" />
      </div>
      <span className="tabular-nums">{formatUnits(units)}</span>
    </div>
  );
}

function StatusCell({ row, isBottleneck }: { row: IngredientRow; isBottleneck: boolean }) {
  if (row.result.status === "unknown") {
    return row.result.reason === "no_stock" ? (
      <Link href="/inventory" className="font-medium text-danger-700 underline">
        No stock data
      </Link>
    ) : (
      <Link href="/products" className="font-medium text-danger-700 underline">
        Unit mismatch
      </Link>
    );
  }
  if (row.result.status === "not_limiting") return <span>Not limiting</span>;
  if (isBottleneck) {
    return (
      <span className="rounded bg-amber-200 px-1.5 py-0.5 text-[10px] font-semibold text-fg" data-testid="bottleneck-badge">
        Bottleneck
      </span>
    );
  }
  return <span>OK</span>;
}

export function IngredientCapacityView() {
  const { user, supabase } = useSupabase();
  const userId = user?.id;
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [products, setProducts] = useState<CapacityProduct[]>([]);
  const [bomLines, setBomLines] = useState<CapacityBomLine[]>([]);
  const [items, setItems] = useState<CapacityItem[]>([]);
  const [lastRun, setLastRun] = useState<RunRow | null>(null);

  const [productSearch, setProductSearch] = useState("");
  const [productId, setProductId] = useState("");
  const [itemSearch, setItemSearch] = useState("");
  const [itemId, setItemId] = useState("");
  const [amount, setAmount] = useState("");
  const [includeIncoming, setIncludeIncoming] = useState(false);
  const [incoming, setIncoming] = useState<TrackedLine[] | null>(null);
  const [incomingError, setIncomingError] = useState<string | null>(null);

  // Open PO lines are only read once the box is ticked.
  useEffect(() => {
    if (!includeIncoming || incoming !== null) return;
    let cancelled = false;
    (async () => {
      const { data, error: e } = await supabase.rpc("po_lines_for_raw_materials");
      if (cancelled) return;
      if (e) setIncomingError(e.message);
      setIncoming(e ? [] : ((data ?? []) as TrackedLine[]));
    })();
    return () => {
      cancelled = true;
    };
  }, [includeIncoming, incoming, supabase]);

  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    (async () => {
      setLoading(true);
      setError(null);
      const [p, b, i, r] = await Promise.all([
        supabase.from("products").select("id, name").eq("is_microgreen", false).is("deleted_at", null).order("name", { ascending: true }),
        supabase.from("bom_lines").select("product, line_type, inventory_item, qty_per_unit, unit_label"),
        supabase.from("inventory_items").select("id, name, unit, quantity_on_hand").order("name", { ascending: true }),
        supabase.from("optimization_runs").select("run_at, results").order("run_at", { ascending: false }).limit(1),
      ]);
      if (cancelled) return;
      const err = p.error || b.error || i.error;
      if (err) setError(err.message);
      setProducts((p.data || []) as CapacityProduct[]);
      setBomLines((b.data || []) as CapacityBomLine[]);
      setItems((i.data || []) as CapacityItem[]);
      setLastRun(((r.data || []) as RunRow[])[0] ?? null);
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [userId, supabase]);

  const effectiveItems = useMemo(() => {
    if (!includeIncoming || !incoming) return items;
    const onOrder = onOrderByMaterial(incoming, items);
    return items.map((i) => {
      const o = onOrderFor(onOrder, i.id).quantity;
      return { ...i, quantity_on_hand: o == null || i.quantity_on_hand == null ? null : Number(i.quantity_on_hand) + o };
    });
  }, [items, includeIncoming, incoming]);
  const itemsById = useMemo(() => new Map(effectiveItems.map((i) => [i.id, i])), [effectiveItems]);
  const sortedProducts = useMemo(() => [...products].sort((a, b) => a.name.localeCompare(b.name)), [products]);
  const hasBom = useMemo(() => {
    const set = new Set<string>();
    for (const l of bomLines) {
      if ((l.line_type === "inventory_item" || l.line_type === "packaging") && l.inventory_item) set.add(l.product);
    }
    return set;
  }, [bomLines]);

  const productOptions = sortedProducts.filter((p) => matchesWordsInAnyOrder(p.name, productSearch) || p.id === productId);
  const selectedProduct = products.find((p) => p.id === productId) ?? null;
  const cap = useMemo(() => (productId ? productCapacity(productId, bomLines, itemsById) : null), [productId, bomLines, itemsById]);
  const maxKnown = cap ? Math.max(0, ...cap.rows.map((r) => (r.result.status === "ok" ? r.result.units : 0))) : 0;
  const bottleneckIds = new Set(cap?.bottlenecks.map((b) => b.itemId) ?? []);
  const dailyDemand = lastRun?.results?.find((row) => row.productId === productId)?.dailyDemandRate ?? null;
  const cover = cap ? weeksOfCover(cap.maxUnits, dailyDemand) : null;

  const itemOptions = items.filter((i) => matchesWordsInAnyOrder(i.name, itemSearch) || i.id === itemId);
  const selectedItem = itemsById.get(itemId) ?? null;
  const amountNumber = amount.trim() === "" ? null : Number(amount);
  const amountInvalid = amountNumber != null && (!Number.isFinite(amountNumber) || amountNumber < 0);
  const calcRows = useMemo(
    () => (itemId ? ingredientCalculator(itemId, amountInvalid ? null : amountNumber, bomLines, itemsById, products) : []),
    [itemId, amountNumber, amountInvalid, bomLines, itemsById, products],
  );

  const chooseItem = (id: string) => {
    setItemId(id);
    const it = itemsById.get(id);
    setAmount(it?.quantity_on_hand == null ? "" : String(it.quantity_on_hand));
  };

  if (loading) return <p className="text-xs text-fg">Loading ingredient capacity…</p>;

  return (
    <div className="space-y-6" data-testid="capacity-view">
      {error && (
        <p className="text-xs text-danger-600" role="alert">
          {error}
        </p>
      )}

      <section className={card} aria-labelledby="by-product-heading">
        <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
          <h2 id="by-product-heading" className="text-sm font-semibold text-fg-1">
            By product
          </h2>
          <label className="flex items-start gap-2 text-xs text-fg">
            <input
              type="checkbox"
              checked={includeIncoming}
              onChange={(e) => setIncludeIncoming(e.target.checked)}
              aria-describedby="include-incoming-hint"
              className="mt-0.5 h-3.5 w-3.5"
              data-testid="include-incoming"
            />
            <span>
              <span className="block font-medium">Include incoming purchase orders</span>
              <span id="include-incoming-hint" className="block text-[11px] text-fg-muted">
                Counts remaining quantity on open POs
              </span>
            </span>
          </label>
        </div>
        {includeIncoming && incomingError && (
          <p className="mb-2 text-xs text-danger-700" role="alert">
            Couldn&apos;t load open purchase orders: {incomingError}
          </p>
        )}
        {sortedProducts.length === 0 ? (
          <p className="text-xs text-fg">No BotanIQals products yet.</p>
        ) : (
          <div className="flex flex-wrap items-end gap-2">
            <label className="text-xs text-fg">
              <span className="mb-1 block font-medium">Search products</span>
              <input
                type="search"
                value={productSearch}
                onChange={(e) => setProductSearch(e.target.value)}
                className={`${inputClass} w-48`}
                placeholder="Type to filter"
              />
            </label>
            <label className="text-xs text-fg">
              <span className="mb-1 block font-medium">Product</span>
              <select value={productId} onChange={(e) => setProductId(e.target.value)} className={`${inputClass} w-72`} aria-label="Product">
                <option value="">Select a product…</option>
                {productOptions.map((p) => (
                  <option key={p.id} value={p.id} disabled={!hasBom.has(p.id)}>
                    {hasBom.has(p.id) ? p.name : `${p.name} (no BOM)`}
                  </option>
                ))}
              </select>
            </label>
          </div>
        )}

        {selectedProduct && cap && (
          <div className="mt-4 space-y-3 text-xs text-fg">
            {!cap.hasBom ? (
              <p data-testid="capacity-summary">This product has no BOM lines.</p>
            ) : (
              <>
                <div data-testid="capacity-summary">
                  {cap.maxUnits == null ? (
                    <p>Can&apos;t calculate how many units can be made: no ingredient has usable stock data.</p>
                  ) : (
                    <p className="text-sm">
                      Can make up to <strong>{formatUnits(cap.maxUnits)}</strong> more units with current stock
                      {includeIncoming ? " and open purchase orders" : ""}.
                      {cap.bottlenecks.length > 0 && <> Limited by {joinNames(cap.bottlenecks.map((b) => b.name))}.</>}
                      {cover != null && lastRun && (
                        <>
                          {" "}
                          About {cover.toFixed(1)} weeks of cover (demand from the optimization run on {formatNyDate(lastRun.run_at)}).
                        </>
                      )}
                    </p>
                  )}
                  {cap.incomplete && (
                    <p className="mt-1 font-medium text-danger-700" data-testid="capacity-incomplete">
                      Incomplete: some ingredients have no usable stock or unit data, so the real number may be lower.
                    </p>
                  )}
                </div>

                <div className="overflow-x-auto">
                  <table className="min-w-full border-collapse text-left" data-testid="capacity-table">
                    <thead className="bg-surface-muted text-[11px] text-fg">
                      <tr>
                        <th className="px-2 py-1.5 font-medium">Ingredient</th>
                        <th className="px-2 py-1.5 font-medium">On hand</th>
                        <th className="px-2 py-1.5 font-medium">Per unit</th>
                        <th className="px-2 py-1.5 font-medium">Units possible</th>
                        <th className="px-2 py-1.5 font-medium">Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {cap.rows.map((row) => {
                        const isBottleneck = bottleneckIds.has(row.itemId);
                        const others = productsUsingIngredient(row.itemId, bomLines, products, productId);
                        return (
                          <tr
                            key={row.itemId}
                            className={`border-b border-line-soft align-top ${isBottleneck ? "bg-amber-50" : ""}`}
                            data-testid="capacity-row"
                            data-bottleneck={isBottleneck || undefined}
                          >
                            <td className="px-2 py-1.5">
                              <div className="font-medium">{row.name}</div>
                              {others.length > 0 && (
                                <div className="mt-0.5 text-[11px]" data-testid="shared-note">
                                  Also used in {others.length} other product{others.length === 1 ? "" : "s"}. These numbers assume you
                                  make only this product.
                                  <details className="mt-0.5">
                                    <summary className="cursor-pointer font-medium text-success-700 underline">Show products</summary>
                                    <ul className="ml-4 list-disc">
                                      {others.map((o) => (
                                        <li key={o.id}>{o.name}</li>
                                      ))}
                                    </ul>
                                  </details>
                                </div>
                              )}
                            </td>
                            <td className="px-2 py-1.5 tabular-nums">
                              {row.onHand == null ? "—" : `${formatQty(row.onHand)} ${row.unit}`}
                            </td>
                            <td className="px-2 py-1.5 tabular-nums">
                              {row.perUnit == null ? `— (BOM unit ${row.bomUnit || "blank"})` : `${formatQty(row.perUnit)} ${row.unit}`}
                            </td>
                            <td className="px-2 py-1.5">
                              {row.result.status === "ok" ? <UnitsBar units={row.result.units} max={maxKnown} /> : "—"}
                            </td>
                            <td className="px-2 py-1.5">
                              <StatusCell row={row} isBottleneck={isBottleneck} />
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {cap.bottlenecks.length > 0 && (
                  <p data-testid="restock-line">
                    {cap.nextLimit ? (
                      <>
                        Restock {joinNames(cap.bottlenecks.map((b) => b.name))} to make more. Next limit:{" "}
                        {joinNames(cap.nextLimit.rows.map((r) => r.name))} at {formatUnits(cap.nextLimit.units)} units (+
                        {formatUnits(cap.gain ?? 0)} units).
                      </>
                    ) : (
                      <>
                        Restock {joinNames(cap.bottlenecks.map((b) => b.name))} to make more:{" "}
                        {cap.bottlenecks
                          .map((b) => `every ${formatQty(b.perUnit ?? 0)} ${b.unit} of ${b.name} makes one more unit`)
                          .join("; ")}
                        .
                      </>
                    )}
                  </p>
                )}
              </>
            )}
          </div>
        )}
      </section>

      <section className={card} aria-labelledby="calculator-heading">
        <h2 id="calculator-heading" className="mb-3 text-sm font-semibold text-fg-1">
          Ingredient calculator
        </h2>
        <div className="flex flex-wrap items-end gap-2 text-xs text-fg">
          <label>
            <span className="mb-1 block font-medium">Search raw materials</span>
            <input
              type="search"
              value={itemSearch}
              onChange={(e) => setItemSearch(e.target.value)}
              className={`${inputClass} w-48`}
              placeholder="Type to filter"
            />
          </label>
          <label>
            <span className="mb-1 block font-medium">Raw material</span>
            <select value={itemId} onChange={(e) => chooseItem(e.target.value)} className={`${inputClass} w-64`} aria-label="Raw material">
              <option value="">Select a raw material…</option>
              {itemOptions.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.name}
                </option>
              ))}
            </select>
          </label>
          {selectedItem && (
            <>
              <label>
                <span className="mb-1 block font-medium">Amount ({selectedItem.unit})</span>
                <span className="flex items-center gap-1">
                  <input
                    type="number"
                    min={0}
                    step="any"
                    inputMode="decimal"
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                    className={`${inputClass} w-32`}
                    aria-label={`Amount in ${selectedItem.unit}`}
                    aria-invalid={amountInvalid || undefined}
                  />
                  <span>{selectedItem.unit}</span>
                </span>
              </label>
              <button
                type="button"
                onClick={() => chooseItem(selectedItem.id)}
                className="rounded-md border border-line-strong bg-surface px-3 py-1.5 text-xs font-medium text-fg hover:bg-surface-muted"
              >
                Use current on hand
              </button>
            </>
          )}
        </div>
        {amountInvalid && (
          <p className="mt-2 text-xs text-danger-700" role="alert">
            Enter a number of 0 or more.
          </p>
        )}

        {selectedItem && (
          <div className="mt-4 text-xs text-fg">
            {calcRows.length === 0 ? (
              <p>No product uses this raw material.</p>
            ) : (
              <>
                <p className="mb-2">Other ingredients may limit these numbers.</p>
                <table className="min-w-full border-collapse text-left" data-testid="calculator-table">
                  <thead className="bg-surface-muted text-[11px] text-fg">
                    <tr>
                      <th className="px-2 py-1.5 font-medium">Product</th>
                      <th className="px-2 py-1.5 font-medium">Uses per unit</th>
                      <th className="px-2 py-1.5 font-medium">Units this amount can make</th>
                    </tr>
                  </thead>
                  <tbody>
                    {calcRows.map((r) => (
                      <tr key={r.product.id} className="border-b border-line-soft align-top" data-testid="calculator-row">
                        <td className="px-2 py-1.5">
                          <div className="font-medium">{r.product.name}</div>
                          {r.otherBottlenecks.length > 0 && (
                            <div className="text-[11px]">Currently limited by {joinNames(r.otherBottlenecks)}.</div>
                          )}
                        </td>
                        <td className="px-2 py-1.5 tabular-nums">
                          {r.perUnit == null ? "Unit mismatch" : `${formatQty(r.perUnit)} ${selectedItem.unit}`}
                        </td>
                        <td className="px-2 py-1.5 tabular-nums" data-testid="calculator-units">
                          {r.result.status === "ok"
                            ? formatUnits(r.result.units)
                            : r.result.status === "not_limiting"
                              ? "Not limiting"
                              : "Unit mismatch"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
