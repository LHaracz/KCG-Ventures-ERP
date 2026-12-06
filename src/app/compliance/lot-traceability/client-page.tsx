"use client";

import { CopyButton } from "@/components/ui/CopyButton";
import { Skeleton } from "@/components/ui/Skeleton";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { AuthGuard } from "@/components/AuthGuard";
import { useSupabase } from "@/components/InstantProvider";
import { useAccess } from "@/components/access/AccessProvider";
import { FeatureLink } from "@/components/access/FeatureLink";
import { BatchExpTag } from "@/components/batches/BatchExpTag";
import { LOT_STATUS_CHIP, LOT_STATUS_LABEL } from "@/components/lots/LotStatusPanel";
import { formatDate } from "@/lib/date";
import {
  NOT_AVAILABLE,
  NOT_IN_SHOPIFY,
  RETAIL_NOTE,
  customerCells,
  normalizeOrderName,
  traceCsv,
  traceGaps,
  traceSummary,
  type TraceCustomer,
  type TraceLot,
  type TraceOrder,
  type TraceResult,
} from "@/lib/lotTrace";
import { MAX_ORDER_NAMES } from "@/lib/traceCustomers";

type Hit = { kind: "lot" | "batch"; id: string; label: string; detail: string };

/** Same colors in both themes. */
export const MATCH_CHIP = "bg-blue-100 text-blue-800";
export const GAP_NOTE = "bg-amber-50 text-amber-900 ring-1 ring-amber-300";

const fmtQty = (n: unknown) => (n == null || n === "" ? "—" : Number(n).toLocaleString("en-US", { maximumFractionDigits: 3 }));
const th = "px-2 py-1.5 font-semibold";
const td = "px-2 py-1.5";

/**
 * Lot Traceability (Logs feature, read-only): an ingredient lot to the
 * finished batches that used it and the orders they shipped in, or a
 * finished batch back to its ingredient lots and forward to its orders.
 * Customer name, email and city/state come live from Shopify, only for
 * fulfillment holders (who also get the CSV). Gaps are stated, never guessed.
 */
export default function LotTraceabilityPage() {
  const { supabase } = useSupabase();
  const { has, me } = useAccess();
  const router = useRouter();
  const params = useSearchParams();
  const lotParam = params.get("lot");
  const batchParam = params.get("batch");
  const target = lotParam ? { kind: "lot" as const, id: lotParam } : batchParam ? { kind: "batch" as const, id: batchParam } : null;
  const showCustomers = has("fulfillment.orders");
  const isAdmin = !!me?.isAdmin;

  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<Hit[]>([]);
  const [trace, setTrace] = useState<TraceResult | null>(null);
  const [traceError, setTraceError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [customers, setCustomers] = useState<Map<string, TraceCustomer> | null>(null);
  const [customersState, setCustomersState] = useState<"idle" | "loading" | "done" | "failed">("idle");
  const searchSeq = useRef(0);

  // Autocomplete (lot numbers and batch codes the caller can see).
  useEffect(() => {
    const q = query.trim();
    const seq = ++searchSeq.current;
    if (q.length < 2) {
      const t = setTimeout(() => seq === searchSeq.current && setHits([]), 0);
      return () => clearTimeout(t);
    }
    const t = setTimeout(async () => {
      const { data, error } = await supabase.rpc("trace_search", { p_query: q });
      if (seq === searchSeq.current) setHits(error ? [] : ((data ?? []) as Hit[]));
    }, 200);
    return () => clearTimeout(t);
  }, [query, supabase]);

  const loadTrace = useCallback(async () => {
    if (!target) return;
    setLoading(true);
    setTraceError(null);
    setCustomers(null);
    setCustomersState("idle");
    const { data, error } = await supabase.rpc(target.kind === "lot" ? "trace_forward" : "trace_backward", target.kind === "lot" ? { p_lot_id: target.id } : { p_batch_id: target.id });
    setLoading(false);
    if (error) {
      setTrace(null);
      setTraceError(error.message);
      return;
    }
    setTrace(data as TraceResult);
  }, [supabase, target?.kind, target?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    void loadTrace();
  }, [loadTrace]);

  const loadCustomers = useCallback(async () => {
    if (!trace || !target || !showCustomers || trace.orders.length === 0) return;
    setCustomersState("loading");
    try {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      const names = trace.orders.slice(0, MAX_ORDER_NAMES).map((o) => o.order_name);
      const res = await fetch("/api/trace/customers", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${session?.access_token ?? ""}` },
        body: JSON.stringify({ kind: target.kind, id: target.id, orderNames: names }),
      });
      const body = (await res.json()) as { ok?: boolean; customers?: Record<string, TraceCustomer> };
      if (!res.ok || !body.ok) throw new Error("failed");
      setCustomers(new Map(Object.entries(body.customers ?? {})));
      setCustomersState("done");
    } catch {
      setCustomers(new Map());
      setCustomersState("failed");
    }
  }, [trace, target?.kind, target?.id, showCustomers, supabase]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    void loadCustomers();
  }, [loadCustomers]);

  const go = (kind: "lot" | "batch", id: string) => {
    setQuery("");
    setHits([]);
    router.replace(`/compliance/lot-traceability?${kind}=${encodeURIComponent(id)}`);
  };

  const summary = trace ? traceSummary(trace) : null;
  const gaps = trace ? traceGaps(trace) : [];
  const unavailable = customers ? [...customers.values()].filter((c) => c.state === "unavailable").length : 0;
  const retailByOrder = useMemo(() => {
    const m = new Map<string, TraceResult["retail"]["rows"]>();
    for (const r of trace?.retail.rows ?? []) {
      const k = normalizeOrderName(r.order_name) ?? "";
      m.set(k, [...(m.get(k) ?? []), r]);
    }
    return m;
  }, [trace]);

  const download = () => {
    if (!trace) return;
    const csv = traceCsv(trace, customers ?? new Map(), { includeRetail: isAdmin });
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `trace-${trace.kind === "lot" ? trace.lot.internal_lot_id : trace.batch.batch_code}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <AuthGuard>
      <div className="mx-auto max-w-6xl space-y-4 text-fg">
        <header>
          <h1 className="text-2xl font-semibold text-fg-1">Lot Traceability</h1>
          <p className="text-sm text-fg-muted">Find an ingredient lot number or a finished batch number to see where it went. Read-only.</p>
        </header>

        <div className="relative max-w-xl">
          <label htmlFor="trace-search" className="mb-1 block text-xs font-medium text-fg-2">
            Ingredient lot or batch number
          </label>
          <input
            id="trace-search"
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="e.g. RM-20261110-001 or 000041"
            autoComplete="off"
            role="combobox"
            aria-expanded={hits.length > 0}
            aria-controls="trace-hits"
            className="w-full rounded-md border border-line-strong bg-surface px-3 py-2 text-sm text-fg shadow-sm"
          />
          {hits.length > 0 ? (
            <ul id="trace-hits" role="listbox" className="absolute z-20 mt-1 w-full overflow-hidden rounded-md border border-line bg-surface shadow-lg" data-testid="trace-hits">
              {hits.map((h) => (
                <li key={`${h.kind}-${h.id}`} role="option" aria-selected={false}>
                  <button type="button" onClick={() => go(h.kind, h.id)} className="block w-full px-3 py-2 text-left text-sm hover:bg-surface-muted">
                    <span className="font-medium">{h.kind === "lot" ? `Lot ${h.label}` : `Batch ${h.label}`}</span>
                    <span className="block text-xs text-fg-muted">{h.detail}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>

        {!target ? (
          <p className="text-sm text-fg-muted">Search above to start a trace.</p>
        ) : loading ? (
          <Skeleton variant="detail" label="Loading trace" />
        ) : traceError ? (
          <p className="text-sm text-danger-700" role="alert">
            {traceError}
          </p>
        ) : trace && summary ? (
          <>
            <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4" data-testid="trace-summary">
              {[
                ["Lots", summary.lots],
                ["Batches", summary.batches],
                ["Orders", summary.orders],
                ["Units shipped", summary.unitsShipped],
              ].map(([k, v]) => (
                <div key={k as string} className="rounded-md border border-line bg-surface p-3">
                  <dt className="text-[11px] uppercase tracking-wide text-fg-subtle">{k}</dt>
                  <dd className="text-xl font-semibold text-fg-1">{v}</dd>
                </div>
              ))}
            </dl>
            {summary.unitsToOrders > summary.unitsShipped ? (
              <p className="text-xs text-fg-muted">{summary.unitsToOrders - summary.unitsShipped} more units are picked for orders that haven&apos;t shipped yet.</p>
            ) : null}
            {gaps.length > 0 ? (
              <ul className={`space-y-0.5 rounded-md px-3 py-2 text-xs ${GAP_NOTE}`} data-testid="trace-gaps">
                {gaps.map((g) => (
                  <li key={g}>{g}</li>
                ))}
              </ul>
            ) : null}

            {trace.kind === "lot" ? <LotDetails lot={trace.lot} /> : <BatchDetails trace={trace} onLot={(id) => go("lot", id)} />}

            {trace.kind === "lot" ? (
              <section className="rounded-md border border-line bg-surface p-4" aria-labelledby="batches-heading">
                <h2 id="batches-heading" className="text-sm font-semibold text-fg-1">
                  Finished batches that used this lot
                </h2>
                {trace.batches.length === 0 ? (
                  <p className="mt-1 text-xs text-fg-muted">No batch has recorded this lot. Batches created before lot recording started show &quot;Lot usage not recorded&quot;.</p>
                ) : (
                  <table className="mt-2 min-w-full text-left text-xs" data-testid="trace-batches">
                    <thead className="bg-surface-muted text-[11px]">
                      <tr>
                        {["Batch", "Product", "Produced", "Qty used", "Remaining", "Expiration"].map((h) => (
                          <th key={h} className={th}>
                            {h}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {trace.batches.map((b) => (
                        <tr key={b.batch_id} className="group border-b border-line-soft">
                          <td className={td}>
                            <button type="button" onClick={() => go("batch", b.batch_id)} className="font-medium text-success-700 underline">
                              {b.batch_code}
                            </button>
                            <CopyButton text={b.batch_code} what="batch number" reveal="hover" />
                          </td>
                          <td className={td}>{b.product_name ?? "—"}</td>
                          <td className={td}>{b.production_date ? formatDate(b.production_date) : "—"}</td>
                          <td className={td}>{fmtQty(b.quantity_used)}</td>
                          <td className={td}>{b.remaining_qty}</td>
                          <td className={td}>{b.expiration_date ? <BatchExpTag date={b.expiration_date} /> : "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </section>
            ) : null}

            <section className="rounded-md border border-line bg-surface p-4" aria-labelledby="orders-heading">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 id="orders-heading" className="text-sm font-semibold text-fg-1">
                  Orders
                </h2>
                {showCustomers && trace.orders.length > 0 ? (
                  <button type="button" onClick={download} className="rounded-md border border-line-strong bg-surface px-3 py-1.5 text-xs font-medium text-fg-2 shadow-sm hover:bg-surface-muted">
                    Download CSV
                  </button>
                ) : null}
              </div>
              {showCustomers && customersState === "loading" ? <p className="mt-1 text-xs text-fg-muted">Loading customer details from Shopify…</p> : null}
              {showCustomers && (customersState === "failed" || unavailable > 0) ? (
                <p className="mt-1 text-xs text-warning-800" role="status">
                  Customer details couldn&apos;t be loaded for {customersState === "failed" ? trace.orders.length : unavailable} orders. Try again.{" "}
                  <button type="button" onClick={() => void loadCustomers()} className="font-medium underline">
                    Retry
                  </button>
                </p>
              ) : null}
              {trace.orders.length > MAX_ORDER_NAMES && showCustomers ? (
                <p className="mt-1 text-xs text-fg-muted">Customer details are loaded for the first {MAX_ORDER_NAMES} orders.</p>
              ) : null}
              {trace.orders.length === 0 ? (
                <p className="mt-1 text-xs text-fg-muted">No orders have taken units from {trace.kind === "lot" ? "these batches" : "this batch"}.</p>
              ) : (
                <OrdersTable
                  orders={trace.orders}
                  showCustomers={showCustomers}
                  customers={customers}
                  customersLoaded={customersState === "done" || customersState === "failed"}
                  retailByOrder={retailByOrder}
                  showRetail={trace.retail.visible}
                />
              )}
              <div className="mt-3 space-y-1 text-xs text-fg-muted" data-testid="retail-notes">
                <p>{RETAIL_NOTE}</p>
                {!trace.retail.visible && trace.retail.matched_count > 0 ? (
                  <p>
                    {trace.retail.matched_count} retail invoice{trace.retail.matched_count === 1 ? "" : "s"} matched. Retail access is needed to see them.
                  </p>
                ) : null}
                {trace.retail.ambiguous_count > 0 ? (
                  <p>
                    {trace.retail.ambiguous_count} order{trace.retail.ambiguous_count === 1 ? "" : "s"} matched more than one retail invoice, so none are shown for{" "}
                    {trace.retail.ambiguous_count === 1 ? "it" : "them"}.
                  </p>
                ) : null}
              </div>
            </section>
          </>
        ) : null}
      </div>
    </AuthGuard>
  );
}

function LotDetails({ lot }: { lot: TraceLot }) {
  return (
    <section className="rounded-md border border-line bg-surface p-4" aria-labelledby="lot-heading" data-testid="lot-details">
      <div className="flex flex-wrap items-center gap-2">
        <h2 id="lot-heading" className="text-sm font-semibold text-fg-1">
          Lot {lot.internal_lot_id}
        </h2>
        <CopyButton text={lot.internal_lot_id} what="lot number" />
        <span className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold leading-4 ${LOT_STATUS_CHIP[lot.status] ?? LOT_STATUS_CHIP.active}`}>{LOT_STATUS_LABEL[lot.status] ?? lot.status}</span>
      </div>
      <dl className="mt-2 grid gap-2 text-xs sm:grid-cols-3">
        <Item k="Material" v={lot.material_name ?? "—"} />
        <Item k="Supplier" v={lot.supplier_name ?? "—"} />
        <Item k="Supplier lot number" v={lot.supplier_lot_number ?? "No lot number"} />
        <Item k="Received" v={lot.received_at ? formatDate(lot.received_at) : "—"} />
        <Item k="Quantity received" v={`${fmtQty(lot.quantity_received)} ${lot.unit_at_receipt ?? ""}`.trim()} />
        <Item k="Expiration" v={lot.expiration_date ? formatDate(lot.expiration_date) : "None"} />
        <Item k="Retest" v={lot.retest_date ? formatDate(lot.retest_date) : "None"} />
        <div>
          <dt className="text-fg-subtle">COA</dt>
          <dd className="text-fg-1">
            {lot.coa_files.length ? (
              <FeatureLink feature="compliance.logs" href={`/compliance/logs/entries/${lot.lot_id}`} className="text-success-700 underline" fallback={<span>{lot.coa_files.map((f) => f.name).join(", ")}</span>}>
                {lot.coa_files.map((f) => f.name).join(", ")}
              </FeatureLink>
            ) : lot.coa_received ? (
              "Received (no file attached)"
            ) : (
              "None"
            )}
          </dd>
        </div>
        <div>
          <dt className="text-fg-subtle">Receiving Log</dt>
          <dd>
            <Link href={`/compliance/logs/entries/${lot.lot_id}`} className="text-success-700 underline">
              Open the receipt
            </Link>
          </dd>
        </div>
      </dl>
    </section>
  );
}

function BatchDetails({ trace, onLot }: { trace: Extract<TraceResult, { kind: "batch" }>; onLot: (id: string) => void }) {
  const b = trace.batch;
  return (
    <>
      <section className="rounded-md border border-line bg-surface p-4" aria-labelledby="batch-heading" data-testid="batch-details">
        <h2 id="batch-heading" className="text-sm font-semibold text-fg-1">
          Batch {b.batch_code}
          <CopyButton text={b.batch_code} what="batch number" className="ml-1" />
        </h2>
        <dl className="mt-2 grid gap-2 text-xs sm:grid-cols-3">
          <Item k="Product" v={b.product_name ?? "—"} />
          <Item k="Produced" v={b.production_date ? formatDate(b.production_date) : "—"} />
          <Item k="Quantity" v={String(b.initial_qty)} />
          <Item k="Remaining on hand" v={String(b.remaining_qty)} />
          <div>
            <dt className="text-fg-subtle">Expiration</dt>
            <dd className="text-fg-1">{b.expiration_date ? <BatchExpTag date={b.expiration_date} /> : "None"}</dd>
          </div>
        </dl>
      </section>
      <section className="rounded-md border border-line bg-surface p-4" aria-labelledby="lots-heading">
        <h2 id="lots-heading" className="text-sm font-semibold text-fg-1">
          Ingredient lots used
        </h2>
        {!b.lot_usage_recorded ? (
          <p className="mt-1 text-xs text-fg-muted" data-testid="lot-usage-not-recorded">
            Lot usage not recorded for this batch.
          </p>
        ) : (
          <table className="mt-2 min-w-full text-left text-xs" data-testid="trace-lots">
            <thead className="bg-surface-muted text-[11px]">
              <tr>
                {["Ingredient", "Lot", "Supplier lot number", "Supplier", "Qty used"].map((h) => (
                  <th key={h} className={th}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {trace.lots.map((l, i) => (
                <tr key={`${l.raw_material_id}-${l.lot_id ?? i}`} className="group border-b border-line-soft">
                  <td className={td}>{l.material_name ?? "—"}</td>
                  <td className={td}>
                    {l.recorded && l.lot_id ? (
                      <>
                        <button type="button" onClick={() => onLot(l.lot_id!)} className="font-medium text-success-700 underline">
                          {l.internal_lot_id}
                        </button>
                        <CopyButton text={l.internal_lot_id} what="lot number" reveal="hover" />
                      </>
                    ) : (
                      <span className="text-fg-muted">Lot not recorded</span>
                    )}
                  </td>
                  <td className={td}>{l.recorded ? l.supplier_lot_number ?? "No lot number" : "—"}</td>
                  <td className={td}>{l.recorded ? l.supplier_name ?? "—" : "—"}</td>
                  <td className={td}>
                    {fmtQty(l.quantity_used)} {l.quantity_used != null ? l.material_unit ?? "" : ""}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </>
  );
}

function Item({ k, v }: { k: string; v: string }) {
  return (
    <div>
      <dt className="text-fg-subtle">{k}</dt>
      <dd className="text-fg-1">{v}</dd>
    </div>
  );
}

function OrdersTable({
  orders,
  showCustomers,
  customers,
  customersLoaded,
  retailByOrder,
  showRetail,
}: {
  orders: TraceOrder[];
  showCustomers: boolean;
  customers: Map<string, TraceCustomer> | null;
  customersLoaded: boolean;
  retailByOrder: Map<string, TraceResult["retail"]["rows"]>;
  showRetail: boolean;
}) {
  const heads = ["Order", "Ship date", "Tracking", ...(showCustomers ? ["Customer", "Email", "City, state"] : []), "Batch", "Units"];
  return (
    <div className="mt-2 overflow-x-auto">
      <table className="min-w-full text-left text-xs" data-testid="trace-orders">
        <thead className="bg-surface-muted text-[11px]">
          <tr>
            {heads.map((h) => (
              <th key={h} className={th}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {orders.map((o) => {
            const key = normalizeOrderName(o.order_name) ?? "";
            const c = customersLoaded ? customerCells(customers?.get(key)) : null;
            const invoices = showRetail ? retailByOrder.get(key) ?? [] : [];
            return (
              <Fragment key={o.order_id}>
                <tr className="group border-b border-line-soft" data-testid="trace-order-row">
                  <td className={td}>
                    <FeatureLink feature="fulfillment.orders" href={`/fulfillments/${o.order_id}`} className="font-medium text-success-700 underline" fallback={<span className="font-medium">{o.order_name}</span>}>
                      {o.order_name}
                    </FeatureLink>
                  </td>
                  <td className={td}>{o.ship_date ? formatDate(o.ship_date) : "Not shipped"}</td>
                  <td className={td}>
                    {o.tracking_number ? (
                      o.tracking_url ? (
                        <a href={o.tracking_url} target="_blank" rel="noreferrer" className="text-success-700 underline">
                          {o.tracking_number}
                        </a>
                      ) : (
                        o.tracking_number
                      )
                    ) : (
                      "—"
                    )}
                  </td>
                  {showCustomers ? (
                    <>
                      <td className={td}>{c ? c.name || "—" : "…"}</td>
                      <td className={td}>
                        {c ? c.email || "—" : "…"}
                        {c && c.email && c.email.includes("@") ? <CopyButton text={c.email} what="customer email" reveal="hover" /> : null}
                      </td>
                      <td className={td}>{c ? (c.city === NOT_AVAILABLE || c.city === NOT_IN_SHOPIFY ? c.city : [c.city, c.state].filter(Boolean).join(", ") || "—") : "…"}</td>
                    </>
                  ) : null}
                  <td className={td}>{o.batches.map((b) => b.batch_code).join(", ")}</td>
                  <td className={td}>{o.units}</td>
                </tr>
                {invoices.map((inv) => (
                  <tr key={inv.invoice_number} className="border-b border-line-soft bg-surface-muted" data-testid="trace-invoice-row">
                    <td className={`${td} pl-6`} colSpan={heads.length}>
                      Retail invoice {inv.invoice_number}
                      <CopyButton text={inv.invoice_number} what="invoice number" reveal="hover" /> · {inv.retailer ?? "Retailer"} · {formatDate(inv.invoice_date)}{" "}
                      <span className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold leading-4 ml-1 ${MATCH_CHIP}`}>Matched by order number</span>
                    </td>
                  </tr>
                ))}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
