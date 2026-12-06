"use client";

/**
 * Raw Materials (Inventory > Raw Materials): a full-width items table with
 * search (every word, any order), 50 per page, the search and page kept in
 * the address (?q=, ?page=), and an Actions menu per row (Receive Stock,
 * Inventory Adjustment, Edit, Delete). Adjustments and new or edited items
 * open in popups; Recent adjustments is listed below. The inventory logic
 * (adjustment rows, on-hand and "Last count" updates, item validation,
 * delete) is the same as before, only moved into the popups.
 *
 * On order (remaining on open purchase order lines), the below-par tag and
 * the "Below par" filter (?par=below) use src/lib/poTracking.ts, the same
 * rule as the Alerts page Reorder section and the Alerts badge.
 */

import { FormEvent, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { AuthGuard } from "@/components/AuthGuard";
import { formatDate } from "@/lib/date";
import { useSupabase } from "@/components/InstantProvider";
import { useUrlParams } from "@/components/growth/useUrlParams";
import { MenuButton, useToast } from "@/components/growth/LibraryCaptions";
import { ConfirmDialog, Dialog } from "@/components/procurement/ProcurementForms";
import { matchesWordsInAnyOrder, naturalCompare, pageNumbers, paginate } from "@/lib/listFilters";
import { EmptyState } from "@/components/ui/EmptyState";
import { Skeleton } from "@/components/ui/Skeleton";
import { PageSizeSelect, RestoredFiltersLine, usePersistedFilters } from "@/components/ui/usePersistedFilters";
import { pageSizeOptions } from "@/lib/persistedFilters";
import { draftKey, useFormDraft } from "@/lib/useFormDraft";
import { isBelowPar, onOrderByMaterial, onOrderFor, parState, type TrackedLine } from "@/lib/poTracking";
import { OnOrderPopover, lastOrderedText } from "@/components/purchaseOrders/OnOrderPopover";
import { ParTag } from "@/components/purchaseOrders/ParTag";

/* eslint-disable @typescript-eslint/no-explicit-any -- inventory rows are untyped Supabase rows, as before */

type ItemForm = {
  id?: string;
  name: string;
  unit: string;
  cost_per_unit: number | "";
  quantity_on_hand: number | "";
  par_level: number | "";
};
type AdjustmentType = "purchase" | "usage" | "cycle_count" | "correction";

const PAGE_SIZE = 50;
const SIZE_OPTIONS = pageSizeOptions(PAGE_SIZE);
/** Remembered: the par switch and rows per page (never the search text or page). */
const FILTERS = {
  par: { default: "", allowed: ["", "below"], label: (v: string) => (v === "below" ? "Below par" : null) },
  size: { default: String(PAGE_SIZE), allowed: SIZE_OPTIONS.map(String), label: (v: string) => `${v} rows per page` },
} as const;
const inputClass =
  "w-full rounded-md border border-line-strong-cool bg-surface px-2 py-1.5 text-xs text-fg placeholder:text-fg-muted shadow-sm focus:border-emerald-600 focus:outline-none focus:ring-1 focus:ring-emerald-600 disabled:text-fg";
const labelClass = "mb-1 block text-xs font-medium text-fg";
const btn = "rounded-md border border-line-strong bg-surface px-3 py-1.5 text-xs font-medium text-fg hover:bg-surface-muted disabled:cursor-not-allowed disabled:opacity-70";
const btnPrimary = "rounded-md bg-emerald-700 px-3 py-1.5 text-xs font-medium text-white shadow-sm hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-70";

const TYPE_LABEL: Record<string, string> = {
  purchase: "Purchase",
  usage: "Usage",
  cycle_count: "Cycle count",
  correction: "Correction",
  receiving_log: "Receiving",
  receiving_log_correction: "Receiving correction",
};
export const fmtQty = (n: unknown) => {
  const v = Number(n);
  return Number.isFinite(v) ? v.toLocaleString("en-US", { maximumFractionDigits: 6 }) : "—";
};
const fmtDateTime = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString("en-US", { timeZone: "America/New_York", dateStyle: "medium", timeStyle: "short" }) : "—";

export default function InventoryPage() {
  return (
    <AuthGuard>
      <Suspense fallback={<p className="p-6 text-xs text-fg">Loading…</p>}>
        <RawMaterialsPage />
      </Suspense>
    </AuthGuard>
  );
}

function RawMaterialsPage() {
  const { user, supabase } = useSupabase();
  const userId = user?.id ?? null;
  const router = useRouter();
  const url = useUrlParams();
  const [items, setItems] = useState<any[]>([]);
  const [adjustments, setAdjustments] = useState<any[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [pageError, setPageError] = useState<string | null>(null);

  const [editing, setEditing] = useState<ItemForm | null>(null);
  const [adjusting, setAdjusting] = useState<any | null>(null);
  const [deleting, setDeleting] = useState<any | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [toastNode, toast] = useToast();
  const [trackedLines, setTrackedLines] = useState<TrackedLine[]>([]);

  // Search (debounced into the address) and page.
  const urlQ = url.get("q");
  const setUrl = url.set;
  const [search, setSearch] = useState(urlQ);
  const lastPushed = useRef(urlQ);
  useEffect(() => {
    if (search === lastPushed.current) return;
    const t = setTimeout(() => {
      lastPushed.current = search;
      setUrl({ q: search.trim() ? search : null, page: null });
    }, 250);
    return () => clearTimeout(t);
  }, [search, setUrl]);
  const q = urlQ;
  const pageParam = Number(url.get("page", "1")) || 1;
  const filters = usePersistedFilters("raw-materials", FILTERS);
  const belowParOnly = filters.values.par === "below";
  const pageSize = Number(filters.values.size) || PAGE_SIZE;

  // Loads once per signed-in user (a tab regaining focus never reloads it).
  useEffect(() => {
    if (!userId) return;
    const load = async () => {
      setIsLoading(true);
      const [{ data: itemData }, { data: adjData }] = await Promise.all([
        supabase.from("inventory_items").select("*").order("name", { ascending: true }),
        supabase.from("inventory_adjustments").select("*").order("created_at", { ascending: false }).limit(100),
      ]);
      setItems(itemData || []);
      setAdjustments(adjData || []);
      setIsLoading(false);
      // Open purchase order lines: fails soft (On order shows nothing, the table still works).
      try {
        const { data, error } = await supabase.rpc("po_lines_for_raw_materials");
        setTrackedLines(error ? [] : ((data ?? []) as TrackedLine[]));
      } catch {
        setTrackedLines([]);
      }
    };
    load();
  }, [userId, supabase]);

  const onOrder = useMemo(() => onOrderByMaterial(trackedLines, items.map((it: any) => ({ id: it.id, unit: it.unit }))), [trackedLines, items]);
  const parOf = (it: any) => parState(it.quantity_on_hand, it.par_level, onOrderFor(onOrder, it.id).quantity);
  const belowParCount = useMemo(
    () => items.filter((it: any) => isBelowPar(parState(it.quantity_on_hand, it.par_level, onOrderFor(onOrder, it.id).quantity))).length,
    [items, onOrder],
  );
  const filtered = useMemo(
    () =>
      items
        .filter((it) => matchesWordsInAnyOrder(it.name, q))
        .filter((it) => !belowParOnly || isBelowPar(parState(it.quantity_on_hand, it.par_level, onOrderFor(onOrder, it.id).quantity)))
        .sort((a, b) => naturalCompare(String(a.name), String(b.name))),
    [items, q, belowParOnly, onOrder],
  );
  const pg = paginate(filtered.length, pageParam, pageSize);
  const rows = filtered.slice(pg.from, pg.to);
  const goPage = (p: number) => url.set({ page: p > 1 ? String(p) : null });
  const clearSearch = () => {
    setSearch("");
    lastPushed.current = "";
    url.set({ q: null, page: null });
  };

  const adjustmentsList = useMemo(
    () =>
      adjustments.map((a: any) => {
        const it = items.find((i: any) => i.id === a.inventory_item);
        return { ...a, itemName: it?.name ?? "Unknown", unit: it?.unit ?? "" };
      }),
    [adjustments, items],
  );

  const refreshItems = async () => {
    const { data: refreshed } = await supabase.from("inventory_items").select("*").order("name", { ascending: true });
    setItems(refreshed || []);
  };

  // Existing delete behavior: BOM lines, adjustments, then the item.
  const confirmDelete = async () => {
    if (!user || !deleting) return;
    const item = deleting;
    setDeleteBusy(true);
    setDeleteError(null);
    try {
      const { error: bomError } = await supabase.from("bom_lines").delete().eq("inventory_item", item.id);
      if (bomError) throw bomError;
      const { error: adjError } = await supabase.from("inventory_adjustments").delete().eq("inventory_item", item.id);
      if (adjError) throw adjError;
      const { error } = await supabase.from("inventory_items").delete().eq("id", item.id);
      if (error) throw error;
      setItems((prev) => prev.filter((it: any) => it.id !== item.id));
      setAdjustments((prev) => prev.filter((a: any) => a.inventory_item !== item.id));
      setDeleting(null);
      toast(`Deleted ${item.name}`);
    } catch (err: any) {
      setDeleteError(err.message || "Failed to delete inventory item.");
    } finally {
      setDeleteBusy(false);
    }
  };

  return (
    <div className="mx-auto w-full max-w-[1600px] space-y-6 px-6">
      <header className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="mb-1 text-2xl font-semibold text-fg">Raw Materials</h1>
          <p className="text-sm text-fg">Manage materials, capture purchases and usage, and run cycle counts.</p>
        </div>
        <button
          type="button"
          onClick={() => setEditing({ name: "", unit: "", cost_per_unit: "", quantity_on_hand: 0, par_level: "" })}
          className={btnPrimary}
        >
          New Inventory Item
        </button>
      </header>
      {pageError && (
        <p className="text-xs text-danger-700" role="alert">
          {pageError}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <div className="relative w-full max-w-sm">
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search raw materials"
            aria-label="Search raw materials"
            className={`${inputClass} pr-8 py-2 text-sm`}
          />
          {search && (
            <button type="button" onClick={clearSearch} aria-label="Clear search" className="absolute right-2 top-1/2 -translate-y-1/2 px-1 text-sm text-fg">
              ✕
            </button>
          )}
        </div>
        <div className="flex items-center gap-1" role="group" aria-label="Filter by par level" data-testid="par-filter">
          {[
            { key: null, label: "All" },
            { key: "below", label: `Below par (${belowParCount})` },
          ].map((chip) => {
            const active = (chip.key === "below") === belowParOnly;
            return (
              <button
                key={chip.label}
                type="button"
                aria-pressed={active}
                onClick={() => filters.set({ par: chip.key, page: null })}
                className={`rounded-full border px-3 py-1 text-xs font-medium ${active ? "border-emerald-700 bg-emerald-700 text-white" : "border-line-strong bg-surface text-fg hover:bg-surface-muted"}`}
              >
                {chip.label}
              </button>
            );
          })}
        </div>
        {!isLoading && filtered.length > 0 && (
          <p className="text-xs text-fg" data-testid="showing">
            Showing {pg.from + 1} to {pg.to} of {filtered.length}
          </p>
        )}
      </div>

      <RestoredFiltersLine summary={filters.restored} onReset={filters.reset} />
      <section className="rounded-md border border-line bg-surface text-xs">
        <h2 className="px-4 pt-4 text-sm font-semibold text-fg">Inventory items</h2>
        {isLoading ? (
          <div className="p-4">
            <Skeleton variant="table" rows={10} columns={7} label="Loading items" />
          </div>
        ) : items.length === 0 ? (
          <EmptyState message="No inventory items yet. Add your first material to start tracking usage and cycle counts." />
        ) : filtered.length === 0 && belowParOnly && !q ? (
          <p className="p-4 text-sm text-fg" data-testid="no-below-par">
            Nothing is below par.{" "}
            <button type="button" onClick={() => filters.set({ par: null, page: null })} className="text-success-700 underline">
              Show all
            </button>
          </p>
        ) : filtered.length === 0 ? (
          <p className="p-4 text-sm text-fg" data-testid="no-match">
            No raw materials match &ldquo;{q}&rdquo;.{" "}
            <button type="button" onClick={clearSearch} className="text-success-700 underline">
              Clear search
            </button>
          </p>
        ) : (
          <div className="mt-2 max-lg:overflow-x-auto">
            <table className="min-w-full border-collapse text-left" data-testid="items-table">
              <thead>
                <tr className="text-[11px] text-fg">
                  {["Name", "QOH", "On order", "Cost per unit", "Par level", "Last count", "Actions"].map((h, i) => (
                    <th key={h} className={`sticky top-0 z-10 border-b border-line bg-surface-muted px-3 py-2 font-semibold ${i === 0 ? "left-0 z-20" : ""} ${i === 6 ? "text-right" : ""}`}>
                      {h === "Actions" ? <span>Actions</span> : h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((it: any) => (
                  <tr key={it.id} className="border-b border-line-soft text-fg" data-testid="item-row">
                    <td className="sticky left-0 bg-surface px-3 py-2 font-medium">{it.name}</td>
                    <td className="whitespace-nowrap px-3 py-2">
                      {fmtQty(it.quantity_on_hand)} {it.unit}
                      {(() => {
                        const st = parOf(it).state;
                        return st ? <ParTag state={st} /> : null;
                      })()}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2">
                      <OnOrderPopover name={it.name} unit={it.unit} onOrder={onOrderFor(onOrder, it.id)} />
                    </td>
                    <td className="whitespace-nowrap px-3 py-2">
                      {`${it.cost_per_unit} / ${it.unit}`}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2">{it.par_level != null ? `${fmtQty(it.par_level)} ${it.unit}` : "—"}</td>
                    <td className="whitespace-nowrap px-3 py-2">{it.last_count_date ? formatDate(it.last_count_date) : "Never"}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-right">
                      <MenuButton
                        label="Actions"
                        ariaLabel={`Actions for ${it.name}`}
                        items={[
                          { label: "Receive Stock", onSelect: () => router.push(`/compliance/logs/receiving/new?rawMaterialId=${it.id}`) },
                          { label: "Inventory Adjustment", onSelect: () => setAdjusting(it) },
                          {
                            label: "Edit",
                            onSelect: () =>
                              setEditing({
                                id: it.id,
                                name: it.name,
                                unit: it.unit,
                                cost_per_unit: it.cost_per_unit,
                                quantity_on_hand: it.quantity_on_hand,
                                par_level: it.par_level ?? "",
                              }),
                          },
                          { label: "Delete", danger: true, onSelect: () => { setDeleteError(null); setDeleting(it); } },
                        ]}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {!isLoading && filtered.length > 0 && (
          <div className="flex justify-end px-3 pt-2">
            <PageSizeSelect id="raw-materials-page-size" value={pageSize} options={SIZE_OPTIONS} onChange={(n) => filters.set({ size: String(n), page: null })} />
          </div>
        )}
        {pg.pages > 1 && (
          <nav className="flex flex-wrap items-center justify-center gap-1 p-3" aria-label="Pages" data-testid="pager">
            <button type="button" className={btn} onClick={() => goPage(pg.page - 1)} disabled={pg.page <= 1}>
              Previous
            </button>
            {pageNumbers(pg.page, pg.pages).map((n, i) =>
              n === "…" ? (
                <span key={`e${i}`} className="px-1 text-fg">
                  …
                </span>
              ) : (
                <button key={n} type="button" className={n === pg.page ? btnPrimary : btn} aria-current={n === pg.page ? "page" : undefined} onClick={() => goPage(n)}>
                  {n}
                </button>
              ),
            )}
            <button type="button" className={btn} onClick={() => goPage(pg.page + 1)} disabled={pg.page >= pg.pages}>
              Next
            </button>
          </nav>
        )}
      </section>

      <section className="rounded-md border border-line bg-surface p-4 text-xs">
        <h2 className="mb-2 text-sm font-semibold text-fg">Recent adjustments</h2>
        {adjustmentsList.length ? (
          <div className="max-lg:overflow-x-auto">
            <table className="min-w-full border-collapse text-left" data-testid="adjustments-table">
              <thead className="bg-surface-muted text-[11px] text-fg">
                <tr>
                  <th className="px-2 py-1.5 font-semibold">Date and time</th>
                  <th className="px-2 py-1.5 font-semibold">Item</th>
                  <th className="px-2 py-1.5 font-semibold">Type</th>
                  <th className="px-2 py-1.5 font-semibold">Delta</th>
                  <th className="px-2 py-1.5 font-semibold">Note</th>
                </tr>
              </thead>
              <tbody>
                {adjustmentsList.map((a: any) => (
                  <tr key={a.id} className="border-b align-top text-[11px] text-fg">
                    <td className="whitespace-nowrap px-2 py-1.5">{fmtDateTime(a.created_at)}</td>
                    <td className="px-2 py-1.5">{a.itemName}</td>
                    <td className="whitespace-nowrap px-2 py-1.5">{TYPE_LABEL[a.adjustment_type] ?? a.adjustment_type}</td>
                    <td className="whitespace-nowrap px-2 py-1.5">
                      {fmtQty(a.quantity_delta)} {a.unit}
                    </td>
                    <td className="whitespace-pre-wrap break-words px-2 py-1.5" data-testid="adjustment-note">
                      {a.note ?? ""}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="text-xs text-fg">Adjustments will appear here once they are recorded.</p>
        )}
      </section>

      {adjusting && (
        <AdjustmentDialog
          key={adjusting.id}
          item={adjusting}
          onClose={() => setAdjusting(null)}
          onSaved={(saved) => {
            setItems((prev) => prev.map((it: any) => (it.id === saved.item.id ? saved.item : it)));
            setAdjustments((prev) => [saved.adjustment, ...prev].slice(0, 100));
            setAdjusting(null);
            toast(`Saved adjustment for ${saved.item.name}`);
          }}
        />
      )}
      {editing && (
        <ItemDialog
          key={editing.id ?? "new"}
          initial={editing}
          items={items}
          lastOrdered={editing.id ? lastOrderedText(onOrderFor(onOrder, editing.id)) : null}
          onClose={() => setEditing(null)}
          onSaved={async (name) => {
            try {
              await refreshItems();
            } catch (e) {
              setPageError((e as Error).message);
            }
            setEditing(null);
            toast(`Saved ${name}`);
          }}
        />
      )}
      {deleting && (
        <ConfirmDialog title={`Delete ${deleting.name}?`} confirmLabel="Delete" busy={deleteBusy} error={deleteError} onConfirm={confirmDelete} onClose={() => setDeleting(null)}>
          <p>This will delete related adjustments and BOM lines that use this item.</p>
        </ConfirmDialog>
      )}
      {toastNode}
    </div>
  );
}

/** "Discard your changes?" before closing a popup with typed changes. */
function useGuardedClose(dirty: boolean, onClose: () => void) {
  const [asking, setAsking] = useState(false);
  const request = () => (dirty ? setAsking(true) : onClose());
  const bar = asking ? (
    <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-300 bg-amber-50 p-2 text-xs text-fg" role="alert">
      <span>Discard your changes?</span>
      <span className="flex gap-2">
        <button type="button" className={btn} onClick={() => setAsking(false)}>
          Keep editing
        </button>
        <button type="button" className={btnPrimary} onClick={onClose}>
          Discard
        </button>
      </span>
    </div>
  ) : null;
  return { request, bar };
}

function DraftBanner({ at, onDiscard }: { at: string; onDiscard: () => void }) {
  return (
    <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-md border border-sky-300 bg-sky-50 p-2 text-xs text-fg" role="status" data-testid="draft-banner">
      <span>Restored your unsaved draft from {fmtDateTime(at)}.</span>
      <button type="button" className={btn} onClick={onDiscard}>
        Discard draft
      </button>
    </div>
  );
}

/** The adjustment form for one fixed item (the same rules and writes as before). */
export function AdjustmentDialog({ item, onClose, onSaved }: { item: any; onClose: () => void; onSaved: (r: { item: any; adjustment: any }) => void }) {
  const { user, supabase } = useSupabase();
  const [adjustmentType, setAdjustmentType] = useState<AdjustmentType>("purchase");
  const [countedQty, setCountedQty] = useState<number | "">("");
  const [deltaQty, setDeltaQty] = useState<number | "">("");
  const [note, setNote] = useState("");
  const [adjError, setAdjError] = useState<string | null>(null);
  const [adjSaving, setAdjSaving] = useState(false);
  const state = { adjustmentType, countedQty, deltaQty, note };
  const dirty = countedQty !== "" || deltaQty !== "" || note !== "" || adjustmentType !== "purchase";
  const draft = useFormDraft(user ? draftKey(user.id, `inventory:adjust:${item.id}`) : null, state, {
    dirty,
    onRestore: (d) => {
      setAdjustmentType(d.adjustmentType ?? "purchase");
      setCountedQty(d.countedQty ?? "");
      setDeltaQty(d.deltaQty ?? "");
      setNote(d.note ?? "");
    },
  });
  const guard = useGuardedClose(dirty, () => {
    draft.clear();
    onClose();
  });
  const current = Number(item.quantity_on_hand);
  const next = adjustmentType === "cycle_count" ? (countedQty === "" ? null : Number(countedQty)) : deltaQty === "" ? null : current + Number(deltaQty);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!user) return;
    setAdjSaving(true);
    setAdjError(null);
    try {
      const now = new Date().toISOString();
      let quantity_delta = 0;
      let newOnHand = item.quantity_on_hand;
      let last_count_date: string | null | undefined = item.last_count_date;

      if (adjustmentType === "cycle_count") {
        if (countedQty === "") {
          setAdjError("Enter a counted quantity.");
          setAdjSaving(false);
          return;
        }
        quantity_delta = Number(countedQty) - Number(item.quantity_on_hand);
        newOnHand = Number(countedQty);
        last_count_date = now;
      } else {
        if (deltaQty === "") {
          setAdjError("Enter a quantity delta.");
          setAdjSaving(false);
          return;
        }
        quantity_delta = Number(deltaQty);
        newOnHand = Number(item.quantity_on_hand) + quantity_delta;
      }

      const { data: inserted, error } = await supabase
        .from("inventory_adjustments")
        .insert({
          inventory_item: item.id,
          adjustment_type: adjustmentType,
          quantity_delta,
          note: note || null,
          created_at: now,
          user_id: user.id,
        })
        .select("*")
        .single();
      if (error) throw error;

      const { error: updateError } = await supabase
        .from("inventory_items")
        .update({
          quantity_on_hand: newOnHand,
          last_count_date,
        })
        .eq("id", item.id);
      if (updateError) throw updateError;

      draft.finish();
      onSaved({
        item: { ...item, quantity_on_hand: newOnHand, last_count_date },
        adjustment: inserted ?? { id: `local-${now}`, inventory_item: item.id, adjustment_type: adjustmentType, quantity_delta, note: note || null, created_at: now },
      });
    } catch (err: any) {
      setAdjError(err.message || "Failed to record adjustment.");
    } finally {
      setAdjSaving(false);
    }
  };

  return (
    <Dialog title={`Inventory adjustment: ${item.name}`} onClose={guard.request}>
      {draft.restoredAt && <DraftBanner at={draft.restoredAt} onDiscard={() => { draft.clear(); setAdjustmentType("purchase"); setCountedQty(""); setDeltaQty(""); setNote(""); }} />}
      <form onSubmit={handleSubmit} className="space-y-3 text-xs text-fg" data-testid="adjustment-form">
        <p>
          On hand now: <span className="font-semibold">{fmtQty(item.quantity_on_hand)} {item.unit}</span>
        </p>
        <div>
          <label className={labelClass} htmlFor="adj-type">
            Adjustment type
          </label>
          <select id="adj-type" value={adjustmentType} onChange={(e) => setAdjustmentType(e.target.value as AdjustmentType)} className={inputClass}>
            <option value="purchase">Purchase</option>
            <option value="usage">Usage</option>
            <option value="cycle_count">Cycle count</option>
            <option value="correction">Correction</option>
          </select>
        </div>
        {adjustmentType === "cycle_count" ? (
          <div>
            <label className={labelClass} htmlFor="adj-counted">
              Counted quantity
            </label>
            <div className="flex items-center gap-2">
              <input id="adj-counted" type="number" value={countedQty} onChange={(e) => setCountedQty(e.target.value === "" ? "" : Number(e.target.value))} className={inputClass} />
              <span className="shrink-0">{item.unit}</span>
            </div>
            <p className="mt-1 text-[11px]">We will compute the delta from the current on-hand quantity.</p>
          </div>
        ) : (
          <div>
            <label className={labelClass} htmlFor="adj-delta">
              Quantity delta
            </label>
            <div className="flex items-center gap-2">
              <input id="adj-delta" type="number" value={deltaQty} onChange={(e) => setDeltaQty(e.target.value === "" ? "" : Number(e.target.value))} className={inputClass} />
              <span className="shrink-0">{item.unit}</span>
            </div>
            <p className="mt-1 text-[11px]">Positive values increase on-hand; negative values decrease on-hand.</p>
          </div>
        )}
        {next !== null && Number.isFinite(next) && (
          <p className="font-medium" data-testid="onhand-preview">
            On hand will go from {fmtQty(current)} to {fmtQty(next)} {item.unit}
          </p>
        )}
        {next !== null && next < 0 && (
          <p className="rounded-md border border-amber-300 bg-amber-50 p-2 text-[11px]" role="alert">
            This would leave the on-hand quantity below zero.
          </p>
        )}
        <div>
          <label className={labelClass} htmlFor="adj-note">
            Note (optional)
          </label>
          <textarea id="adj-note" rows={2} value={note} onChange={(e) => setNote(e.target.value)} className={inputClass} />
        </div>
        {adjError && (
          <p className="text-xs text-danger-700" role="alert">
            {adjError}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <button type="button" className={btn} onClick={guard.request}>
            Cancel
          </button>
          <button type="submit" disabled={adjSaving} className={btnPrimary}>
            {adjSaving ? "Saving…" : "Save adjustment"}
          </button>
        </div>
      </form>
      {guard.bar}
    </Dialog>
  );
}

/** New or edit inventory item (the same fields and validation as before). */
export function ItemDialog({
  initial,
  items,
  onClose,
  onSaved,
  lastOrdered = null,
}: {
  initial: ItemForm;
  items: any[];
  onClose: () => void;
  onSaved: (name: string) => void | Promise<void>;
  /** Read-only "Last ordered {date} from {supplier}" (Edit only). */
  lastOrdered?: string | null;
}) {
  const { user, supabase } = useSupabase();
  const [editing, setEditing] = useState<ItemForm>(initial);
  const [itemError, setItemError] = useState<string | null>(null);
  const [itemSaving, setItemSaving] = useState(false);
  const start = useRef(JSON.stringify(initial));
  const dirty = JSON.stringify(editing) !== start.current;
  const draft = useFormDraft(user ? draftKey(user.id, `inventory:item:${initial.id ?? "new"}`) : null, editing, {
    dirty,
    onRestore: (d) => setEditing({ ...d, id: initial.id }),
  });
  const guard = useGuardedClose(dirty, () => {
    draft.clear();
    onClose();
  });

  const handleItemSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!user) return;
    setItemSaving(true);
    setItemError(null);
    try {
      const duplicate = items.find((it: any) => it.name.trim().toLowerCase() === editing.name.trim().toLowerCase() && it.id !== editing.id);
      if (duplicate) {
        setItemError("An inventory item with this name already exists.");
        setItemSaving(false);
        return;
      }

      const payload: any = {
        name: editing.name.trim(),
        unit: editing.unit.trim(),
        cost_per_unit: Number(editing.cost_per_unit || 0),
        quantity_on_hand: Number(editing.quantity_on_hand || 0),
        par_level: editing.par_level === "" ? null : Number(editing.par_level),
      };

      if (editing.id) {
        const { error } = await supabase.from("inventory_items").update(payload).eq("id", editing.id);
        if (error) throw error;
      } else {
        const { error } = await supabase.from("inventory_items").insert({
          ...payload,
          last_count_date: null,
          user_id: user.id,
        });
        if (error) throw error;
      }
      draft.finish();
      await onSaved(payload.name);
    } catch (err: any) {
      setItemError(err.message || "Failed to save inventory item.");
    } finally {
      setItemSaving(false);
    }
  };

  const num = (k: "cost_per_unit" | "quantity_on_hand" | "par_level") => (e: React.ChangeEvent<HTMLInputElement>) =>
    setEditing({ ...editing, [k]: e.target.value === "" ? "" : Number(e.target.value) });

  return (
    <Dialog title={initial.id ? `Edit inventory item: ${initial.name}` : "New inventory item"} onClose={guard.request}>
      {draft.restoredAt && <DraftBanner at={draft.restoredAt} onDiscard={() => { draft.clear(); setEditing(initial); }} />}
      <form onSubmit={handleItemSubmit} className="space-y-3 text-xs text-fg" data-testid="item-form">
        <div className="grid gap-2 sm:grid-cols-2">
          <div>
            <label className={labelClass} htmlFor="item-name">
              Name
            </label>
            <input id="item-name" type="text" required value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} className={inputClass} />
          </div>
          <div>
            <label className={labelClass} htmlFor="item-unit">
              Unit (e.g. g, kg, bottle)
            </label>
            <input id="item-unit" type="text" required value={editing.unit} onChange={(e) => setEditing({ ...editing, unit: e.target.value })} className={inputClass} />
          </div>
          <div>
            <label className={labelClass} htmlFor="item-cost">
              Cost per unit
            </label>
            <input id="item-cost" type="number" value={editing.cost_per_unit} onChange={num("cost_per_unit")} className={inputClass} />
          </div>
          <div>
            <label className={labelClass} htmlFor="item-qoh">
              Quantity on hand
            </label>
            <input id="item-qoh" type="number" value={editing.quantity_on_hand} onChange={num("quantity_on_hand")} className={inputClass} />
          </div>
          <div>
            <label className={labelClass} htmlFor="item-par">
              Par level (optional)
            </label>
            <input id="item-par" type="number" value={editing.par_level} onChange={num("par_level")} className={inputClass} />
          </div>
        </div>
        {lastOrdered ? (
          <p className="text-xs text-fg-muted" data-testid="last-ordered">
            {lastOrdered}
          </p>
        ) : null}
        {itemError && (
          <p className="text-xs text-danger-700" role="alert">
            {itemError}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <button type="button" className={btn} onClick={guard.request}>
            Cancel
          </button>
          <button type="submit" disabled={itemSaving} className={btnPrimary}>
            {itemSaving ? "Saving…" : "Save item"}
          </button>
        </div>
      </form>
      {guard.bar}
    </Dialog>
  );
}
