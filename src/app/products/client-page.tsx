"use client";

import { HistoryButton } from "@/components/activity/HistoryButton";
import { Skeleton } from "@/components/ui/Skeleton";
import { RestoredFiltersLine, usePersistedFilters } from "@/components/ui/usePersistedFilters";
import { useDirtySince, useUnsavedChangesGuard } from "@/components/ui/useUnsavedChangesGuard";
import { FormEvent, Suspense, useEffect, useMemo, useState } from "react";
import { AuthGuard } from "@/components/AuthGuard";
import { useSupabase } from "@/components/InstantProvider";
import { logSupabaseMutationError } from "@/lib/supabaseMutationDebug";
import { useUrlParams } from "@/components/growth/useUrlParams";
import { businessCounts, businessFromParam, businessOf, filterProductsByBusiness, matchesWordsInAnyOrder, type Business } from "@/lib/listFilters";

type ProductForm = {
  id?: string;
  name: string;
  unit: string;
  is_microgreen: boolean;
  microgreen_id: string;
  sale_price_per_unit: number | "";
  shelf_life_days: number | "";
  notes: string;
  target_batch_size: number | "";
  target_batch_unit: string;
};

type BomForm = {
  id?: string;
  line_type: "inventory_item" | "raw_microgreen" | "dried_microgreen" | "packaging";
  inventory_item_id: string;
  microgreen_id: string;
  freeze_dryer_profile_id: string;
  qty_per_unit: number | "";
  unit_label: string;
  sale_price: number | "";
  notes: string;
};

export default function ProductsPage() {
  return (
    <Suspense fallback={<p className="p-6 text-xs text-fg">Loading…</p>}>
      <ProductsPageInner />
    </Suspense>
  );
}

const BUSINESS_TABS: Array<{ key: Business; label: string }> = [
  { key: "all", label: "All" },
  { key: "botaniqals", label: "BotanIQals" },
  { key: "minileaf", label: "MiniLeaf" },
];
/** Remembered: the business switch (never the product search). */
const FILTERS = {
  business: { default: "all", allowed: ["all", "botaniqals", "minileaf"], label: (v: string) => `Business ${BUSINESS_TABS.find((t) => t.key === v)?.label ?? v}` },
} as const;

function ProductsPageInner() {
  const { user, supabase } = useSupabase();
  // Business switch (?business=) and product search, above the Products list.
  const url = useUrlParams();
  const filters = usePersistedFilters("products", FILTERS);
  const business = businessFromParam(filters.values.business);
  const [productSearch, setProductSearch] = useState("");
  const [products, setProducts] = useState<any[]>([]);
  const [microgreens, setMicrogreens] = useState<any[]>([]);
  const [items, setItems] = useState<any[]>([]);
  const [profiles, setProfiles] = useState<any[]>([]);
  const [bomLines, setBomLines] = useState<any[]>([]);
  const [isLoading, setIsLoading] = useState(true);

  const [editing, setEditing] = useState<ProductForm | null>(null);
  const [productError, setProductError] = useState<string | null>(null);
  const [productSaving, setProductSaving] = useState(false);

  // ?product= (from global search) opens that product's details.
  const [selectedProductId, setSelectedProductId] = useState<string>(() => url.get("product"));
  const [bomEditing, setBomEditing] = useState<BomForm | null>(null);
  const [bomError, setBomError] = useState<string | null>(null);
  const [bomSaving, setBomSaving] = useState(false);
  // Leaving the page with the product or BOM line form changed asks first.
  const productDirty = useDirtySince(editing, editing ? (editing.id ?? "new") : null);
  const bomDirty = useDirtySince(bomEditing, bomEditing ? String((bomEditing as { id?: string }).id ?? "new") : null);
  const guard = useUnsavedChangesGuard((productDirty && !productSaving) || (bomDirty && !bomSaving));

  const [variants, setVariants] = useState<any[]>([]);
  const [variantEditing, setVariantEditing] = useState<{
    id?: string;
    name: string;
    size_oz: number | "";
    sku: string;
    sale_price: number | "";
    unit_cost: number | "";
    is_active: boolean;
  } | null>(null);
  const [variantError, setVariantError] = useState<string | null>(null);
  const [variantSaving, setVariantSaving] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<any | null>(null);
  const [deleteImpact, setDeleteImpact] = useState<{
    inProgressCycleCount: number;
    affectedMappings: { id: string; lineitem_name: string }[];
    formulationProductId: string | null;
    referencingSops: { id: string; title: string }[];
  } | null>(null);
  const [deleteImpactLoading, setDeleteImpactLoading] = useState(false);
  const [deleteConfirmText, setDeleteConfirmText] = useState("");
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    if (!user) return;
    const load = async () => {
      setIsLoading(true);
      const [p, m, i, b, fdp, v] = await Promise.all([
        supabase
          .from("products")
          .select("*")
          .is("deleted_at", null)
          .order("name", { ascending: true }),
        supabase
          .from("microgreens")
          .select("*")
          .order("name", { ascending: true }),
        supabase
          .from("inventory_items")
          .select("*")
          .order("name", { ascending: true }),
        supabase
          .from("bom_lines")
          .select("*"),
        supabase
          .from("freeze_dryer_profiles")
          .select("*")
          .order("name", { ascending: true }),
        supabase
          .from("product_variants")
          .select("*"),
      ]);
      if (p.error || m.error || i.error || b.error || fdp.error || v.error) {
        setProductError(
          [
            p.error?.message,
            m.error?.message,
            i.error?.message,
            b.error?.message,
            fdp.error?.message,
            v.error?.message,
          ]
            .filter(Boolean)
            .join(" | "),
        );
      }
      setProducts(p.data || []);
      setMicrogreens(m.data || []);
      setItems(i.data || []);
      setBomLines(b.data || []);
      setProfiles(fdp.data || []);
      setVariants((v.data || []) as any[]);
      setIsLoading(false);
    };
    load();
    // Loads once per signed-in user (a tab regaining focus never reloads it).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id, supabase]);

  const counts = useMemo(() => businessCounts(products), [products]);
  const visibleProducts = useMemo(
    () => filterProductsByBusiness(products, business).filter((p) => matchesWordsInAnyOrder(p.name, productSearch)),
    [products, business, productSearch],
  );
  const clearProductFilters = () => {
    setProductSearch("");
    filters.set({ business: null });
  };

  const productVariants = selectedProductId
    ? variants.filter((v: any) => v.product_id === selectedProductId)
    : [];

  const selectedProduct = products.find((p: any) => p.id === selectedProductId);

  const handleNewProduct = () => {
    setProductError(null);
    setEditing({
      name: "",
      unit: "",
      is_microgreen: false,
      microgreen_id: "",
      sale_price_per_unit: "",
      shelf_life_days: "",
      notes: "",
      target_batch_size: "",
      target_batch_unit: "",
    });
  };

  const handleEditProduct = (p: any) => {
    setProductError(null);
    setEditing({
      id: p.id,
      name: p.name,
      unit: p.unit,
      is_microgreen: Boolean(p.is_microgreen),
      microgreen_id: p.microgreen ?? "",
      sale_price_per_unit: p.sale_price_per_unit ?? "",
      shelf_life_days: p.shelf_life_days ?? "",
      notes: p.notes ?? "",
      target_batch_size: p.target_batch_size ?? "",
      target_batch_unit: p.target_batch_unit ?? "",
    });
  };

  // Archiving a product is a soft delete (products.deleted_at) — it just
  // hides the product everywhere, nothing historical (bom_lines,
  // production_targets, past cycles) is touched or removed, so existing
  // production history keeps resolving correctly. Opens an impact-review
  // modal rather than deleting immediately.
  const handleOpenDeleteModal = async (p: any) => {
    if (!user) return;
    setDeleteError(null);
    setDeleteConfirmText("");
    setDeleteTarget(p);
    setDeleteImpact(null);
    setDeleteImpactLoading(true);
    try {
      const { data: targets, error: targetsError } = await supabase
        .from("production_targets")
        .select("production_cycle")
        .eq("product", p.id);
      if (targetsError) throw targetsError;
      const cycleIds = Array.from(
        new Set((targets || []).map((t: any) => t.production_cycle).filter(Boolean)),
      );
      let inProgressCycleCount = 0;
      if (cycleIds.length > 0) {
        const { data: cycles, error: cyclesError } = await supabase
          .from("production_cycles")
          .select("id, status")
          .in("id", cycleIds)
          .neq("status", "completed");
        if (cyclesError) throw cyclesError;
        inProgressCycleCount = (cycles || []).length;
      }

      const { data: mappings, error: mappingsError } = await supabase
        .from("variant_component_map")
        .select("id, lineitem_name, components");
      if (mappingsError) throw mappingsError;
      const affectedMappings = (mappings || [])
        .filter((m: any) => (m.components || []).some((c: any) => c.product_id === p.id))
        .map((m: any) => ({ id: m.id, lineitem_name: m.lineitem_name }));

      const { data: formulationProduct } = await supabase
        .from("formulation_products")
        .select("id")
        .eq("product_id", p.id)
        .is("deleted_at", null)
        .maybeSingle();

      // SOPs whose current version has a formula table for this product.
      // They keep their last published tables; nothing is changed in them.
      let referencingSops: { id: string; title: string }[] = [];
      const { data: sopRefs } = await supabase
        .from("sop_formula_refs")
        .select("sop_id")
        .eq("product_id", p.id)
        .eq("active", true);
      const sopIds = Array.from(new Set((sopRefs || []).map((r: any) => r.sop_id)));
      if (sopIds.length > 0) {
        const { data: sopRows } = await supabase.from("sops").select("id, title").in("id", sopIds).is("archived_at", null);
        referencingSops = (sopRows || []) as { id: string; title: string }[];
      }

      setDeleteImpact({
        inProgressCycleCount,
        affectedMappings,
        formulationProductId: formulationProduct?.id ?? null,
        referencingSops,
      });
    } catch (err: any) {
      setDeleteError(err.message || "Failed to check this product's usage before deleting.");
    } finally {
      setDeleteImpactLoading(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!user || !deleteTarget || !deleteImpact) return;
    if (deleteImpact.inProgressCycleCount > 0) return;
    if (deleteConfirmText.trim() !== deleteTarget.name) {
      setDeleteError("Type the product's exact name to confirm.");
      return;
    }
    setDeleting(true);
    setDeleteError(null);
    try {
      const nowIso = new Date().toISOString();

      // 1) Back up, then strip, any variant mapping components that point
      //    at this product — reversible via deleted_mapping_components.
      if (deleteImpact.affectedMappings.length > 0) {
        const { data: mappings, error: mappingsError } = await supabase
          .from("variant_component_map")
          .select("id, lineitem_name, components")
          .in("id", deleteImpact.affectedMappings.map((m) => m.id));
        if (mappingsError) throw mappingsError;

        for (const mapping of mappings || []) {
          const components = (mapping.components || []) as { product_id: string; qty_per_unit: number }[];
          const removed = components.filter((c) => c.product_id === deleteTarget.id);
          const remaining = components.filter((c) => c.product_id !== deleteTarget.id);
          if (removed.length === 0) continue;

          const { error: backupError } = await supabase.from("deleted_mapping_components").insert(
            removed.map((c) => ({
              product_id: deleteTarget.id,
              mapping_id: mapping.id,
              qty_per_unit: c.qty_per_unit,
            })),
          );
          if (backupError) throw backupError;

          if (remaining.length === 0) {
            // No components left — this mapping no longer resolves to
            // anything. Drop it and surface the line item as needing
            // re-mapping right away rather than waiting for the next
            // sales import to notice.
            const { error: deleteMappingError } = await supabase
              .from("variant_component_map")
              .delete()
              .eq("id", mapping.id);
            if (deleteMappingError) throw deleteMappingError;

            const { error: unmappedError } = await supabase
              .from("unmapped_line_items")
              .upsert(
                { lineitem_name: mapping.lineitem_name, first_seen_at: nowIso, order_count: 0 },
                { onConflict: "lineitem_name", ignoreDuplicates: true },
              );
            if (unmappedError) throw unmappedError;
          } else {
            const { error: updateMappingError } = await supabase
              .from("variant_component_map")
              .update({ components: remaining })
              .eq("id", mapping.id);
            if (updateMappingError) throw updateMappingError;
          }
        }
      }

      // 2) Soft-delete the linked formulation product, if any.
      if (deleteImpact.formulationProductId) {
        const { error: fpError } = await supabase
          .from("formulation_products")
          .update({ deleted_at: nowIso })
          .eq("id", deleteImpact.formulationProductId);
        if (fpError) throw fpError;
      }

      // 3) Soft-delete the product itself. bom_lines, production_targets,
      //    and past cycles are left exactly as they were.
      const { error } = await supabase
        .from("products")
        .update({ deleted_at: nowIso })
        .eq("id", deleteTarget.id);
      if (error) throw error;

      setProducts((prev) => prev.filter((prod: any) => prod.id !== deleteTarget.id));
      if (selectedProductId === deleteTarget.id) {
        setSelectedProductId("");
        setBomEditing(null);
      }
      if (editing && editing.id === deleteTarget.id) {
        setEditing(null);
      }
      setDeleteTarget(null);
      setDeleteImpact(null);
    } catch (err: any) {
      setDeleteError(err.message || "Failed to delete product.");
    } finally {
      setDeleting(false);
    }
  };

  const handleProductSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!user || !editing) return;
    setProductSaving(true);
    setProductError(null);
    try {
      const duplicate = products.find(
        (p: any) =>
          p.name.trim().toLowerCase() === editing.name.trim().toLowerCase() &&
          p.id !== editing.id
      );
      if (duplicate) {
        setProductError(
          "A product with this name already exists."
        );
        setProductSaving(false);
        return;
      }

      if (editing.is_microgreen && !editing.microgreen_id) {
        setProductError("Microgreen products must have a microgreen selected.");
        setProductSaving(false);
        return;
      }
      const payload: any = {
        name: editing.name.trim(),
        unit: editing.unit.trim(),
        is_microgreen: editing.is_microgreen,
        microgreen: editing.is_microgreen ? editing.microgreen_id || null : null,
        sale_price_per_unit: editing.is_microgreen
          ? null
          : Number(editing.sale_price_per_unit || 0),
        shelf_life_days:
          editing.shelf_life_days === ""
            ? null
            : Number(editing.shelf_life_days),
        notes: editing.notes || null,
        target_batch_size:
          editing.target_batch_size === ""
            ? null
            : Number(editing.target_batch_size),
        target_batch_unit: editing.target_batch_unit || null,
      };

      if (editing.id) {
        const { data: updated, error } = await supabase
          .from("products")
          .update(payload)
          .eq("id", editing.id)
          .select("id, target_batch_size, target_batch_unit")
          .maybeSingle();
        if (error) {
          throw new Error(
            logSupabaseMutationError(
              {
                table: "products",
                operation: "update",
                userId: user.id,
                payload,
                match: { id: editing.id },
              },
              error,
            ),
          );
        }
        if (!updated) {
          throw new Error(
            "Save did not update any rows. This usually means the product row was not matched (user_id/id mismatch) or an RLS policy blocked the update.",
          );
        }
      } else {
        const { data, error } = await supabase
          .from("products")
          .insert({
            ...payload,
            user_id: user.id,
          })
          .select("id")
          .maybeSingle();
        if (error) {
          throw new Error(
            logSupabaseMutationError(
              {
                table: "products",
                operation: "insert",
                userId: user.id,
                payload: { ...payload, user_id: user.id },
              },
              error,
            ),
          );
        }
        if (data) {
          setSelectedProductId(data.id);
        }
      }
      const { data: refreshed, error: refreshError } = await supabase
        .from("products")
        .select("*")
        .is("deleted_at", null)
        .order("name", { ascending: true });
      if (refreshError) {
        throw new Error(
          logSupabaseMutationError(
            {
              table: "products",
              operation: "select",
              userId: user.id,
              match: {},
            },
            refreshError,
          ),
        );
      }
      setProducts(refreshed || []);
      setEditing(null);
    } catch (err: any) {
      setProductError(err.message || "Failed to save product.");
    } finally {
      setProductSaving(false);
    }
  };

  const productBomLines = useMemo(
    () =>
      bomLines.filter((b: any) => b.product === selectedProductId).map((b) => {
        const item = items.find((i: any) => i.id === b.inventory_item);
        const mg = microgreens.find((m: any) => m.id === b.microgreen_id);
        const profile = profiles.find(
          (p: any) => p.id === b.freeze_dryer_profile_id
        );
        let materialName = b.material_name_snapshot;
        if (!materialName) {
          if (item) materialName = item.name;
          else if (mg) materialName = mg.name;
        }
        return {
          ...b,
          itemName: materialName ?? "Unknown",
          itemUnit: b.unit_label,
          microgreenName: mg?.name ?? null,
          profileName: profile?.name ?? null,
        };
      }),
    [bomLines, items, microgreens, profiles, selectedProductId]
  );

  const handleNewBom = () => {
    if (!selectedProductId) return;
    setBomError(null);
    setBomEditing({
      line_type: "inventory_item",
      inventory_item_id: "",
      microgreen_id: "",
      freeze_dryer_profile_id: "",
      qty_per_unit: "",
      unit_label: "",
      sale_price: "",
      notes: "",
    });
  };

  const handleBomItemChange = (inventory_item_id: string) => {
    const item = items.find((i: any) => i.id === inventory_item_id);
    setBomEditing((prev) =>
      prev
        ? {
            ...prev,
            line_type: prev.line_type ?? "inventory_item",
            inventory_item_id,
            unit_label: item?.unit ?? "",
          }
        : {
            line_type: "inventory_item",
            inventory_item_id,
            microgreen_id: "",
            freeze_dryer_profile_id: "",
            qty_per_unit: "",
            unit_label: item?.unit ?? "",
            sale_price: "",
            notes: "",
          }
    );
  };

  const handleBomSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!user || !selectedProductId || !bomEditing) return;
    setBomSaving(true);
    setBomError(null);
    try {
      const item =
        bomEditing.line_type === "inventory_item" ||
        bomEditing.line_type === "packaging"
          ? items.find((i: any) => i.id === bomEditing.inventory_item_id)
          : null;
      if (
        (bomEditing.line_type === "inventory_item" ||
          bomEditing.line_type === "packaging") &&
        !item
      ) {
        setBomError("Select an inventory/packaging item.");
        setBomSaving(false);
        return;
      }
      if (item && bomEditing.unit_label.trim() !== item.unit.trim()) {
        setBomError(
          `Unit must match the inventory item's unit exactly (expected '${item.unit}').`
        );
        setBomSaving(false);
        return;
      }
      if (
        (bomEditing.line_type === "raw_microgreen" ||
          bomEditing.line_type === "dried_microgreen") &&
        !bomEditing.microgreen_id
      ) {
        setBomError("Select a microgreen for this BOM line.");
        setBomSaving(false);
        return;
      }
      if (
        (bomEditing.line_type === "raw_microgreen" ||
          bomEditing.line_type === "dried_microgreen") &&
        !bomEditing.unit_label?.trim()
      ) {
        setBomError("Enter a unit (e.g. oz or g) for microgreen quantity.");
        setBomSaving(false);
        return;
      }
      const isVariantLine =
        selectedProduct?.is_microgreen &&
        bomEditing.line_type === "raw_microgreen";
      if (isVariantLine && bomEditing.sale_price === "") {
        setBomError("Enter a sale price for this variant.");
        setBomSaving(false);
        return;
      }
      const payload: any = {
        product: selectedProductId,
        line_type: bomEditing.line_type,
        inventory_item:
          bomEditing.line_type === "inventory_item" ||
          bomEditing.line_type === "packaging"
            ? bomEditing.inventory_item_id || null
            : null,
        microgreen_id:
          bomEditing.line_type === "raw_microgreen" ||
          bomEditing.line_type === "dried_microgreen"
            ? bomEditing.microgreen_id || null
            : null,
        freeze_dryer_profile_id:
          bomEditing.line_type === "dried_microgreen"
            ? bomEditing.freeze_dryer_profile_id || null
            : null,
        qty_per_unit: Number(bomEditing.qty_per_unit || 0),
        unit_label: bomEditing.unit_label.trim(),
        sale_price: isVariantLine
          ? Number(bomEditing.sale_price || 0)
          : null,
        material_name_snapshot:
          item?.name ||
          microgreens.find((m: any) => m.id === bomEditing.microgreen_id)?.name ||
          null,
        notes: bomEditing.notes || null,
      };

      if (bomEditing.id) {
        const { data: updated, error } = await supabase
          .from("bom_lines")
          .update(payload)
          .eq("id", bomEditing.id)
          .select("id")
          .maybeSingle();
        if (error) {
          throw new Error(
            logSupabaseMutationError(
              {
                table: "bom_lines",
                operation: "update",
                userId: user.id,
                payload,
                match: { id: bomEditing.id },
              },
              error,
            ),
          );
        }
        if (!updated) {
          throw new Error(
            "Save did not update any BOM rows. Verify ownership and RLS write policies.",
          );
        }
      } else {
        const { error } = await supabase
          .from("bom_lines")
          .insert({
            ...payload,
            user_id: user.id,
          })
          .select("id")
          .maybeSingle();
        if (error) {
          throw new Error(
            logSupabaseMutationError(
              {
                table: "bom_lines",
                operation: "insert",
                userId: user.id,
                payload: { ...payload, user_id: user.id },
              },
              error,
            ),
          );
        }
      }
      const { data: refreshed, error: refreshError } = await supabase
        .from("bom_lines")
        .select("*");
      if (refreshError) {
        throw new Error(
          logSupabaseMutationError(
            {
              table: "bom_lines",
              operation: "select",
              userId: user.id,
              match: {},
            },
            refreshError,
          ),
        );
      }
      setBomLines(refreshed || []);
      setBomEditing(null);
    } catch (err: any) {
      setBomError(err.message || "Failed to save BOM line.");
    } finally {
      setBomSaving(false);
    }
  };

  const handleBomDelete = async (id: string) => {
    setBomError(null);
    try {
      const { error } = await supabase
        .from("bom_lines")
        .delete()
        .eq("id", id);
      if (error) throw error;
      setBomLines((prev) => prev.filter((b) => b.id !== id));
    } catch (err: any) {
      setBomError(err.message || "Failed to delete BOM line.");
    }
  };

  const handleNewVariant = () => {
    if (!selectedProductId) return;
    setVariantError(null);
    setVariantEditing({
      name: "",
      size_oz: "",
      sku: "",
      sale_price: "",
      unit_cost: "",
      is_active: true,
    });
  };

  const handleEditVariant = (v: any) => {
    setVariantError(null);
    setVariantEditing({
      id: v.id,
      name: v.name ?? "",
      size_oz: v.size_oz ?? "",
      sku: v.sku ?? "",
      sale_price: v.sale_price ?? "",
      unit_cost: v.unit_cost ?? "",
      is_active: v.is_active !== false,
    });
  };

  const handleVariantSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!user || !selectedProductId || !variantEditing) return;
    const sizeOz = Number(variantEditing.size_oz);
    if (Number.isNaN(sizeOz) || sizeOz <= 0) {
      setVariantError("Size (oz) must be a positive number.");
      return;
    }
    setVariantSaving(true);
    setVariantError(null);
    try {
      const salePrice = variantEditing.sale_price === "" ? null : Number(variantEditing.sale_price);
      const unitCost = variantEditing.unit_cost === "" ? null : Number(variantEditing.unit_cost);
      const payload = {
        product_id: selectedProductId,
        name: variantEditing.name.trim(),
        size_oz: sizeOz,
        sku: variantEditing.sku?.trim() || null,
        sale_price: salePrice,
        unit_cost: unitCost,
        is_active: variantEditing.is_active,
        user_id: user.id,
      };
      if (variantEditing.id) {
        const { data: updated, error } = await supabase
          .from("product_variants")
          .update({
            name: payload.name,
            size_oz: payload.size_oz,
            sku: payload.sku,
            sale_price: payload.sale_price,
            unit_cost: payload.unit_cost,
            is_active: payload.is_active,
          })
          .eq("id", variantEditing.id)
          .select("id")
          .maybeSingle();
        if (error) {
          throw new Error(
            logSupabaseMutationError(
              {
                table: "product_variants",
                operation: "update",
                userId: user.id,
                payload,
                match: { id: variantEditing.id },
              },
              error,
            ),
          );
        }
        if (!updated) {
          throw new Error(
            "Save did not update any variant rows. Verify ownership and RLS write policies.",
          );
        }
      } else {
        const { error } = await supabase
          .from("product_variants")
          .insert(payload)
          .select("id")
          .maybeSingle();
        if (error) {
          throw new Error(
            logSupabaseMutationError(
              {
                table: "product_variants",
                operation: "insert",
                userId: user.id,
                payload,
              },
              error,
            ),
          );
        }
      }
      const { data: refreshed, error: refreshError } = await supabase
        .from("product_variants")
        .select("*");
      if (refreshError) {
        throw new Error(
          logSupabaseMutationError(
            {
              table: "product_variants",
              operation: "select",
              userId: user.id,
              match: {},
            },
            refreshError,
          ),
        );
      }
      setVariants(refreshed || []);
      setVariantEditing(null);
    } catch (err: any) {
      setVariantError(err.message || "Failed to save variant.");
    } finally {
      setVariantSaving(false);
    }
  };

  const handleVariantDelete = async (id: string) => {
    setVariantError(null);
    try {
      const { error } = await supabase
        .from("product_variants")
        .delete()
        .eq("id", id);
      if (error) throw error;
      setVariants((prev) => prev.filter((v: any) => v.id !== id));
    } catch (err: any) {
      setVariantError(err.message || "Failed to delete variant.");
    }
  };

  return (
    <AuthGuard>
      <div className="mx-auto max-w-5xl space-y-6">
        {guard.modal}
        <RestoredFiltersLine summary={filters.restored} onReset={filters.reset} />
        <header className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h1 className="mb-1 text-2xl font-semibold text-fg-1">
              Products & BOM
            </h1>
            <p className="text-sm text-fg">
              Define products linked to microgreens and maintain Bills of
              Materials for cost projections.
            </p>
          </div>
          <button
            type="button"
            onClick={handleNewProduct}
            className="rounded-md bg-emerald-700 px-3 py-1.5 text-xs font-medium text-white shadow-sm hover:bg-emerald-800"
          >
            New Product
          </button>
        </header>

        <section className="grid gap-4 lg:grid-cols-2">
          <div className="space-y-4">
            <div className="rounded-md border border-line bg-surface p-4 text-xs">
              <h2 className="mb-2 text-sm font-semibold text-fg">
                Products
              </h2>
              <div className="mb-2 space-y-2" data-testid="product-filters">
                <div className="inline-flex rounded-md border border-line-strong" role="group" aria-label="Business">
                  {BUSINESS_TABS.map((t) => (
                    <button
                      key={t.key}
                      type="button"
                      aria-pressed={business === t.key}
                      onClick={() => filters.set({ business: t.key === "all" ? null : t.key })}
                      className={`px-3 py-1.5 text-xs text-fg ${business === t.key ? "bg-emerald-100 font-semibold" : "bg-surface hover:bg-surface-muted"}`}
                    >
                      {t.label} ({counts[t.key]})
                    </button>
                  ))}
                </div>
                <div className="relative">
                  <input
                    value={productSearch}
                    onChange={(e) => setProductSearch(e.target.value)}
                    placeholder="Search products"
                    aria-label="Search products"
                    className="w-full rounded-md border border-line-strong-cool bg-surface px-2 py-1.5 pr-8 text-xs text-fg placeholder:text-fg-muted shadow-sm focus:border-emerald-600 focus:outline-none focus:ring-1 focus:ring-emerald-600"
                  />
                  {productSearch && (
                    <button type="button" onClick={() => setProductSearch("")} aria-label="Clear search" className="absolute right-2 top-1/2 -translate-y-1/2 px-1 text-xs text-fg">
                      ✕
                    </button>
                  )}
                </div>
                <p className="text-[11px] text-fg" data-testid="product-count">
                  Showing {visibleProducts.length} of {products.length}
                </p>
                {selectedProduct && !visibleProducts.some((p) => p.id === selectedProduct.id) && (
                  <p className="text-[11px] text-fg" data-testid="filtered-out-note">
                    This product is not in the current filter.
                  </p>
                )}
              </div>
              <div className="max-h-64 space-y-2 overflow-y-auto">
                {isLoading ? (
                  <Skeleton variant="card" cards={4} label="Loading products" />
                ) : products.length && !visibleProducts.length ? (
                  <p className="text-xs text-fg" data-testid="no-products-match">
                    No products match.{" "}
                    <button type="button" onClick={clearProductFilters} className="text-success-700 underline">
                      Clear filters
                    </button>
                  </p>
                ) : products.length ? (
                  visibleProducts.map((p: any) => {
                    const mg = microgreens.find(
                      (m: any) => m.id === p.microgreen
                    );
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => setSelectedProductId(p.id)}
                        className={`flex w-full items-start justify-between rounded border px-2 py-1.5 text-left ${
                          selectedProductId === p.id
                            ? "border-emerald-500 bg-emerald-50"
                            : "border-line-soft bg-surface-muted"
                        }`}
                      >
                        <div>
                          <div className="text-xs font-medium text-fg">
                            {p.name}
                            {business === "all" && (
                              <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold leading-4 ml-2 bg-surface-strong text-fg ring-1 ring-line-strong" data-testid="business-label">
                                {businessOf(p) === "minileaf" ? "MiniLeaf" : "BotanIQals"}
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-fg">
                            {mg?.name ?? "Unlinked"}
                            {p.is_microgreen
                              ? ` · ${variants.filter((v: any) => v.product_id === p.id).length} variant(s)`
                              : ` · ${p.sale_price_per_unit ?? "—"} / ${p.unit} · Batch: ${p.target_batch_size ?? "—"} ${p.target_batch_unit ?? p.unit ?? ""} · Dried: ${p.dried_needed_g_per_unit ?? "—"} g`}
                            {!p.is_microgreen &&
                              p.fresh_needed_g_per_unit != null &&
                              ` · Fresh: ${p.fresh_needed_g_per_unit} g`}
                          </div>
                        </div>
                        <div className="flex flex-col items-end gap-1 text-[11px]">
                          <button
                            type="button"
                            className="text-success-700 underline"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleEditProduct(p);
                            }}
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            className="text-danger-600 underline"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleOpenDeleteModal(p);
                            }}
                          >
                            Delete
                          </button>
                        </div>
                      </button>
                    );
                  })
                ) : (
                  <p className="text-xs text-fg">
                    No products yet. Create your first one to connect microgreen
                    demand to BOMs and cycles.
                  </p>
                )}
              </div>
            </div>

            {editing && (
              <div className="rounded-md border border-line bg-surface p-4 text-xs">
                <h2 className="mb-2 text-sm font-semibold text-fg-1">
                  {editing.id ? "Edit product" : "New product"}
                </h2>
                {editing.id && <HistoryButton kind="product" id={editing.id} title={editing.name} wrapClassName="-mt-1 mb-2" />}
                <form onSubmit={handleProductSubmit} className="space-y-2">
                  <div className="grid gap-2 sm:grid-cols-2">
                    <div>
                      <label className="mb-1 block font-medium text-fg-2">
                        Name
                      </label>
                      <input
                        type="text"
                        required
                        value={editing.name}
                        onChange={(e) =>
                          setEditing({ ...editing, name: e.target.value })
                        }
                        className="w-full rounded-md border border-line-strong-cool bg-surface px-2 py-1.5 text-xs text-fg placeholder:text-placeholder shadow-sm focus:border-emerald-600 focus:outline-none focus:ring-1 focus:ring-emerald-600 disabled:text-fg-subtle-cool"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block font-medium text-fg-2">
                        Unit (e.g. bottle, pouch)
                      </label>
                      <input
                        type="text"
                        required
                        value={editing.unit}
                        onChange={(e) =>
                          setEditing({ ...editing, unit: e.target.value })
                        }
                        className="w-full rounded-md border border-line-strong-cool bg-surface px-2 py-1.5 text-xs text-fg placeholder:text-placeholder shadow-sm focus:border-emerald-600 focus:outline-none focus:ring-1 focus:ring-emerald-600 disabled:text-fg-subtle-cool"
                      />
                    </div>
                    <div className="flex items-center gap-2 sm:col-span-2">
                      <input
                        type="checkbox"
                        id="is_microgreen"
                        checked={editing.is_microgreen}
                        onChange={(e) =>
                          setEditing({
                            ...editing,
                            is_microgreen: e.target.checked,
                            microgreen_id: e.target.checked ? editing.microgreen_id : "",
                          })
                        }
                        className="h-4 w-4 rounded border-line-strong-cool text-success-600 focus:ring-emerald-600"
                      />
                      <label
                        htmlFor="is_microgreen"
                        className="text-xs font-medium text-fg-2"
                      >
                        Is Microgreen — define size & price per variant in BOM
                      </label>
                    </div>
                    {editing.is_microgreen && (
                      <div className="sm:col-span-2">
                        <label className="mb-1 block font-medium text-fg-2">
                          Microgreen (required for MiniLeaf)
                        </label>
                        <select
                          required={editing.is_microgreen}
                          value={editing.microgreen_id}
                          onChange={(e) =>
                            setEditing({ ...editing, microgreen_id: e.target.value })
                          }
                          className="w-full rounded-md border border-line-strong-cool bg-surface px-2 py-1.5 text-xs text-fg shadow-sm focus:border-emerald-600 focus:outline-none focus:ring-1 focus:ring-emerald-600"
                        >
                          <option value="">Select microgreen…</option>
                          {microgreens.map((m: any) => (
                            <option key={m.id} value={m.id}>
                              {m.name}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                    {!editing.is_microgreen && (
                      <div>
                        <label className="mb-1 block font-medium text-fg-2">
                          Sale price per unit
                        </label>
                        <input
                          type="number"
                          value={editing.sale_price_per_unit}
                          onChange={(e) =>
                            setEditing({
                              ...editing,
                              sale_price_per_unit:
                                e.target.value === ""
                                  ? ""
                                  : Number(e.target.value),
                            })
                          }
                          className="w-full rounded-md border border-line-strong-cool bg-surface px-2 py-1.5 text-xs text-fg placeholder:text-placeholder shadow-sm focus:border-emerald-600 focus:outline-none focus:ring-1 focus:ring-emerald-600 disabled:text-fg-subtle-cool"
                        />
                      </div>
                    )}
                    <div>
                      <label className="mb-1 block font-medium text-fg-2">
                        Shelf life (days, optional)
                      </label>
                      <input
                        type="number"
                        value={editing.shelf_life_days}
                        onChange={(e) =>
                          setEditing({
                            ...editing,
                            shelf_life_days:
                              e.target.value === ""
                                ? ""
                                : Number(e.target.value),
                          })
                        }
                        className="w-full rounded-md border border-line-strong-cool bg-surface px-2 py-1.5 text-xs text-fg placeholder:text-placeholder shadow-sm focus:border-emerald-600 focus:outline-none focus:ring-1 focus:ring-emerald-600 disabled:text-fg-subtle-cool"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block font-medium text-fg-2">
                        Target batch size (optional)
                      </label>
                      <input
                        type="number"
                        value={editing.target_batch_size}
                        onChange={(e) =>
                          setEditing({
                            ...editing,
                            target_batch_size:
                              e.target.value === ""
                                ? ""
                                : Number(e.target.value),
                          })
                        }
                        className="w-full rounded-md border border-line-strong-cool bg-surface px-2 py-1.5 text-xs text-fg placeholder:text-placeholder shadow-sm focus:border-emerald-600 focus:outline-none focus:ring-1 focus:ring-emerald-600 disabled:text-fg-subtle-cool"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block font-medium text-fg-2">
                        Target batch unit (optional)
                      </label>
                      <input
                        type="text"
                        value={editing.target_batch_unit}
                        onChange={(e) =>
                          setEditing({
                            ...editing,
                            target_batch_unit: e.target.value,
                          })
                        }
                        className="w-full rounded-md border border-line-strong-cool bg-surface px-2 py-1.5 text-xs text-fg placeholder:text-placeholder shadow-sm focus:border-emerald-600 focus:outline-none focus:ring-1 focus:ring-emerald-600 disabled:text-fg-subtle-cool"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="mb-1 block font-medium text-fg-2">
                      Notes
                    </label>
                    <textarea
                      rows={3}
                      value={editing.notes}
                      onChange={(e) =>
                        setEditing({ ...editing, notes: e.target.value })
                      }
                      className="w-full rounded-md border border-line-strong-cool bg-surface px-2 py-1.5 text-xs text-fg placeholder:text-placeholder shadow-sm focus:border-emerald-600 focus:outline-none focus:ring-1 focus:ring-emerald-600 disabled:text-fg-subtle-cool"
                    />
                  </div>
                  {productError && (
                    <p className="text-xs text-danger-600" role="alert">
                      {productError}
                    </p>
                  )}
                  <div className="flex items-center gap-2">
                    <button
                      type="submit"
                      disabled={productSaving}
                      className="rounded-md bg-emerald-700 px-3 py-1.5 text-xs font-medium text-white shadow-sm hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-70"
                    >
                      {productSaving ? "Saving…" : "Save product"}
                    </button>
                    <button
                      type="button"
                      className="text-xs text-fg underline"
                      onClick={() => setEditing(null)}
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              </div>
            )}
          </div>

          <div className="space-y-4">
            {selectedProduct?.is_microgreen && (
              <div className="rounded-md border border-line bg-surface p-4 text-xs">
                <div className="mb-2 flex items-center justify-between">
                  <h2 className="text-sm font-semibold text-fg-1">
                    Variants (pack size in oz)
                  </h2>
                  <button
                    type="button"
                    onClick={handleNewVariant}
                    className="rounded-md bg-emerald-700 px-3 py-1 text-[11px] font-medium text-white shadow-sm hover:bg-emerald-800"
                  >
                    Add variant
                  </button>
                </div>
                <p className="mb-2 text-[11px] text-fg-muted">
                  MiniLeaf planner uses variants to convert unit counts into ounces. Product microgreen is from the product link above.
                </p>
                {productVariants.length > 0 && (
                  <table className="min-w-full border-collapse text-left">
                    <thead className="bg-surface-muted text-[11px] text-fg">
                      <tr>
                        <th className="px-2 py-1 font-medium">Name</th>
                        <th className="px-2 py-1 font-medium">Size (oz)</th>
                        <th className="px-2 py-1 font-medium">Sale price</th>
                        <th className="px-2 py-1 font-medium">Unit cost</th>
                        <th className="px-2 py-1 font-medium">SKU</th>
                        <th className="px-2 py-1 font-medium">Active</th>
                        <th className="px-2 py-1 font-medium">Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {productVariants.map((v: any) => (
                        <tr key={v.id} className="border-b text-[11px] text-fg">
                          <td className="px-2 py-1">{v.name}</td>
                          <td className="px-2 py-1">{v.size_oz}</td>
                          <td className="px-2 py-1">{v.sale_price != null ? `$${Number(v.sale_price).toFixed(2)}` : "—"}</td>
                          <td className="px-2 py-1">{v.unit_cost != null ? `$${Number(v.unit_cost).toFixed(2)}` : "—"}</td>
                          <td className="px-2 py-1">{v.sku ?? "—"}</td>
                          <td className="px-2 py-1">{v.is_active !== false ? "Yes" : "No"}</td>
                          <td className="px-2 py-1">
                            <button
                              type="button"
                              className="mr-2 text-success-700 underline"
                              onClick={() => handleEditVariant(v)}
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              className="text-danger-600 underline"
                              onClick={() => handleVariantDelete(v.id)}
                            >
                              Remove
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
                {variantEditing && (
                  <form onSubmit={handleVariantSubmit} className="mt-3 space-y-2 rounded-md bg-surface-muted p-3">
                    <div className="grid gap-2 sm:grid-cols-2">
                      <div>
                        <label className="mb-1 block font-medium text-fg-2">Name</label>
                        <input
                          type="text"
                          required
                          value={variantEditing.name}
                          onChange={(e) => setVariantEditing({ ...variantEditing, name: e.target.value })}
                          className="w-full rounded-md border border-line-strong px-2 py-1.5 text-xs"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block font-medium text-fg-2">Size (oz) *</label>
                        <input
                          type="number"
                          required
                          min={0.01}
                          step={0.01}
                          value={variantEditing.size_oz}
                          onChange={(e) =>
                            setVariantEditing({
                              ...variantEditing,
                              size_oz: e.target.value === "" ? "" : Number(e.target.value),
                            })
                          }
                          className="w-full rounded-md border border-line-strong px-2 py-1.5 text-xs"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block font-medium text-fg-2">Sale price ($, optional)</label>
                        <input
                          type="number"
                          min={0}
                          step={0.01}
                          value={variantEditing.sale_price}
                          onChange={(e) =>
                            setVariantEditing({
                              ...variantEditing,
                              sale_price: e.target.value === "" ? "" : Number(e.target.value),
                            })
                          }
                          className="w-full rounded-md border border-line-strong px-2 py-1.5 text-xs"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block font-medium text-fg-2">Unit cost ($, optional)</label>
                        <input
                          type="number"
                          min={0}
                          step={0.01}
                          value={variantEditing.unit_cost}
                          onChange={(e) =>
                            setVariantEditing({
                              ...variantEditing,
                              unit_cost: e.target.value === "" ? "" : Number(e.target.value),
                            })
                          }
                          className="w-full rounded-md border border-line-strong px-2 py-1.5 text-xs"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block font-medium text-fg-2">SKU (optional)</label>
                        <input
                          type="text"
                          value={variantEditing.sku}
                          onChange={(e) => setVariantEditing({ ...variantEditing, sku: e.target.value })}
                          className="w-full rounded-md border border-line-strong px-2 py-1.5 text-xs"
                        />
                      </div>
                      <div className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          id="variant_active"
                          checked={variantEditing.is_active}
                          onChange={(e) =>
                            setVariantEditing({ ...variantEditing, is_active: e.target.checked })
                          }
                          className="h-4 w-4 rounded border-line-strong text-success-600"
                        />
                        <label htmlFor="variant_active" className="text-xs font-medium text-fg-2">
                          Active
                        </label>
                      </div>
                    </div>
                    {variantError && (
                      <p className="text-xs text-danger-600" role="alert">{variantError}</p>
                    )}
                    <div className="flex gap-2">
                      <button
                        type="submit"
                        disabled={variantSaving}
                        className="rounded-md bg-emerald-700 px-3 py-1.5 text-[11px] font-medium text-white hover:bg-emerald-800 disabled:opacity-70"
                      >
                        {variantSaving ? "Saving…" : "Save variant"}
                      </button>
                      <button
                        type="button"
                        className="text-[11px] text-fg-muted underline"
                        onClick={() => setVariantEditing(null)}
                      >
                        Cancel
                      </button>
                    </div>
                  </form>
                )}
              </div>
            )}

            <div className="rounded-md border border-line bg-surface p-4 text-xs">
              <div className="mb-2 flex items-center justify-between">
                <h2 className="text-sm font-semibold text-fg-1">
                  Bill of Materials
                </h2>
                <button
                  type="button"
                  disabled={!selectedProductId}
                  onClick={handleNewBom}
                  className="rounded-md bg-emerald-700 px-3 py-1 text-[11px] font-medium text-white shadow-sm hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-70"
                >
                  Add BOM line
                </button>
              </div>
              {!selectedProduct ? (
                <p className="text-xs text-fg">
                  Select a product to view and edit its BOM lines.
                </p>
              ) : (
                <>
                  <p className="mb-2 text-[11px] text-fg">
                    {selectedProduct.name}
                    {selectedProduct.is_microgreen
                      ? " · Variants in BOM"
                      : ` · ${selectedProduct.sale_price_per_unit ?? "—"} / ${selectedProduct.unit}`}
                  </p>
                  <table className="min-w-full border-collapse text-left">
                  <thead className="bg-surface-muted text-[11px] text-fg">
                      <tr>
                      <th className="px-2 py-1 font-medium">Material</th>
                      <th className="px-2 py-1 font-medium">Type</th>
                        <th className="px-2 py-1 font-medium">Qty per unit</th>
                        <th className="px-2 py-1 font-medium">Unit</th>
                        {selectedProduct?.is_microgreen && (
                          <th className="px-2 py-1 font-medium">Price</th>
                        )}
                      <th className="px-2 py-1 font-medium">Notes</th>
                        <th className="px-2 py-1 font-medium">Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {productBomLines.length ? (
                        productBomLines.map((b: any) => (
                          <tr key={b.id} className="border-b text-[11px] text-fg">
                            <td className="px-2 py-1">{b.itemName}</td>
                          <td className="px-2 py-1">{b.line_type}</td>
                            <td className="px-2 py-1">{b.qty_per_unit}</td>
                            <td className="px-2 py-1">{b.unit_label}</td>
                            {selectedProduct?.is_microgreen && (
                              <td className="px-2 py-1">
                                {b.line_type === "raw_microgreen" && b.sale_price != null
                                  ? `$${Number(b.sale_price).toFixed(2)}`
                                  : "—"}
                              </td>
                            )}
                          <td className="px-2 py-1">{b.notes ?? ""}</td>
                            <td className="px-2 py-1">
                              <button
                                type="button"
                                className="mr-2 text-[11px] text-success-700 underline"
                                onClick={() =>
                                  setBomEditing({
                                    id: b.id,
                                    line_type: b.line_type,
                                    inventory_item_id: b.inventory_item ?? "",
                                    microgreen_id: b.microgreen_id,
                                    freeze_dryer_profile_id:
                                      b.freeze_dryer_profile_id,
                                    qty_per_unit: b.qty_per_unit,
                                    unit_label:
                                      b.unit_label ??
                                      (b.line_type === "raw_microgreen"
                                        ? "oz"
                                        : b.line_type === "dried_microgreen"
                                          ? "g"
                                          : ""),
                                    sale_price: b.sale_price ?? "",
                                    notes: b.notes ?? "",
                                  })
                                }
                              >
                                Edit
                              </button>
                              <button
                                type="button"
                                className="text-[11px] text-danger-600 underline"
                                onClick={() => handleBomDelete(b.id)}
                              >
                                Remove
                              </button>
                            </td>
                          </tr>
                        ))
                      ) : (
                        <tr>
                          <td
                            colSpan={4}
                            className="px-2 py-3 text-center text-[11px] text-fg"
                          >
                            No BOM lines yet. Add ingredients and packaging for
                            this product.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                  {bomEditing && (
                    <form
                      onSubmit={handleBomSubmit}
                      className="mt-3 space-y-2 rounded-md bg-surface-muted p-3"
                    >
                      <div className="grid gap-2 sm:grid-cols-3">
                        <div>
                          <label className="mb-1 block font-medium text-fg-2">
                            Line type
                          </label>
                          <select
                            value={bomEditing.line_type}
                            onChange={(e) => {
                              const newType = e.target
                                .value as BomForm["line_type"];
                              const prev = bomEditing as BomForm;
                              const defaultUnit =
                                newType === "raw_microgreen"
                                  ? "oz"
                                  : newType === "dried_microgreen"
                                    ? "g"
                                    : prev.unit_label;
                              setBomEditing({
                                ...prev,
                                line_type: newType,
                                unit_label:
                                  newType === "inventory_item" ||
                                  newType === "packaging"
                                    ? prev.unit_label
                                    : defaultUnit,
                              });
                            }}
                            className="w-full rounded-md border border-line-strong-cool bg-surface px-2 py-1.5 text-xs text-fg placeholder:text-placeholder shadow-sm focus:border-emerald-600 focus:outline-none focus:ring-1 focus:ring-emerald-600 disabled:text-fg-subtle-cool"
                          >
                            <option value="inventory_item">Inventory item</option>
                            <option value="raw_microgreen">Raw microgreen</option>
                            <option value="dried_microgreen">
                              Dried microgreen
                            </option>
                            <option value="packaging">Packaging</option>
                          </select>
                          {bomEditing.line_type === "inventory_item" ||
                          bomEditing.line_type === "packaging" ? (
                            <>
                              <label className="mt-2 mb-1 block font-medium text-fg-2">
                                Inventory / packaging item
                              </label>
                              <select
                                required
                                value={bomEditing.inventory_item_id}
                                onChange={(e) =>
                                  handleBomItemChange(e.target.value)
                                }
                                className="w-full rounded-md border border-line-strong-cool bg-surface px-2 py-1.5 text-xs text-fg placeholder:text-placeholder shadow-sm focus:border-emerald-600 focus:outline-none focus:ring-1 focus:ring-emerald-600 disabled:text-fg-subtle-cool"
                              >
                                <option value="">Select…</option>
                                {items.map((i: any) => (
                                  <option key={i.id} value={i.id}>
                                    {i.name} ({i.unit})
                                  </option>
                                ))}
                              </select>
                            </>
                          ) : (
                            <>
                              <label className="mt-2 mb-1 block font-medium text-fg-2">
                                Microgreen
                              </label>
                              <select
                                required
                                value={bomEditing.microgreen_id}
                                onChange={(e) =>
                                  setBomEditing({
                                    ...(bomEditing as BomForm),
                                    microgreen_id: e.target.value,
                                  })
                                }
                                className="w-full rounded-md border border-line-strong-cool bg-surface px-2 py-1.5 text-xs text-fg placeholder:text-placeholder shadow-sm focus:border-emerald-600 focus:outline-none focus:ring-1 focus:ring-emerald-600 disabled:text-fg-subtle-cool"
                              >
                                <option value="">Select…</option>
                                {microgreens.map((m: any) => (
                                  <option key={m.id} value={m.id}>
                                    {m.name}
                                  </option>
                                ))}
                              </select>
                              {selectedProduct?.is_microgreen &&
                                bomEditing.line_type === "raw_microgreen" && (
                                  <div className="mt-2">
                                    <label className="mb-1 block font-medium text-fg-2">
                                      Variant sale price
                                    </label>
                                    <input
                                      type="number"
                                      step="0.01"
                                      min="0"
                                      value={bomEditing.sale_price}
                                      onChange={(e) =>
                                        setBomEditing({
                                          ...(bomEditing as BomForm),
                                          sale_price:
                                            e.target.value === ""
                                              ? ""
                                              : Number(e.target.value),
                                        })
                                      }
                                      className="w-full rounded-md border border-line-strong-cool bg-surface px-2 py-1.5 text-xs text-fg placeholder:text-placeholder shadow-sm focus:border-emerald-600 focus:outline-none focus:ring-1 focus:ring-emerald-600 disabled:text-fg-subtle-cool"
                                    />
                                  </div>
                                )}
                              {bomEditing.line_type === "dried_microgreen" && (
                                <>
                                  <label className="mt-2 mb-1 block font-medium text-fg-2">
                                    Freeze dryer profile (optional)
                                  </label>
                                  <select
                                    value={bomEditing.freeze_dryer_profile_id}
                                    onChange={(e) =>
                                      setBomEditing({
                                        ...(bomEditing as BomForm),
                                        freeze_dryer_profile_id:
                                          e.target.value,
                                      })
                                    }
                                    className="w-full rounded-md border border-line-strong-cool bg-surface px-2 py-1.5 text-xs text-fg placeholder:text-placeholder shadow-sm focus:border-emerald-600 focus:outline-none focus:ring-1 focus:ring-emerald-600 disabled:text-fg-subtle-cool"
                                  >
                                    <option value="">None</option>
                                    {profiles.map((p: any) => (
                                      <option key={p.id} value={p.id}>
                                        {p.name}
                                      </option>
                                    ))}
                                  </select>
                                </>
                              )}
                            </>
                          )}
                        </div>
                        <div>
                          <label className="mb-1 block font-medium text-fg-2">
                            Qty per unit
                          </label>
                          <input
                            type="number"
                            required
                            value={bomEditing.qty_per_unit}
                            onChange={(e) =>
                              setBomEditing({
                                ...(bomEditing as BomForm),
                                qty_per_unit:
                                  e.target.value === ""
                                    ? ""
                                    : Number(e.target.value),
                              })
                            }
                            className="w-full rounded-md border border-line-strong-cool bg-surface px-2 py-1.5 text-xs text-fg placeholder:text-placeholder shadow-sm focus:border-emerald-600 focus:outline-none focus:ring-1 focus:ring-emerald-600 disabled:text-fg-subtle-cool"
                          />
                        </div>
                        <div>
                          <label className="mb-1 block font-medium text-fg-2">
                            Unit label
                          </label>
                          {(bomEditing.line_type === "inventory_item" ||
                            bomEditing.line_type === "packaging") ? (
                            <>
                              <input
                                type="text"
                                readOnly
                                value={bomEditing.unit_label}
                                className="w-full rounded-md border border-line-cool bg-surface-strong px-2 py-1.5 text-[11px] text-fg shadow-inner disabled:text-fg-subtle-cool"
                              />
                              <p className="mt-1 text-[10px] text-fg">
                                Must match the inventory item&apos;s unit
                                exactly.
                              </p>
                            </>
                          ) : (
                            <>
                              <input
                                type="text"
                                required
                                value={bomEditing.unit_label}
                                onChange={(e) =>
                                  setBomEditing({
                                    ...(bomEditing as BomForm),
                                    unit_label: e.target.value,
                                  })
                                }
                                placeholder="oz or g"
                                className="w-full rounded-md border border-line-strong-cool bg-surface px-2 py-1.5 text-[11px] text-fg placeholder:text-placeholder shadow-sm focus:border-emerald-600 focus:outline-none focus:ring-1 focus:ring-emerald-600"
                              />
                              <p className="mt-1 text-[10px] text-fg">
                                Use &quot;oz&quot; for fresh (e.g. 2 for 2oz
                                container) or &quot;g&quot; for dried. Planning
                                converts to grams.
                              </p>
                            </>
                          )}
                        </div>
                        <div className="sm:col-span-3">
                          <label className="mb-1 block font-medium text-fg-2">
                            Notes (optional)
                          </label>
                          <textarea
                            rows={2}
                            value={bomEditing.notes}
                            onChange={(e) =>
                              setBomEditing({
                                ...(bomEditing as BomForm),
                                notes: e.target.value,
                              })
                            }
                            className="w-full rounded-md border border-line-strong-cool bg-surface px-2 py-1.5 text-[11px] text-fg placeholder:text-placeholder shadow-sm focus:border-emerald-600 focus:outline-none focus:ring-1 focus:ring-emerald-600 disabled:text-fg-subtle-cool"
                          />
                        </div>
                      </div>
                      {bomError && (
                        <p className="text-[11px] text-danger-600" role="alert">
                          {bomError}
                        </p>
                      )}
                      <div className="flex items-center gap-2">
                        <button
                          type="submit"
                          disabled={bomSaving}
                          className="rounded-md bg-emerald-700 px-3 py-1.5 text-[11px] font-medium text-white shadow-sm hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-70"
                        >
                          {bomSaving ? "Saving…" : "Save BOM line"}
                        </button>
                        <button
                          type="button"
                          className="text-[11px] text-fg underline"
                          onClick={() => setBomEditing(null)}
                        >
                          Cancel
                        </button>
                      </div>
                    </form>
                  )}
                </>
              )}
            </div>
          </div>
        </section>

        {deleteTarget && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4">
            <div className="w-full max-w-md rounded-md bg-surface p-4 shadow-lg">
              <h3 className="mb-2 text-sm font-semibold text-fg-1">
                Delete &quot;{deleteTarget.name}&quot;?
              </h3>
              {deleteImpactLoading ? (
                <p className="text-xs text-fg">Checking where this product is used…</p>
              ) : deleteImpact ? (
                deleteImpact.inProgressCycleCount > 0 ? (
                  <p className="text-xs text-danger-600" role="alert">
                    Can&apos;t delete — this product has {deleteImpact.inProgressCycleCount} in-progress
                    production cycle{deleteImpact.inProgressCycleCount === 1 ? "" : "s"}. Complete or
                    reopen-and-cancel those first.
                  </p>
                ) : (
                  <>
                    <p className="mb-2 text-xs text-fg">
                      This hides the product everywhere (Products & BOM, planner, Finished
                      Products Inventory, BotanIQals Optimization, Stats&apos; product list) but
                      keeps its BOM and production history intact.
                    </p>
                    {deleteImpact.affectedMappings.length > 0 && (
                      <p className="mb-2 text-xs text-fg">
                        {deleteImpact.affectedMappings.length} Sales Data mapping
                        {deleteImpact.affectedMappings.length === 1 ? "" : "s"} reference this
                        product ({deleteImpact.affectedMappings.map((m) => m.lineitem_name).join(", ")}
                        ) — it will be removed from each (backed up first), and any mapping left
                        with nothing will reappear under &quot;Needs mapping&quot;.
                      </p>
                    )}
                    {deleteImpact.formulationProductId && (
                      <p className="mb-2 text-xs text-fg">
                        Its Formulation entry will be archived too.
                      </p>
                    )}
                    {deleteImpact.referencingSops.length > 0 && (
                      <p className="mb-2 text-xs text-fg">
                        {deleteImpact.referencingSops.length} SOP
                        {deleteImpact.referencingSops.length === 1 ? "" : "s"} use this product&apos;s formula in a
                        formula table ({deleteImpact.referencingSops.map((s) => s.title).join(", ")}). They keep
                        their last published tables.
                      </p>
                    )}
                    <label className="mb-1 block text-xs font-medium text-fg-2">
                      Type &quot;{deleteTarget.name}&quot; to confirm
                    </label>
                    <input
                      type="text"
                      value={deleteConfirmText}
                      onChange={(e) => setDeleteConfirmText(e.target.value)}
                      className="mb-2 w-full rounded-md border border-line-strong-cool bg-surface px-2 py-1.5 text-xs text-fg"
                    />
                    {deleteError && (
                      <p className="mb-2 text-xs text-danger-600" role="alert">
                        {deleteError}
                      </p>
                    )}
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={handleConfirmDelete}
                        disabled={deleting || deleteConfirmText.trim() !== deleteTarget.name}
                        className="rounded-md bg-red-600 px-3 py-1.5 text-xs font-medium text-white shadow-sm hover:bg-red-700 disabled:cursor-not-allowed disabled:opacity-70"
                      >
                        {deleting ? "Deleting…" : "Delete product"}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setDeleteTarget(null);
                          setDeleteImpact(null);
                        }}
                        className="text-xs text-fg underline"
                      >
                        Cancel
                      </button>
                    </div>
                  </>
                )
              ) : (
                deleteError && (
                  <p className="text-xs text-danger-600" role="alert">
                    {deleteError}
                  </p>
                )
              )}
              {deleteImpact && deleteImpact.inProgressCycleCount > 0 && (
                <div className="mt-3">
                  <button
                    type="button"
                    onClick={() => {
                      setDeleteTarget(null);
                      setDeleteImpact(null);
                    }}
                    className="text-xs text-fg underline"
                  >
                    Close
                  </button>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </AuthGuard>
  );
}

