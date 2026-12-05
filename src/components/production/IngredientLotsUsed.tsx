"use client";

import { useEffect, useMemo, useState } from "react";
import { formatDate } from "@/lib/date";

/* eslint-disable @typescript-eslint/no-explicit-any -- Supabase client */
type Sb = any;

export type LotRowInput = { product_id: string; raw_material_id: string; lot_id: string | null; quantity_used: number | null };

type ActiveLot = { lot_id: string; internal_lot_id: string; supplier_lot_number: string | null; raw_material_id: string; received_at: string; expiration_date: string | null };
type Choice = { lotId: string; qty: string };

export const SKIP = "";

/** One BOM ingredient per row, per product batch (distinct raw materials, in BOM order). */
export function bomIngredients(bomLines: Array<{ product: string; inventory_item: string | null }>, productId: string): string[] {
  const out: string[] = [];
  for (const l of bomLines) if (l.product === productId && l.inventory_item && !out.includes(l.inventory_item)) out.push(l.inventory_item);
  return out;
}

/** The rows to send: one per ingredient; a skipped one is recorded as "Lot not recorded" (no lot). */
export function lotRowsFrom(choices: Record<string, Record<string, Choice>>): LotRowInput[] {
  const rows: LotRowInput[] = [];
  for (const [productId, byMaterial] of Object.entries(choices)) {
    for (const [materialId, c] of Object.entries(byMaterial)) {
      const q = c.qty.trim();
      rows.push({ product_id: productId, raw_material_id: materialId, lot_id: c.lotId || null, quantity_used: q === "" ? null : Number(q) });
    }
  }
  return rows;
}

/**
 * "Ingredient lots used" for each batch being created: a dropdown of that
 * ingredient's active lots, oldest first, with the oldest chosen; "Skip,
 * lot not recorded" leaves it unrecorded (the batch still saves). Quantity
 * used is optional. Never changes how raw materials are deducted.
 */
export function IngredientLotsUsed({
  supabase,
  lines,
  bomLines,
  items,
  onChange,
}: {
  supabase: Sb;
  lines: Array<{ productId: string; productName: string }>;
  bomLines: Array<{ product: string; inventory_item: string | null }>;
  items: Array<{ id: string; name: string; unit: string | null }>;
  onChange: (rows: LotRowInput[], error: string | null) => void;
}) {
  const itemById = useMemo(() => new Map(items.map((i) => [i.id, i])), [items]);
  const materialIds = useMemo(() => [...new Set(lines.flatMap((l) => bomIngredients(bomLines, l.productId)))], [lines, bomLines]);
  const [lots, setLots] = useState<ActiveLot[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [choices, setChoices] = useState<Record<string, Record<string, Choice>>>({});

  useEffect(() => {
    let alive = true;
    (async () => {
      if (!materialIds.length) {
        if (alive) setLots([]);
        return;
      }
      const { data, error } = await supabase
        .from("ingredient_lot_current")
        .select("lot_id, internal_lot_id, supplier_lot_number, raw_material_id, received_at, expiration_date")
        .in("raw_material_id", materialIds)
        .eq("status", "active")
        .order("received_at", { ascending: true });
      if (!alive) return;
      const list = error ? [] : ((data ?? []) as ActiveLot[]);
      if (error) setLoadError("Couldn't load ingredient lots. The batches can still be created; lot usage won't be recorded.");
      setLots(list);
      // Prefill the oldest active lot for each ingredient.
      const init: Record<string, Record<string, Choice>> = {};
      for (const l of lines) {
        init[l.productId] = {};
        for (const m of bomIngredients(bomLines, l.productId)) {
          init[l.productId][m] = { lotId: error ? SKIP : list.find((x) => x.raw_material_id === m)?.lot_id ?? SKIP, qty: "" };
        }
      }
      setChoices(init);
    })();
    return () => {
      alive = false;
    };
  }, [supabase, materialIds, lines, bomLines]);

  useEffect(() => {
    const bad = Object.values(choices).some((byM) => Object.values(byM).some((c) => c.qty.trim() !== "" && !(Number(c.qty) >= 0)));
    onChange(lots === null || loadError ? [] : lotRowsFrom(choices), bad ? "Quantity used must be a number, 0 or more." : null);
  }, [choices, lots, loadError, onChange]);

  const set = (productId: string, materialId: string, patch: Partial<Choice>) =>
    setChoices((prev) => ({ ...prev, [productId]: { ...prev[productId], [materialId]: { ...prev[productId][materialId], ...patch } } }));

  if (lots === null) return <p className="mt-3 text-xs text-fg">Loading ingredient lots…</p>;

  return (
    <div className="mt-3 space-y-3" data-testid="lots-used">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-fg-subtle">Ingredient lots used (optional)</h3>
      {loadError ? (
        <p className="text-xs text-warning-800" role="status">
          {loadError}
        </p>
      ) : null}
      {lines.map((line) => {
        const ingredients = bomIngredients(bomLines, line.productId);
        return (
          <fieldset key={line.productId} className="rounded-md border border-line p-2">
            <legend className="px-1 text-xs font-medium text-fg-1">{line.productName}</legend>
            {ingredients.length === 0 ? <p className="text-xs text-fg-muted">No ingredients in this product&apos;s BOM.</p> : null}
            {ingredients.map((m) => {
              const item = itemById.get(m);
              const options = lots.filter((x) => x.raw_material_id === m);
              const c = choices[line.productId]?.[m] ?? { lotId: SKIP, qty: "" };
              const name = item?.name ?? "Ingredient";
              return (
                <div key={m} className="mt-1 grid grid-cols-[1fr_auto] items-end gap-2" data-testid={`lot-row-${line.productName}-${name}`}>
                  <label className="text-[11px] text-fg-2">
                    {name}
                    <select
                      value={c.lotId}
                      onChange={(e) => set(line.productId, m, { lotId: e.target.value })}
                      disabled={!!loadError}
                      className="mt-0.5 w-full rounded-md border border-line-strong bg-surface px-2 py-1 text-xs text-fg"
                    >
                      {options.map((o) => (
                        <option key={o.lot_id} value={o.lot_id}>
                          {o.internal_lot_id}
                          {o.supplier_lot_number ? ` (supplier lot ${o.supplier_lot_number})` : " (no lot number)"} · received {formatDate(o.received_at)}
                          {o.expiration_date ? ` · exp ${formatDate(o.expiration_date)}` : ""}
                        </option>
                      ))}
                      <option value={SKIP}>Skip, lot not recorded</option>
                    </select>
                  </label>
                  <label className="text-[11px] text-fg-2">
                    Qty used{item?.unit ? ` (${item.unit})` : ""}
                    <input
                      type="number"
                      min={0}
                      inputMode="decimal"
                      value={c.qty}
                      onChange={(e) => set(line.productId, m, { qty: e.target.value })}
                      disabled={!!loadError}
                      aria-label={`Quantity of ${name} used for ${line.productName}`}
                      className="mt-0.5 w-24 rounded-md border border-line-strong bg-surface px-2 py-1 text-xs text-fg"
                    />
                  </label>
                  {c.lotId === SKIP ? <p className="col-span-2 text-[11px] text-fg-muted">Lot not recorded</p> : null}
                </div>
              );
            })}
          </fieldset>
        );
      })}
    </div>
  );
}
