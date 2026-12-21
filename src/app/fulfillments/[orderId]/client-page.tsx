"use client";

import { BatchExpTag } from "@/components/batches/BatchExpTag";
import { Fragment, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { AuthGuard } from "@/components/AuthGuard";
import { useSupabase } from "@/components/InstantProvider";
import { formatDate } from "@/lib/date";
import { fulfillmentStatusBadge, type FulfillmentStatus } from "@/lib/fulfillmentStatus";
import type { CanonicalAddress } from "@/lib/fulfillmentOrder";
import type { VariantMapRow } from "@/lib/salesAttribution";
import { buildComponentResolver, resolveOrderComponents } from "@/lib/orderComponents";
import {
  NEEDS_REVIEW_KEY,
  effectivePackage,
  sizedPresets,
  suggestPackage,
  type PackagingOverride,
  type PackagingRuleInput,
} from "@/lib/packagingEngine";
import { Modal, PackageBadge } from "@/components/fulfillment/WarehouseUi";
import { LabelHistory, VoidLabelModal, sentence, voidOutcomeText, type LabelRow } from "@/components/fulfillment/LabelHistory";
import { FeatureLink } from "@/components/access/FeatureLink";
import { useAccess } from "@/components/access/AccessProvider";
import { formatNyDateTime } from "@/lib/nyTime";
import { usePageTitle } from "@/components/TabTitle";
import { orderTitle } from "@/lib/pageTitle";
import { CopyButton } from "@/components/ui/CopyButton";
import { Skeleton } from "@/components/ui/Skeleton";
import { addressHash, googleMapsUrl, isVerifiedFor, type AddressVerification } from "@/lib/addressCheck";
import { notifyOrderFlagged } from "@/lib/teamAlerts/notifyClient";

const inputClassName =
  "rounded-md border border-line-strong bg-surface px-2 py-1.5 text-xs text-fg shadow-sm focus:border-emerald-600 focus:outline-none focus:ring-1 focus:ring-emerald-600";

type EasyPostRateOption = {
  id: string;
  carrier: string;
  service: string;
  rate: string;
  currency: string;
  delivery_days: number | null;
};

type FulfillmentLogRow = {
  id?: string;
  tracking_number: string | null;
  carrier: string | null;
  service: string | null;
  label_url: string | null;
};

const LABEL_COLUMNS =
  "id, tracking_number, carrier, service, label_url, rate_amount, rate_currency, created_at, printed_at, voided_at, fulfilled_at, refund_status, refund_message, void_note, is_replacement, shopify_tracking_synced_at, shopify_sync_error";

type FulfillmentOrderDetail = {
  orderId: string;
  name: string;
  createdAt: string;
  customerName: string;
  customerEmail: string | null;
  customerPhone: string | null;
  shippingAddress: CanonicalAddress | null;
  shippingMethodTitle: string | null;
  lineItems: Array<{
    // Shopify's combined "product title + variant title" — the exact-match
    // key against variant_component_map.lineitem_name (see
    // src/lib/salesAttribution.ts). Not the same as `title`.
    name: string;
    title: string;
    sku: string | null;
    quantity: number;
    unitWeightOz: number;
    extendedWeightOz: number;
  }>;
  totalProductWeightOz: number;
};

type PackagePreset = {
  id: string;
  nickname: string;
  length_in: number;
  width_in: number;
  height_in: number;
  tare_weight_oz: number;
  max_points: number | string | null;
};

export default function FulfillmentOrderDetailPage() {
  const params = useParams<{ orderId: string }>();
  const orderId = params.orderId;
  const { user, supabase } = useSupabase();
  const { me } = useAccess();

  const [order, setOrder] = useState<FulfillmentOrderDetail | null>(null);
  const [orderLoading, setOrderLoading] = useState(true);
  usePageTitle(order ? orderTitle(order.name) : null);

  // Ops Metrics: "order opened" (fire and forget; never blocks or retries; the
  // database keeps one per person and order per 30 minutes).
  useEffect(() => {
    if (!user || !orderId) return;
    void Promise.resolve(
      supabase.rpc("record_ops_event", { p_event_type: "order_opened", p_subject_type: "order", p_subject_id: orderId, p_meta: null }),
    ).catch(() => undefined);
  }, [user, supabase, orderId]);
  const [orderError, setOrderError] = useState<string | null>(null);

  const [presets, setPresets] = useState<PackagePreset[]>([]);
  const [selectedPresetId, setSelectedPresetId] = useState<string>("");

  // Resolves raw Shopify line items into packable components, same
  // variant_component_map/exact-name-match logic the Sales Data page uses
  // (src/lib/salesAttribution.ts) — reused as-is, not reimplemented.
  const [variantMap, setVariantMap] = useState<VariantMapRow[]>([]);
  const [productNamesById, setProductNamesById] = useState<Map<string, string>>(new Map());

  // Packaging (picking build): rules, this order's override and staging box.
  const [packagingRules, setPackagingRules] = useState<PackagingRuleInput[]>([]);
  const [packagingOverride, setPackagingOverride] = useState<PackagingOverride | null>(null);
  const [stagingBoxLabel, setStagingBoxLabel] = useState<string | null>(null);
  const [packagingReloadKey, setPackagingReloadKey] = useState(0);
  const [overrideChoice, setOverrideChoice] = useState<string>("");
  const [packagingBusy, setPackagingBusy] = useState(false);
  const [packagingError, setPackagingError] = useState<string | null>(null);
  const [returnConfirmOpen, setReturnConfirmOpen] = useState(false);
  const [presetTouched, setPresetTouched] = useState(false);

  // Finished-goods batches: planned batch per component (unpicked) or the
  // batches actually picked; automatic out-of-stock flag detail.
  const [flagSource, setFlagSource] = useState<string | null>(null);
  const [flagDetail, setFlagDetail] = useState<Array<{ product: string; needed: number; available: number; short_by: number }> | null>(null);
  const [unflagError, setUnflagError] = useState<string | null>(null);
  const [batchInfo, setBatchInfo] = useState<{
    expirationByBatchId?: Record<string, string | null>;
    picks: Array<{ id: string; productName: string; batchCode: string; expirationDate?: string | null; qty: number; isOverride: boolean; overrideReason: string | null; reversedAt: string | null }>;
    plan: { state: string; lines: Array<{ productId: string; productName: string; qty: number; shortBy: number; parts: Array<{ batchId?: string; batchCode: string; qty: number }> }> } | null;
  } | null>(null);

  const [status, setStatus] = useState<FulfillmentStatus>("preparing_shipment");
  const [fulfillmentLog, setFulfillmentLog] = useState<FulfillmentLogRow | null>(null);

  // Editable shipping address (direct Shopify write via update-address route).
  const [addressDraft, setAddressDraft] = useState<{
    address1: string;
    address2: string;
    city: string;
    province: string;
    zip: string;
    country: string;
  } | null>(null);
  const [addressSaving, setAddressSaving] = useState(false);
  const [addressSaveError, setAddressSaveError] = useState<string | null>(null);
  const [addressSaved, setAddressSaved] = useState(false);
  const [editingAddress, setEditingAddress] = useState(false);
  // Google Maps address check: the saved check, and whether it is for the
  // current address (an edited and saved address needs a new check).
  const [addressVerification, setAddressVerification] = useState<AddressVerification | null>(null);
  const [addressCheckError, setAddressCheckError] = useState<string | null>(null);

  // Manual Order Flagging.
  const [isFlagged, setIsFlagged] = useState(false);
  const [flaggedReason, setFlaggedReason] = useState<string | null>(null);
  const [flaggedAt, setFlaggedAt] = useState<string | null>(null);
  const [flaggedBy, setFlaggedBy] = useState<string | null>(null);
  const [flagModalOpen, setFlagModalOpen] = useState(false);
  const [flagReasonDraft, setFlagReasonDraft] = useState("");
  const [flagSubmitting, setFlagSubmitting] = useState(false);
  const [flagError, setFlagError] = useState<string | null>(null);
  const [unflagConfirming, setUnflagConfirming] = useState(false);
  const [unflagSubmitting, setUnflagSubmitting] = useState(false);

  const [printingLabel, setPrintingLabel] = useState(false);
  const [voidingLabel, setVoidingLabel] = useState(false);
  const [voidLabelError, setVoidLabelError] = useState<string | null>(null);
  const [labels, setLabels] = useState<LabelRow[]>([]);
  const [voidModalOpen, setVoidModalOpen] = useState(false);
  const [labelNotice, setLabelNotice] = useState<{ tone: "ok" | "warn"; text: string } | null>(null);
  const [labelBusyId, setLabelBusyId] = useState<string | null>(null);
  const [labelActionError, setLabelActionError] = useState<string | null>(null);
  const [notifyCustomer, setNotifyCustomer] = useState(true);
  const [shopifyRetrying, setShopifyRetrying] = useState(false);
  const [markingFulfilled, setMarkingFulfilled] = useState(false);
  const [markFulfilledError, setMarkFulfilledError] = useState<string | null>(null);

  // Generate Label popup state (Part 2b). Never buys anything until the
  // employee confirms both dropdowns inside the popup.
  const [modalOpen, setModalOpen] = useState(false);
  const [modalRates, setModalRates] = useState<EasyPostRateOption[]>([]);
  const [modalShipmentId, setModalShipmentId] = useState<string | null>(null);
  const [modalSelectedRateId, setModalSelectedRateId] = useState<string | null>(null);
  const [modalUserTouchedRate, setModalUserTouchedRate] = useState(false);
  const [modalQuoting, setModalQuoting] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);
  const [modalBuying, setModalBuying] = useState(false);

  useEffect(() => {
    if (!user || !orderId) return;
    let cancelled = false;
    const load = async () => {
      setOrderLoading(true);
      setOrderError(null);
      try {
        const {
          data: { session },
        } = await supabase.auth.getSession();
        const token = session?.access_token;
        if (!token) throw new Error("Unable to verify your session.");
        const response = await fetch(`/api/fulfillments/${orderId}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        const payload = (await response.json()) as {
          order?: FulfillmentOrderDetail;
          addressVerification?: AddressVerification | null;
          error?: string;
        };
        if (!response.ok) {
          throw new Error(payload.error || "Failed to load this order.");
        }
        if (!cancelled) {
          setOrder(payload.order || null);
          setAddressVerification(payload.addressVerification ?? null);
        }
      } catch (err: any) {
        if (!cancelled) setOrderError(err.message || "Failed to load this order.");
      } finally {
        if (!cancelled) setOrderLoading(false);
      }
    };
    load();
    return () => {
      cancelled = true;
    };
  }, [user, supabase, orderId]);

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    const loadPresets = async () => {
      // Package presets are shared by every logged-in user.
      const { data } = await supabase
        .from("package_presets")
        .select("*")
        .order("nickname", { ascending: true });
      if (!cancelled) setPresets(data || []);
    };
    loadPresets();
    return () => {
      cancelled = true;
    };
  }, [user, supabase]);

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    const loadVariantMapping = async () => {
      const [mapResult, productsResult] = await Promise.all([
        supabase.from("variant_component_map").select("lineitem_name, business, components"),
        supabase.from("products").select("id, name"),
      ]);
      if (cancelled) return;
      if (mapResult.data) setVariantMap(mapResult.data as VariantMapRow[]);
      if (productsResult.data) {
        const rows = productsResult.data as Array<{ id: string; name: string }>;
        setProductNamesById(new Map(rows.map((p) => [p.id, p.name])));
      }
    };
    loadVariantMapping();
    return () => {
      cancelled = true;
    };
  }, [user, supabase]);

  useEffect(() => {
    if (!user || !orderId) return;
    let cancelled = false;
    const loadPackaging = async () => {
      const [rulesResult, overrideResult, boxResult] = await Promise.all([
        supabase.from("product_packaging_rules").select("product_id, points, min_package_id"),
        supabase
          .from("order_packaging")
          .select("override_target, override_preset_id, override_preset_name")
          .eq("order_id", orderId)
          .maybeSingle(),
        supabase
          .from("staging_box_assignments")
          .select("staging_boxes(label)")
          .eq("order_id", orderId)
          .is("released_at", null)
          .maybeSingle(),
      ]);
      if (cancelled) return;
      setPackagingRules(
        ((rulesResult.data as any[]) || []).map((r) => ({
          productId: String(r.product_id),
          points: r.points ?? null,
          minPackageId: r.min_package_id ?? null,
        })),
      );
      const o = overrideResult.data as any;
      setPackagingOverride(
        o ? { target: o.override_target, presetId: o.override_preset_id, presetName: o.override_preset_name } : null,
      );
      setStagingBoxLabel(((boxResult.data as any)?.staging_boxes?.label as string | undefined) ?? null);
    };
    loadPackaging();
    return () => {
      cancelled = true;
    };
  }, [user, supabase, orderId, packagingReloadKey]);

  useEffect(() => {
    if (!user || !orderId) return;
    let cancelled = false;
    const loadStatusAndLog = async () => {
      const [statusResult, logResult] = await Promise.all([
        supabase
          .from("order_status")
          .select("status, is_flagged, flagged_reason, flagged_at, flagged_by, flag_source, flag_detail")
          .eq("shopify_order_id", orderId)
          .maybeSingle(),
        supabase
          .from("fulfillment_log")
          .select(LABEL_COLUMNS)
          .eq("shopify_order_id", orderId)
          .order("created_at", { ascending: false }),
      ]);
      if (cancelled) return;
      if (statusResult.data?.status) setStatus(statusResult.data.status as FulfillmentStatus);
      if (statusResult.data) {
        setIsFlagged(!!statusResult.data.is_flagged);
        setFlaggedReason((statusResult.data.flagged_reason as string | null) ?? null);
        setFlaggedAt((statusResult.data.flagged_at as string | null) ?? null);
        setFlaggedBy((statusResult.data.flagged_by as string | null) ?? null);
        setFlagSource(((statusResult.data as any).flag_source as string | null) ?? null);
        setFlagDetail(((statusResult.data as any).flag_detail as any[] | null) ?? null);
      }
      if (logResult.data) {
        const rows = logResult.data as unknown as LabelRow[];
        setLabels(rows);
        setFulfillmentLog((rows.find((l) => !l.voided_at) as FulfillmentLogRow | undefined) ?? null);
      }
    };
    loadStatusAndLog();
    return () => {
      cancelled = true;
    };
  }, [user, supabase, orderId]);

  useEffect(() => {
    if (!user || !orderId) return;
    let cancelled = false;
    (async () => {
      try {
        const {
          data: { session },
        } = await supabase.auth.getSession();
        const response = await fetch(`/api/fulfillments/${orderId}/batches`, {
          headers: { Authorization: `Bearer ${session?.access_token ?? ""}` },
        });
        const payload = await response.json();
        if (!cancelled && response.ok) setBatchInfo({ picks: payload.picks ?? [], plan: payload.plan ?? null, expirationByBatchId: payload.expirationByBatchId ?? {} });
      } catch {
        if (!cancelled) setBatchInfo(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [user, supabase, orderId, status, packagingReloadKey]);

  const selectedPreset = useMemo(
    () => presets.find((p) => p.id === selectedPresetId) || null,
    [presets, selectedPresetId],
  );

  const totalParcelWeightOz = useMemo(() => {
    const productWeight = order?.totalProductWeightOz ?? 0;
    const tare = selectedPreset?.tare_weight_oz ?? 0;
    return productWeight + tare;
  }, [order, selectedPreset]);

  // Resolves each raw Shopify line item into its real packable components
  // for the Line Items table, so an employee packs actual products instead
  // of an ambiguous bundle name. Weight is NOT recomputed per component —
  // Shopify's own per-line-item weight (unitWeightOz/extendedWeightOz,
  // already correct) is shown once per line item, matching how the order's
  // Total Product Weight is already calculated server-side.
  // One shared resolver (src/lib/orderComponents.ts) used by every
  // fulfillment screen, so the Pick List and this page always agree.
  const componentResolver = useMemo(
    () =>
      buildComponentResolver(
        variantMap,
        Array.from(productNamesById.entries()).map(([id, name]) => ({ id, name })),
      ),
    [variantMap, productNamesById],
  );

  const resolvedOrder = useMemo(
    () => (order ? resolveOrderComponents(order.lineItems, componentResolver) : null),
    [order, componentResolver],
  );
  const resolvedLineItems = useMemo(() => resolvedOrder?.lineItems ?? [], [resolvedOrder]);

  // Effective package: the override if one exists, otherwise the live
  // suggestion from the packaging engine.
  const presetInputs = useMemo(
    () => presets.map((p) => ({ id: p.id, nickname: p.nickname, maxPoints: p.max_points })),
    [presets],
  );
  const sizedPresetList = useMemo(() => sizedPresets(presetInputs), [presetInputs]);
  const packaging = useMemo(() => {
    if (!resolvedOrder) return null;
    const suggestion = suggestPackage({
      components: resolvedOrder.components,
      unmappedLineItems: resolvedOrder.unmappedLineItems,
      rules: packagingRules,
      presets: presetInputs,
    });
    return effectivePackage(suggestion, packagingOverride, presetInputs);
  }, [resolvedOrder, packagingRules, presetInputs, packagingOverride]);

  useEffect(() => {
    if (packaging) setOverrideChoice(packaging.key);
  }, [packaging]);

  // Keeps the editable address form in sync with whatever Shopify actually
  // has — resets on initial load and again after a successful save (the
  // route echoes back Shopify's own normalized response).
  useEffect(() => {
    if (!order?.shippingAddress) return;
    setAddressDraft({
      address1: order.shippingAddress.address1 ?? "",
      address2: order.shippingAddress.address2 ?? "",
      city: order.shippingAddress.city ?? "",
      province: order.shippingAddress.province ?? "",
      zip: order.shippingAddress.zip ?? "",
      country: order.shippingAddress.country ?? "",
    });
  }, [order]);

  const addressVerified = isVerifiedFor(addressVerification, order?.shippingAddress ?? null);
  const addressDirty =
    editingAddress &&
    !!addressDraft &&
    !!order?.shippingAddress &&
    addressHash(addressDraft) !== addressHash(order.shippingAddress);

  const labelAlreadyPurchased = status === "label_generated" || status === "label_printed";
  const activeLabel = labels.find((l) => !l.voided_at) ?? null;
  // Fulfilled, had a label, and every label is voided: buy a replacement.
  const needsNewLabel = status === "fulfilled" && labels.length > 0 && !activeLabel;
  const shopifyTrackingNumber = (labels.find((l) => l.voided_at && l.tracking_number) ?? null)?.tracking_number ?? null;

  const reloadLabels = async () => {
    if (!orderId) return;
    const { data } = await supabase
      .from("fulfillment_log")
      .select(LABEL_COLUMNS)
      .eq("shopify_order_id", orderId)
      .order("created_at", { ascending: false });
    const rows = (data ?? []) as unknown as LabelRow[];
    setLabels(rows);
    setFulfillmentLog((rows.find((l) => !l.voided_at) as FulfillmentLogRow | undefined) ?? null);
  };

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

  const handleOpenGenerateLabel = () => {
    if (!order || !addressVerified) return;
    // Preselect the order's effective package (nothing for Needs Review),
    // unless someone already chose a package on this page. Still editable.
    if (!presetTouched) setSelectedPresetId(packaging?.presetId && packaging.key !== NEEDS_REVIEW_KEY ? packaging.presetId : "");
    setModalOpen(true);
    setModalError(null);
    setModalRates([]);
    setModalShipmentId(null);
    setModalSelectedRateId(null);
    setModalUserTouchedRate(false);
  };

  const closeModal = () => {
    setModalOpen(false);
    setModalError(null);
  };

  // Re-quotes live EasyPost rates whenever the popup opens or the preset
  // selection changes. Never buys anything.
  useEffect(() => {
    if (!modalOpen || !order || !selectedPreset) return;
    let cancelled = false;
    const fetchRates = async () => {
      setModalQuoting(true);
      setModalError(null);
      try {
        const payload = await authedFetch(`/api/fulfillments/${orderId}/rates`, {
          parcel: {
            length_in: selectedPreset.length_in,
            width_in: selectedPreset.width_in,
            height_in: selectedPreset.height_in,
            weight_oz: totalParcelWeightOz,
          },
          shippingAddress: order.shippingAddress,
          shippingMethodTitle: order.shippingMethodTitle,
        });
        if (cancelled) return;
        const rates: EasyPostRateOption[] = payload.rates || [];
        setModalRates(rates);
        setModalShipmentId(payload.easypostShipmentId || null);
        setModalSelectedRateId((prev) => {
          if (!modalUserTouchedRate) return payload.preselectedRateId || null;
          // The employee already picked a rate manually — keep it if it's
          // still on the new quote, otherwise leave it blank. Never guess.
          return rates.some((r) => r.id === prev) ? prev : null;
        });
      } catch (err: any) {
        if (!cancelled) setModalError(err.message || "Failed to fetch shipping rates.");
      } finally {
        if (!cancelled) setModalQuoting(false);
      }
    };
    fetchRates();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modalOpen, selectedPresetId]);

  const handleModalRateChange = (rateId: string) => {
    setModalSelectedRateId(rateId || null);
    setModalUserTouchedRate(true);
  };

  const handleModalGenerateLabel = async () => {
    if (!modalShipmentId || !modalSelectedRateId) return;
    setModalBuying(true);
    setModalError(null);
    try {
      const payload = await authedFetch(`/api/fulfillments/${orderId}/buy-label`, {
        easypostShipmentId: modalShipmentId,
        rateId: modalSelectedRateId,
        ...(needsNewLabel ? { notifyCustomer } : {}),
        // Ops Metrics details already on screen (package names and weights only).
        opsMeta: {
          suggestedPackage: packaging?.suggestionLabel ?? null,
          chosenPackage: selectedPreset?.nickname ?? null,
          tareOz: selectedPreset?.tare_weight_oz ?? null,
          parcelWeightOz: totalParcelWeightOz,
          cheapestRate: modalRates.length ? Math.min(...modalRates.map((r) => Number(r.rate)).filter((n) => Number.isFinite(n))) : null,
        },
      });
      setFulfillmentLog({
        id: payload.logId,
        tracking_number: payload.trackingNumber,
        carrier: payload.carrier,
        service: payload.service,
        label_url: payload.labelUrl,
      });
      // A replacement label on a fulfilled order never changes its status.
      if (!payload.replacement) setStatus("label_generated");
      setLabelNotice(
        payload.replacement
          ? payload.shopify?.ok
            ? { tone: "ok", text: `Replacement label created. Shopify now shows tracking number ${payload.trackingNumber}.` }
            : { tone: "warn", text: "The new label was created, but Shopify still shows the old tracking number." }
          : null,
      );
      setModalOpen(false);
      await reloadLabels();
    } catch (err: any) {
      setModalError(err.message || "Failed to generate the label.");
    } finally {
      setModalBuying(false);
    }
  };

  const handlePrintLabel = async () => {
    if (!fulfillmentLog?.label_url || !orderId || !activeLabel) return;
    setPrintingLabel(true);
    setLabelActionError(null);
    try {
      window.open(fulfillmentLog.label_url, "_blank", "noopener,noreferrer");
      // Records printed_at; Label Generated becomes Label Printed. A
      // replacement label on a fulfilled order keeps the order fulfilled.
      const payload = await authedFetch(`/api/fulfillments/${orderId}/print-label`, { logId: activeLabel.id });
      if (payload?.status) setStatus(payload.status as FulfillmentStatus);
      await reloadLabels();
    } catch (err) {
      setLabelActionError((err as Error).message || "Couldn't record the print.");
    } finally {
      setPrintingLabel(false);
    }
  };

  const handleRefundAction = async (label: LabelRow, action: "retry" | "check") => {
    if (!orderId) return;
    setLabelBusyId(label.id);
    setLabelActionError(null);
    try {
      const payload = await authedFetch(`/api/fulfillments/${orderId}/refund`, { logId: label.id, action });
      const r = payload.refund as { status: string; message: string | null };
      setLabelNotice({
        tone: r.status === "rejected" || r.status === "error" ? "warn" : "ok",
        text:
          r.status === "submitted"
            ? "Refund requested."
            : r.status === "refunded"
              ? "Postage refunded."
              : r.status === "rejected"
                ? `EasyPost rejected the refund: ${sentence(r.message, "no reason given")} You may not get this postage back.`
                : r.status === "not_applicable"
                  ? "No refund was needed."
                  : `The refund request failed: ${sentence(r.message, "unknown error")}`,
      });
      await reloadLabels();
    } catch (err) {
      setLabelActionError((err as Error).message || "Couldn't reach EasyPost.");
    } finally {
      setLabelBusyId(null);
    }
  };

  const handleRetryShopify = async () => {
    if (!orderId || !activeLabel) return;
    setShopifyRetrying(true);
    setLabelActionError(null);
    try {
      await authedFetch(`/api/fulfillments/${orderId}/shopify-tracking`, { logId: activeLabel.id });
      setLabelNotice({ tone: "ok", text: `Shopify now shows tracking number ${activeLabel.tracking_number}.` });
    } catch (err) {
      setLabelActionError((err as Error).message || "Shopify could not be updated.");
    } finally {
      setShopifyRetrying(false);
      await reloadLabels();
    }
  };

  const handleVoidLabel = async (note: string) => {
    if (!orderId) return;
    setVoidingLabel(true);
    setVoidLabelError(null);
    try {
      const payload = await authedFetch(`/api/fulfillments/${orderId}/void-label`, { note });
      setFulfillmentLog(null);
      setVoidModalOpen(false);
      // Not fulfilled: back to Picked if the order still holds a staging box,
      // otherwise Preparing Shipment. Fulfilled: stays fulfilled.
      setStatus((payload?.status as FulfillmentStatus) || "preparing_shipment");
      const refund = payload?.refund ?? { status: null, message: null };
      setLabelNotice({ tone: refund.status === "submitted" || refund.status === "refunded" || refund.status === "not_applicable" ? "ok" : "warn", text: voidOutcomeText(refund) });
      await reloadLabels();
    } catch (err: any) {
      setVoidLabelError(err.message || "Failed to void this label.");
    } finally {
      setVoidingLabel(false);
    }
  };

  const handleMarkFulfilled = async () => {
    if (!orderId) return;
    setMarkingFulfilled(true);
    setMarkFulfilledError(null);
    try {
      await authedFetch(`/api/fulfillments/${orderId}/mark-fulfilled`, {});
      setStatus("fulfilled");
      setPackagingReloadKey((k) => k + 1);
    } catch (err: any) {
      setMarkFulfilledError(err.message || "Failed to mark this order fulfilled.");
    } finally {
      setMarkingFulfilled(false);
    }
  };

  // --- Packaging override / return to picking ------------------------------

  const handlePackagingOverride = async (clear: boolean) => {
    if (!orderId || !packaging) return;
    setPackagingBusy(true);
    setPackagingError(null);
    try {
      if (clear) {
        await authedFetch(`/api/fulfillments/${orderId}/packaging`, { action: "clear" });
      } else {
        await authedFetch(`/api/fulfillments/${orderId}/packaging`, {
          action: "set",
          target: overrideChoice === NEEDS_REVIEW_KEY ? "needs_review" : "preset",
          presetId: overrideChoice === NEEDS_REVIEW_KEY ? null : overrideChoice,
          previousLabel: packaging.label,
        });
      }
      setPackagingReloadKey((k) => k + 1);
    } catch (err: any) {
      setPackagingError(err.message || "Couldn't change the package.");
    } finally {
      setPackagingBusy(false);
    }
  };

  const handleReturnToPicking = async () => {
    if (!orderId) return;
    setPackagingBusy(true);
    setPackagingError(null);
    try {
      await authedFetch(`/api/fulfillments/${orderId}/return-to-picking`, {});
      setStatus("preparing_shipment");
      setReturnConfirmOpen(false);
      setPackagingReloadKey((k) => k + 1);
    } catch (err: any) {
      setPackagingError(err.message || "Couldn't return this order to picking.");
    } finally {
      setPackagingBusy(false);
    }
  };

  // --- Editable shipping address ------------------------------------------

  const handleAddressDraftField = (field: keyof NonNullable<typeof addressDraft>, value: string) => {
    setAddressDraft((prev) => (prev ? { ...prev, [field]: value } : prev));
    setAddressSaved(false);
  };

  const handleSaveAddress = async () => {
    if (!orderId || !addressDraft) return;
    if (
      !addressDraft.address1.trim() ||
      !addressDraft.city.trim() ||
      !addressDraft.province.trim() ||
      !addressDraft.zip.trim() ||
      !addressDraft.country.trim()
    ) {
      setAddressSaveError("Street address, city, state, zip, and country are required.");
      return;
    }
    setAddressSaving(true);
    setAddressSaveError(null);
    setAddressSaved(false);
    try {
      const payload = await authedFetch(`/api/fulfillments/${orderId}/update-address`, addressDraft);
      const shippingAddress = payload.shippingAddress as CanonicalAddress | null;
      setOrder((prev) => (prev ? { ...prev, shippingAddress } : prev));
      setAddressSaved(true);
      setEditingAddress(false);
    } catch (err: any) {
      setAddressSaveError(err.message || "Failed to save this address.");
    } finally {
      setAddressSaving(false);
    }
  };

  const handleCancelAddressEdit = () => {
    const a = order?.shippingAddress;
    if (a) {
      setAddressDraft({
        address1: a.address1 ?? "",
        address2: a.address2 ?? "",
        city: a.city ?? "",
        province: a.province ?? "",
        zip: a.zip ?? "",
        country: a.country ?? "",
      });
    }
    setAddressSaveError(null);
    setEditingAddress(false);
  };

  // The link itself opens Google Maps in a new tab; this records the check
  // for the address that was opened, without leaving the page.
  const handleAddressChecked = async () => {
    const a = order?.shippingAddress;
    if (!orderId || !a) return;
    const hash = addressHash(a);
    setAddressCheckError(null);
    const { data, error } = await supabase.rpc("mark_order_address_verified", {
      p_order_id: orderId,
      p_address_hash: hash,
    });
    if (error) {
      setAddressCheckError(`The check could not be saved: ${error.message}`);
      return;
    }
    const row = (data ?? {}) as { verified_at?: string; verified_by_first_name?: string | null };
    setAddressVerification({
      verifiedAt: row.verified_at ?? new Date().toISOString(),
      verifiedByFirstName: row.verified_by_first_name ?? null,
      hash,
    });
  };

  // --- Manual Order Flagging ------------------------------------------------

  const handleOpenFlagModal = () => {
    setFlagReasonDraft(flaggedReason ?? "");
    setFlagError(null);
    setFlagModalOpen(true);
  };

  const handleCloseFlagModal = () => {
    setFlagModalOpen(false);
    setFlagError(null);
  };

  const handleSubmitFlag = async () => {
    if (!orderId) return;
    const reason = flagReasonDraft.trim();
    if (!reason) {
      setFlagError("A reason is required to flag this order.");
      return;
    }
    setFlagSubmitting(true);
    setFlagError(null);
    try {
      const nowIso = new Date().toISOString();
      const { error } = await supabase.from("order_status").upsert(
        {
          shopify_order_id: orderId,
          is_flagged: true,
          flagged_reason: reason,
          flagged_at: nowIso,
          // The database records the signed-in employee's name and account.
          flagged_by: me?.fullName ?? null,
          updated_at: nowIso,
        },
        { onConflict: "shopify_order_id" },
      );
      if (error) throw new Error(error.message);
      notifyOrderFlagged(supabase, orderId); // team alert email (fire and forget; never affects the flag)
      setIsFlagged(true);
      setFlaggedReason(reason);
      // A new flag, or an edited reason on an automatic flag, is a manual flag.
      setFlagSource("manual");
      setFlaggedAt(nowIso);
      setFlaggedBy(me?.fullName ?? null);
      setFlagModalOpen(false);
    } catch (err: any) {
      setFlagError(err.message || "Failed to flag this order.");
    } finally {
      setFlagSubmitting(false);
    }
  };

  const handleUnflag = async () => {
    if (!orderId) return;
    setUnflagSubmitting(true);
    setUnflagError(null);
    if (flagSource === "auto_out_of_stock") {
      try {
        await authedFetch(`/api/fulfillments/${orderId}/unflag`, {});
        setIsFlagged(false);
        setFlaggedReason(null);
        setFlaggedAt(null);
        setFlaggedBy(null);
        setFlagSource(null);
        setFlagDetail(null);
      } catch (err: any) {
        setUnflagError(err.message || "Couldn't unflag this order.");
      } finally {
        setUnflagSubmitting(false);
        setUnflagConfirming(false);
      }
      return;
    }
    try {
      const nowIso = new Date().toISOString();
      const { error } = await supabase.from("order_status").upsert(
        {
          shopify_order_id: orderId,
          is_flagged: false,
          flagged_reason: null,
          flagged_at: null,
          flagged_by: null,
          updated_at: nowIso,
        },
        { onConflict: "shopify_order_id" },
      );
      if (!error) {
        setIsFlagged(false);
        setFlaggedReason(null);
        setFlaggedAt(null);
        setFlaggedBy(null);
      }
    } finally {
      setUnflagSubmitting(false);
      setUnflagConfirming(false);
    }
  };

  return (
    <AuthGuard>
      <div className="mx-auto max-w-4xl space-y-6">
        <section>
          <Link
            href="/fulfillments"
            className="mb-2 inline-block text-[11px] font-medium text-success-700 underline"
          >
            ← Back to Fulfillments
          </Link>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-2xl font-semibold text-fg-1">
                {order ? order.name : "Order"}
              </h1>
              {order && <CopyButton text={order.name} what="order number" />}
              {order && (
                <span className={fulfillmentStatusBadge(status).className}>
                  {fulfillmentStatusBadge(status).label}
                </span>
              )}
              {order && needsNewLabel && (
                <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold leading-4 bg-amber-200 text-fg" data-testid="needs-new-label-badge">
                  Needs new label
                </span>
              )}
            </div>
            {order && (
              <div className="flex flex-wrap items-center gap-2">
                {isFlagged ? (
                  <>
                    <button
                      type="button"
                      onClick={handleOpenFlagModal}
                      className="rounded-md border border-line-strong bg-surface px-3 py-1.5 text-xs font-medium text-fg-2 shadow-sm hover:bg-surface-muted"
                    >
                      Edit Reason
                    </button>
                    {unflagConfirming ? (
                      <span className="flex items-center gap-2 text-xs text-fg-3">
                        Unflag this order?
                        <button
                          type="button"
                          onClick={handleUnflag}
                          disabled={unflagSubmitting}
                          className="rounded-md bg-red-600 px-2 py-1 text-[11px] font-medium text-white shadow-sm hover:bg-red-700 disabled:cursor-not-allowed disabled:opacity-70"
                        >
                          {unflagSubmitting ? "Unflagging…" : "Yes, unflag"}
                        </button>
                        <button
                          type="button"
                          onClick={() => setUnflagConfirming(false)}
                          className="rounded-md border border-line-strong bg-surface px-2 py-1 text-[11px] font-medium text-fg-2 hover:bg-surface-muted"
                        >
                          Cancel
                        </button>
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setUnflagConfirming(true)}
                        className="rounded-md border border-red-300 bg-surface px-3 py-1.5 text-xs font-medium text-danger-700 shadow-sm hover:bg-red-50"
                      >
                        Unflag Order
                      </button>
                    )}
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={handleOpenFlagModal}
                    className="rounded-md bg-red-600 px-3 py-1.5 text-xs font-medium text-white shadow-sm hover:bg-red-700"
                  >
                    Flag Order
                  </button>
                )}
              </div>
            )}
          </div>
          {order && (
            <p className="text-sm text-fg">Placed {formatDate(order.createdAt)}</p>
          )}
          {isFlagged && (
            <div
              className="mt-3 rounded-md border border-red-300 bg-red-50 px-3 py-2 text-xs text-danger-800"
              role="alert"
            >
              <p className="font-semibold">Flagged: {flaggedReason}</p>
              {flagSource === "auto_out_of_stock" && flagDetail?.length ? (
                <ul className="mt-1 list-disc pl-4 text-fg" data-testid="out-of-stock-detail">
                  {flagDetail.map((d) => (
                    <li key={d.product}>
                      {d.product}: needs {d.needed}, available {d.available}, short by {d.short_by}
                    </li>
                  ))}
                </ul>
              ) : null}
              <p className="mt-0.5 text-danger-700">
                {flaggedBy ? `By ${flaggedBy}` : "By an unknown user"}
                {flaggedAt ? ` on ${formatDate(flaggedAt)}` : ""}
              </p>
              {unflagError && <p className="mt-1 font-medium text-fg">{unflagError}</p>}
            </div>
          )}
        </section>

        {orderLoading ? (
          <Skeleton variant="detail" label="Loading order" />
        ) : orderError ? (
          <p className="text-xs text-danger-600" role="alert">
            {orderError}
          </p>
        ) : !order ? (
          <p className="text-xs text-fg">Order not found.</p>
        ) : (
          <>
            <section className="grid items-start gap-6 md:grid-cols-2" data-testid="order-top-cards">
              <div className="rounded-lg border border-line bg-surface p-4 shadow-sm" data-testid="customer-card">
                <h2 className="mb-3 text-sm font-semibold text-fg-1">Customer</h2>
                <dl className="space-y-1 text-xs text-fg-3">
                  <div className="flex justify-between gap-4">
                    <dt className="text-fg-subtle">Name</dt>
                    <dd className="text-right">{order.customerName}</dd>
                  </div>
                  <div className="flex justify-between gap-4">
                    <dt className="text-fg-subtle">Email</dt>
                    <dd className="text-right">
                      {order.customerEmail || "—"}
                      {order.customerEmail ? <CopyButton text={order.customerEmail} what="customer email" className="ml-1" /> : null}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-4">
                    <dt className="text-fg-subtle">Phone</dt>
                    <dd className="text-right">{order.customerPhone || "—"}</dd>
                  </div>
                </dl>

                <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-fg-1">Shipping Address</h3>
                  {status === "fulfilled" && (
                    <span className="text-[11px] text-fg-subtle">Locked (fulfilled)</span>
                  )}
                </div>
                {!order.shippingAddress || !addressDraft ? (
                  <p className="mt-2 text-xs text-fg">No shipping address on file.</p>
                ) : editingAddress ? (
                  <div className="mt-2 space-y-2" data-testid="address-edit">
                      <div className="grid gap-2 sm:grid-cols-2">
                        <input
                          value={addressDraft.address1}
                          onChange={(e) => handleAddressDraftField("address1", e.target.value)}
                          placeholder="Address line 1"
                          disabled={status === "fulfilled"}
                          className={`${inputClassName} sm:col-span-2 disabled:cursor-not-allowed disabled:bg-surface-strong disabled:opacity-70`}
                        />
                        <input
                          value={addressDraft.address2}
                          onChange={(e) => handleAddressDraftField("address2", e.target.value)}
                          placeholder="Address line 2 (optional)"
                          disabled={status === "fulfilled"}
                          className={`${inputClassName} sm:col-span-2 disabled:cursor-not-allowed disabled:bg-surface-strong disabled:opacity-70`}
                        />
                        <input
                          value={addressDraft.city}
                          onChange={(e) => handleAddressDraftField("city", e.target.value)}
                          placeholder="City"
                          disabled={status === "fulfilled"}
                          className={`${inputClassName} disabled:cursor-not-allowed disabled:bg-surface-strong disabled:opacity-70`}
                        />
                        <input
                          value={addressDraft.province}
                          onChange={(e) => handleAddressDraftField("province", e.target.value)}
                          placeholder="State/Province"
                          disabled={status === "fulfilled"}
                          className={`${inputClassName} disabled:cursor-not-allowed disabled:bg-surface-strong disabled:opacity-70`}
                        />
                        <input
                          value={addressDraft.zip}
                          onChange={(e) => handleAddressDraftField("zip", e.target.value)}
                          placeholder="ZIP"
                          disabled={status === "fulfilled"}
                          className={`${inputClassName} disabled:cursor-not-allowed disabled:bg-surface-strong disabled:opacity-70`}
                        />
                        <input
                          value={addressDraft.country}
                          onChange={(e) => handleAddressDraftField("country", e.target.value)}
                          placeholder="Country"
                          disabled={status === "fulfilled"}
                          className={`${inputClassName} disabled:cursor-not-allowed disabled:bg-surface-strong disabled:opacity-70`}
                        />
                      </div>

                      {labelAlreadyPurchased && (
                        <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-warning-800">
                          A label was already purchased for this order&apos;s previous address.
                          Saving a different address here won&apos;t change that label — void it
                          and generate a new one afterward if the address changed.
                        </p>
                      )}

                      {addressSaveError && (
                        <p className="text-xs text-danger-600" role="alert">
                          {addressSaveError}
                        </p>
                      )}

                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={handleSaveAddress}
                        disabled={addressSaving}
                        className="rounded-md bg-emerald-700 px-3 py-1.5 text-xs font-medium text-white shadow-sm hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-70"
                      >
                        {addressSaving ? "Saving…" : "Save Address"}
                      </button>
                      <button
                        type="button"
                        onClick={handleCancelAddressEdit}
                        disabled={addressSaving}
                        className="rounded-md border border-line-strong bg-surface px-3 py-1.5 text-xs font-medium text-fg hover:bg-surface-muted disabled:cursor-not-allowed disabled:opacity-70"
                      >
                        Cancel
                      </button>
                    </div>
                    <MapsCheckButton
                      address={order.shippingAddress}
                      disabled={addressDirty}
                      onOpened={handleAddressChecked}
                    />
                  </div>
                ) : (
                  <div className="mt-2" data-testid="address-text">
                    <address className="text-xs not-italic leading-5 text-fg">
                      {order.shippingAddress.name && <div>{order.shippingAddress.name}</div>}
                      {order.shippingAddress.address1 && <div>{order.shippingAddress.address1}</div>}
                      {order.shippingAddress.address2 && <div>{order.shippingAddress.address2}</div>}
                      <div>
                        {[order.shippingAddress.city, [order.shippingAddress.province, order.shippingAddress.zip].filter(Boolean).join(" ")]
                          .filter(Boolean)
                          .join(", ")}
                      </div>
                      {order.shippingAddress.country && <div>{order.shippingAddress.country}</div>}
                    </address>
                    {addressSaved && !addressSaveError && (
                      <p className="mt-1 text-xs font-medium text-success-700">Address saved.</p>
                    )}
                    <div className="mt-2 flex flex-wrap gap-2">
                      <MapsCheckButton address={order.shippingAddress} disabled={false} onOpened={handleAddressChecked} />
                      {status !== "fulfilled" && (
                        <button
                          type="button"
                          onClick={() => {
                            setAddressSaved(false);
                            setEditingAddress(true);
                          }}
                          className="rounded-md border border-line-strong bg-surface px-3 py-1.5 text-xs font-medium text-fg hover:bg-surface-muted"
                        >
                          Edit
                        </button>
                      )}
                    </div>
                  </div>
                )}
                {order.shippingAddress && (
                  <div className="mt-2 text-[11px] text-fg" aria-live="polite" data-testid="address-check-status">
                    {addressVerified && addressVerification?.verifiedAt
                      ? `Address checked by ${addressVerification.verifiedByFirstName || "an unknown user"} on ${formatNyDateTime(addressVerification.verifiedAt)}`
                      : null}
                    {addressCheckError && (
                      <span className="text-danger-700" role="alert">
                        {addressCheckError}
                      </span>
                    )}
                  </div>
                )}
              </div>

              <div className="rounded-lg border border-line bg-surface p-4 shadow-sm" data-testid="package-card">
                <h2 className="mb-3 text-sm font-semibold text-fg-1">Package</h2>
                {presets.length === 0 ? (
                  <p className="text-xs text-fg">
                    No package presets yet.{" "}
                    <Link href="/fulfillments" className="font-medium text-success-700 underline">
                      Add one on the Fulfillments page
                    </Link>{" "}
                    to compute total parcel weight.
                  </p>
                ) : (
                  <div className="max-w-xs">
                    <label className="mb-1 block text-xs font-medium text-fg-2">
                      Package preset
                    </label>
                    <select
                      value={selectedPresetId}
                      onChange={(e) => {
                        setSelectedPresetId(e.target.value);
                        setPresetTouched(true);
                      }}
                      className="w-full rounded-md border border-line-strong bg-surface px-2 py-1.5 text-xs text-fg shadow-sm focus:border-emerald-600 focus:outline-none focus:ring-1 focus:ring-emerald-600"
                    >
                      <option value="">Select a package…</option>
                      {presets.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.nickname} ({p.length_in}×{p.width_in}×{p.height_in} in, {p.tare_weight_oz} oz tare)
                        </option>
                      ))}
                    </select>
                    <p className="mt-1 text-[11px] text-fg">
                      This also drives the Generate Label popup — it pre-selects the suggested
                      package (see Packaging above), and you can change it there too.
                    </p>
                  </div>
                )}

                <div className="mt-4 rounded-md bg-surface-muted px-3 py-2 text-xs">
                  <div className="flex justify-between">
                    <span className="text-fg-subtle">Total product weight</span>
                    <span className="text-fg-2">{order.totalProductWeightOz.toFixed(2)} oz</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-fg-subtle">Package tare weight</span>
                    <span className="text-fg-2">
                      {selectedPreset ? selectedPreset.tare_weight_oz.toFixed(2) : "0.00"} oz
                    </span>
                  </div>
                  <div className="mt-1 flex justify-between border-t border-line pt-1 font-medium">
                    <span className="text-fg-1">Total parcel weight</span>
                    <span className="text-fg-1">{totalParcelWeightOz.toFixed(2)} oz</span>
                  </div>
                </div>

                <div className="mt-4 space-y-3">
                  {needsNewLabel && (
                    <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-fg ring-1 ring-amber-300" data-testid="needs-new-label-banner">
                      Label voided. Shopify still shows tracking number {shopifyTrackingNumber ?? "—"}. Generate a replacement label.
                    </p>
                  )}
                  {labelNotice && (
                    <p
                      className={`rounded-md px-3 py-2 text-xs text-fg ring-1 ${labelNotice.tone === "ok" ? "bg-emerald-50 ring-emerald-300" : "bg-amber-50 ring-amber-300"}`}
                      role="status"
                      data-testid="label-notice"
                    >
                      {labelNotice.text}
                    </p>
                  )}
                  {labelActionError && (
                    <p className="text-xs text-danger-700" role="alert">
                      {labelActionError}
                    </p>
                  )}
                  {!fulfillmentLog?.label_url ? (
                    <div>
                      <button
                        type="button"
                        onClick={handleOpenGenerateLabel}
                        disabled={presets.length === 0 || status === "preparing_shipment" || (status === "fulfilled" && !needsNewLabel) || !addressVerified}
                        className="rounded-md bg-emerald-700 px-3 py-1.5 text-xs font-medium text-white shadow-sm hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-70"
                      >
                        Generate Label
                      </button>
                      {!addressVerified && status !== "preparing_shipment" && presets.length > 0 && (
                        <span className="ml-2 text-[11px] text-fg" data-testid="address-check-needed">
                          Check the address on Google Maps first.
                        </span>
                      )}
                      {status === "preparing_shipment" ? (
                        <p className="mt-1 text-[11px] text-fg">
                          Pick this order first: assign a staging box on the{" "}
                          <Link href="/fulfillments/pick-list" className="font-medium text-success-800 underline">
                            Pick List
                          </Link>
                          .
                        </p>
                      ) : presets.length === 0 ? (
                        <p className="mt-1 text-[11px] text-fg-muted">
                          Add a package preset above first.
                        </p>
                      ) : null}
                    </div>
                  ) : (
                    <div className="rounded-md border border-line bg-surface p-3 text-xs">
                      <p className="font-medium text-fg-1">
                        {fulfillmentLog.carrier} {fulfillmentLog.service}
                      </p>
                      <p className="text-fg-muted">
                        Tracking: {fulfillmentLog.tracking_number}
                        {fulfillmentLog.tracking_number ? <CopyButton text={fulfillmentLog.tracking_number} what="tracking number" className="ml-1" /> : null}
                      </p>
                      <div className="mt-2 flex gap-2">
                        <button
                          type="button"
                          onClick={handlePrintLabel}
                          disabled={printingLabel}
                          className="rounded-md border border-line-strong px-3 py-1.5 text-xs font-medium text-fg-3 hover:bg-surface-muted disabled:cursor-not-allowed disabled:opacity-70"
                        >
                          {printingLabel ? "Opening…" : "Print Label"}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setVoidLabelError(null);
                            setVoidModalOpen(true);
                          }}
                          disabled={voidingLabel}
                          className="rounded-md border border-red-300 px-3 py-1.5 text-xs font-medium text-danger-700 hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-70"
                        >
                          {voidingLabel ? "Voiding…" : "Void Label"}
                        </button>
                      </div>
                      {activeLabel?.is_replacement && activeLabel.shopify_sync_error && !activeLabel.shopify_tracking_synced_at && (
                        <div className="mt-2 rounded-md bg-amber-50 px-2 py-1.5 text-[11px] text-fg ring-1 ring-amber-300" data-testid="shopify-sync-warning">
                          The new label was created, but Shopify still shows the old tracking number.
                          <div className="mt-0.5">Shopify said: {activeLabel.shopify_sync_error}</div>
                          <button
                            type="button"
                            onClick={handleRetryShopify}
                            disabled={shopifyRetrying}
                            className="mt-1 rounded-md border border-line-strong bg-surface px-2 py-1 text-[11px] font-medium text-fg hover:bg-surface-muted disabled:opacity-70"
                          >
                            {shopifyRetrying ? "Updating Shopify…" : "Retry Shopify update"}
                          </button>
                        </div>
                      )}
                    </div>
                  )}

                  {status === "fulfilled" ? (
                    <p className="text-xs font-medium text-success-700">
                      This order has been marked fulfilled in Shopify.
                    </p>
                  ) : (
                    <div>
                      <button
                        type="button"
                        onClick={handleMarkFulfilled}
                        disabled={status !== "label_printed" || markingFulfilled}
                        className="rounded-md bg-inverse px-3 py-1.5 text-xs font-medium text-white shadow-sm hover:bg-inverse-hover disabled:cursor-not-allowed disabled:opacity-70"
                      >
                        {markingFulfilled ? "Marking fulfilled…" : "Mark Fulfilled"}
                      </button>
                      {status !== "label_printed" && (
                        <p className="mt-1 text-[11px] text-fg-muted">
                          Print the label first to enable this.
                        </p>
                      )}
                      {markFulfilledError && (
                        <p className="mt-1 text-xs text-danger-600" role="alert">
                          {markFulfilledError}
                        </p>
                      )}
                    </div>
                  )}
                </div>
              </div>
            </section>

            <section className="rounded-lg border border-line bg-surface p-4 shadow-sm">
              <h2 className="mb-3 text-sm font-semibold text-fg-1">Shipping Method</h2>
              <p className="text-xs text-fg-3">
                {order.shippingMethodTitle || "No shipping method on the order."}
              </p>
              <p className="mt-1 text-[11px] text-fg-subtle">
                This is what the customer chose in Shopify — kept here as a reference while
                you confirm the carrier/service in the Generate Label popup.
              </p>
            </section>

            <section className="rounded-lg border border-line bg-surface p-4 shadow-sm">
              <h2 className="mb-3 text-sm font-semibold text-fg-1">Line Items</h2>
              <div className="overflow-x-auto">
                <table className="min-w-full border-collapse text-left text-xs">
                  <thead className="bg-surface-muted text-[11px] uppercase tracking-wide text-fg-subtle">
                    <tr>
                      <th className="px-3 py-2 font-medium">Item</th>
                      <th className="px-3 py-2 font-medium">SKU</th>
                      <th className="px-3 py-2 font-medium">Qty</th>
                      <th className="px-3 py-2 font-medium">Unit Weight</th>
                      <th className="px-3 py-2 font-medium">Extended Weight</th>
                    </tr>
                  </thead>
                  <tbody>
                    {resolvedLineItems.map((li, idx) => {
                      if (li.components.length === 0) {
                        // No variant_component_map row for this exact Shopify
                        // line item name yet — show the raw name with a clear
                        // warning rather than silently guessing packing/weight.
                        return (
                          <tr key={`${li.name}-${idx}`} className="border-b border-amber-200 bg-amber-50">
                            <td className="px-3 py-2">
                              <div className="text-fg-1">{li.name}</div>
                              <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] font-medium text-warning-800">
                                <span>⚠ Unmapped — map this variant before fulfilling</span>
                                <FeatureLink feature="fulfillment.sales_data" fallback={<span className="text-fg">Ask an admin to map this line item</span>}
                                  href={`/settings/variant-mapping?lineitem=${encodeURIComponent(li.name)}`}
                                  className="rounded-md bg-amber-700 px-2 py-0.5 text-white shadow-sm hover:bg-amber-800"
                                >
                                  Map this
                                </FeatureLink>
                              </div>
                            </td>
                            <td className="px-3 py-2 text-fg-3">{li.sku || "—"}</td>
                            <td className="px-3 py-2 text-fg-3">{li.quantity}</td>
                            <td className="px-3 py-2 text-fg-3">
                              {li.unitWeightOz.toFixed(2)} oz
                            </td>
                            <td className="px-3 py-2 text-fg-3">
                              {li.extendedWeightOz.toFixed(2)} oz
                            </td>
                          </tr>
                        );
                      }
                      // Mapped — one row per real packable component. Weight
                      // is shown once for the whole original line item (via
                      // rowSpan), not split per component: Shopify's own
                      // per-line-item weight is already correct as a total,
                      // and splitting it would fabricate precision that
                      // doesn't exist per component.
                      return li.components.map((c, cIdx) => (
                        <tr key={`${li.name}-${idx}-${cIdx}`} className="border-b border-line-soft">
                          <td className="px-3 py-2 text-fg-1">{c.productName}</td>
                          {cIdx === 0 && (
                            <td
                              className="px-3 py-2 text-fg-3"
                              rowSpan={li.components.length}
                            >
                              {li.sku || "—"}
                            </td>
                          )}
                          <td className="px-3 py-2 text-fg-3">{c.qty}</td>
                          {cIdx === 0 && (
                            <>
                              <td
                                className="px-3 py-2 text-fg-3"
                                rowSpan={li.components.length}
                              >
                                {li.unitWeightOz.toFixed(2)} oz
                              </td>
                              <td
                                className="px-3 py-2 text-fg-3"
                                rowSpan={li.components.length}
                              >
                                {li.extendedWeightOz.toFixed(2)} oz
                              </td>
                            </>
                          )}
                        </tr>
                      ));
                    })}
                  </tbody>
                  <tfoot>
                    <tr>
                      <td colSpan={4} className="px-3 py-2 text-right font-medium text-fg-1">
                        Total product weight
                      </td>
                      <td className="px-3 py-2 font-medium text-fg-1">
                        {order.totalProductWeightOz.toFixed(2)} oz
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </section>

            {batchInfo && (batchInfo.plan || batchInfo.picks.length > 0) && (
              <section className="rounded-lg border border-line bg-surface p-4 text-fg shadow-sm" aria-label="Batches" data-testid="batches-card">
                <div className="mb-2 flex flex-wrap items-center gap-2">
                  <h2 className="text-sm font-semibold text-fg">Finished goods batches</h2>
                  {batchInfo.picks.some((p) => p.isOverride && !p.reversedAt) && (
                    <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold leading-4 bg-violet-100 text-fg">Picked from different batch</span>
                  )}
                </div>
                {batchInfo.picks.some((p) => !p.reversedAt) ? (
                  <ul className="space-y-0.5 text-sm">
                    {batchInfo.picks
                      .filter((p) => !p.reversedAt)
                      .map((p) => (
                        <li key={p.id}>
                          Picked {p.qty}x {p.productName} from Batch {p.batchCode} <BatchExpTag date={p.expirationDate} />
                          {p.isOverride && p.overrideReason ? ` (${p.overrideReason})` : ""}
                        </li>
                      ))}
                  </ul>
                ) : batchInfo.plan ? (
                  <ul className="space-y-0.5 text-sm">
                    {batchInfo.plan.lines.map((l) => (
                      <li key={l.productId}>
                        {l.qty}x {l.productName}:{" "}
                        {l.shortBy > 0
                          ? `short by ${l.shortBy}`
                          : l.parts.map((part, i) => (
                              <Fragment key={part.batchId ?? part.batchCode}>
                                {i > 0 ? ", " : ""}
                                {l.parts.length === 1 ? `pull from Batch ${part.batchCode}` : `Batch ${part.batchCode} x${part.qty}`}{" "}
                                <BatchExpTag date={part.batchId ? batchInfo.expirationByBatchId?.[part.batchId] : null} />
                              </Fragment>
                            ))}
                      </li>
                    ))}
                    {batchInfo.plan.lines.length === 0 && <li>No batch-tracked items on this order.</li>}
                  </ul>
                ) : null}
              </section>
            )}

            {packaging && (
              <section
                className="rounded-lg border border-line bg-surface p-4 text-fg shadow-sm"
                aria-label="Packaging"
                data-testid="packaging-card"
              >
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-sm font-semibold text-fg">Packaging</h2>
                  <span className="text-xs text-fg">
                    Staging box:{" "}
                    <strong data-testid="packaging-box">{stagingBoxLabel ?? (status === "preparing_shipment" ? "Not picked yet" : "—")}</strong>
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <PackageBadge pkg={packaging} />
                </div>
                <p className="mt-1 text-xs text-fg">{packaging.reason}</p>
                {packaging.overridden && (
                  <p className="mt-1 text-xs text-fg">
                    Original suggestion: {packaging.suggestionLabel} ({packaging.suggestion.reason})
                  </p>
                )}
                <table className="mt-3 text-left text-xs text-fg">
                  <thead>
                    <tr>
                      <th className="pr-4 font-medium">Product</th>
                      <th className="pr-4 font-medium">Qty</th>
                      <th className="pr-4 font-medium">Points each</th>
                      <th className="pr-4 font-medium">Points</th>
                      <th className="font-medium">Smallest allowed</th>
                    </tr>
                  </thead>
                  <tbody>
                    {packaging.suggestion.breakdown.map((b) => (
                      <tr key={b.productId}>
                        <td className="pr-4">{b.productName}</td>
                        <td className="pr-4">{b.qty}</td>
                        <td className="pr-4">{b.pointsEach ?? "Not set"}</td>
                        <td className="pr-4">{b.subtotal ?? "—"}</td>
                        <td>{b.minPackageName ?? "Any"}</td>
                      </tr>
                    ))}
                    <tr>
                      <td colSpan={3} className="pr-4 pt-1 font-medium">
                        Total
                      </td>
                      <td className="pt-1 font-medium">{packaging.suggestion.totalPoints}</td>
                      <td />
                    </tr>
                  </tbody>
                </table>

                {(status === "picked" || status === "label_generated" || status === "label_printed") && (
                  <div className="mt-4 flex flex-wrap items-end gap-2">
                    <div>
                      <label htmlFor="override-choice" className="mb-1 block text-xs font-medium text-fg">
                        Change package
                      </label>
                      <select
                        id="override-choice"
                        value={overrideChoice}
                        onChange={(e) => setOverrideChoice(e.target.value)}
                        className="rounded-md border border-line-strong bg-surface px-2 py-1.5 text-xs text-fg shadow-sm"
                      >
                        {sizedPresetList.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.nickname}
                          </option>
                        ))}
                        <option value={NEEDS_REVIEW_KEY}>Needs Review</option>
                      </select>
                    </div>
                    <button
                      type="button"
                      disabled={packagingBusy || overrideChoice === packaging.key}
                      onClick={() => handlePackagingOverride(false)}
                      className="rounded-md bg-emerald-700 px-3 py-1.5 text-xs font-medium text-white shadow-sm hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-70"
                    >
                      Save package
                    </button>
                    {packaging.overridden && (
                      <button
                        type="button"
                        disabled={packagingBusy}
                        onClick={() => handlePackagingOverride(true)}
                        className="rounded-md border border-line-strong bg-surface px-3 py-1.5 text-xs font-medium text-fg hover:bg-surface-muted disabled:cursor-not-allowed disabled:opacity-70"
                      >
                        Clear override
                      </button>
                    )}
                    {status === "picked" && (
                      <button
                        type="button"
                        disabled={packagingBusy}
                        onClick={() => {
                          setPackagingError(null);
                          setReturnConfirmOpen(true);
                        }}
                        className="rounded-md border border-red-300 bg-surface px-3 py-1.5 text-xs font-medium text-danger-700 hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-70"
                      >
                        Return to Picking
                      </button>
                    )}
                  </div>
                )}
                {(status === "label_generated" || status === "label_printed") && (
                  <p className="mt-2 text-[11px] text-fg">To return this order to picking, void the label first.</p>
                )}
                {packagingError && (
                  <p className="mt-2 text-xs text-danger-700" role="alert">
                    {packagingError}
                  </p>
                )}
              </section>
            )}

          </>
        )}

        {order && (
          <div className="mt-6">
            <LabelHistory
              labels={labels}
              busyId={labelBusyId}
              onRetryRefund={(l) => handleRefundAction(l, "retry")}
              onCheckRefund={(l) => handleRefundAction(l, "check")}
            />
          </div>
        )}

        {voidModalOpen && (
          <VoidLabelModal
            fulfilled={status === "fulfilled"}
            trackingNumber={activeLabel?.tracking_number ?? fulfillmentLog?.tracking_number ?? null}
            busy={voidingLabel}
            error={voidLabelError}
            onCancel={() => setVoidModalOpen(false)}
            onConfirm={(note) => handleVoidLabel(note)}
          />
        )}

        {modalOpen && order && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
            <div className="w-full max-w-xl rounded-md border border-line bg-surface p-4">
              <h2 className="text-sm font-semibold text-fg-1">Generate Label</h2>
              <p className="mt-1 text-xs text-fg-muted">
                Confirm the packaging and shipping method below. Nothing is purchased until you
                click Generate Label at the bottom of this popup.
              </p>

              <div className="mt-4 space-y-3">
                <div>
                  <label className="mb-1 block text-xs font-medium text-fg-2">
                    Packaging Preset
                  </label>
                  <select
                    value={selectedPresetId}
                    onChange={(e) => {
                      setSelectedPresetId(e.target.value);
                      setPresetTouched(true);
                    }}
                    className="w-full rounded-md border border-line-strong bg-surface px-2 py-1.5 text-xs text-fg shadow-sm focus:border-emerald-600 focus:outline-none focus:ring-1 focus:ring-emerald-600"
                  >
                    <option value="">Select a package…</option>
                    {presets.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.nickname} ({p.length_in}×{p.width_in}×{p.height_in} in, {p.tare_weight_oz} oz tare)
                      </option>
                    ))}
                  </select>
                  {packaging && packaging.key !== NEEDS_REVIEW_KEY && packaging.presetId !== selectedPresetId && (
                    <p className="mt-1 text-[11px] text-fg" data-testid="suggested-package-note">
                      Suggested: {packaging.label}
                    </p>
                  )}
                  {packaging && packaging.key === NEEDS_REVIEW_KEY && (
                    <p className="mt-1 text-[11px] text-fg">
                      Needs Review: {packaging.reason}. Choose the package yourself.
                    </p>
                  )}
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-fg-2">
                    Shipping Method
                  </label>
                  <select
                    value={modalSelectedRateId ?? ""}
                    onChange={(e) => handleModalRateChange(e.target.value)}
                    disabled={modalQuoting || modalRates.length === 0}
                    className="w-full rounded-md border border-line-strong bg-surface px-2 py-1.5 text-xs text-fg shadow-sm focus:border-emerald-600 focus:outline-none focus:ring-1 focus:ring-emerald-600 disabled:opacity-70"
                  >
                    <option value="">
                      {modalQuoting
                        ? "Fetching rates…"
                        : modalRates.length === 0
                          ? "No rates yet"
                          : "Select a shipping method…"}
                    </option>
                    {modalRates.map((rate) => (
                      <option key={rate.id} value={rate.id}>
                        {rate.carrier} {rate.service} — ${rate.rate}
                        {rate.delivery_days != null ? ` — ${rate.delivery_days} day${rate.delivery_days === 1 ? "" : "s"}` : ""}
                      </option>
                    ))}
                  </select>
                  {!modalQuoting && modalRates.length > 0 && !modalSelectedRateId && (
                    <p className="mt-1 text-[11px] text-fg-muted">
                      No shipping method was pre-selected automatically — pick one to match what
                      the customer chose.
                    </p>
                  )}
                </div>

                {needsNewLabel && (
                  <div>
                    <label className="flex items-center gap-2 text-xs text-fg">
                      <input
                        type="checkbox"
                        checked={notifyCustomer}
                        onChange={(e) => setNotifyCustomer(e.target.checked)}
                        className="h-4 w-4"
                      />
                      Notify customer of the new tracking number
                    </label>
                    <p className="mt-1 text-[11px] text-fg">The customer was already emailed the old tracking number.</p>
                  </div>
                )}

                {modalError && (
                  <p className="text-xs text-danger-600" role="alert">
                    {modalError}
                  </p>
                )}
              </div>

              <div className="mt-4 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={closeModal}
                  className="rounded-md border border-line-strong bg-surface px-3 py-1.5 text-xs font-medium text-fg-2 hover:bg-surface-muted"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleModalGenerateLabel}
                  disabled={!selectedPresetId || !modalSelectedRateId || modalBuying || modalQuoting}
                  className="rounded-md bg-emerald-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-70"
                >
                  {modalBuying ? "Generating…" : "Generate Label"}
                </button>
              </div>
            </div>
          </div>
        )}

        {returnConfirmOpen && order && (
          <Modal title="Return to picking" onClose={() => setReturnConfirmOpen(false)}>
            <p className="text-sm text-fg">
              Return order {order.name} to picking? The items need to go back on the shelves and{" "}
              {stagingBoxLabel ?? "its staging box"} will be freed.
            </p>
            {packagingError && (
              <p className="mt-2 text-sm text-danger-700" role="alert">
                {packagingError}
              </p>
            )}
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setReturnConfirmOpen(false)}
                className="rounded-md border border-line-strong bg-surface px-3 py-1.5 text-xs font-medium text-fg hover:bg-surface-muted"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={packagingBusy}
                onClick={handleReturnToPicking}
                className="rounded-md border border-red-300 bg-surface px-3 py-1.5 text-xs font-medium text-danger-700 hover:bg-red-50 disabled:opacity-70"
              >
                {packagingBusy ? "Returning…" : "Return to picking"}
              </button>
            </div>
          </Modal>
        )}

        {flagModalOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
            <div className="w-full max-w-xl rounded-md border border-line bg-surface p-4">
              <h2 className="text-sm font-semibold text-fg-1">
                {isFlagged ? "Edit Flag Reason" : "Flag Order"}
              </h2>
              <p className="mt-1 text-xs text-fg-muted">
                A reason is required. This is visible to the whole team on the order list and
                this page.
              </p>

              <div className="mt-4">
                <label className="mb-1 block text-xs font-medium text-fg-2">Reason</label>
                <textarea
                  value={flagReasonDraft}
                  onChange={(e) => setFlagReasonDraft(e.target.value)}
                  rows={4}
                  placeholder="Why is this order flagged?"
                  className="w-full rounded-md border border-line-strong bg-surface px-2 py-1.5 text-xs text-fg placeholder:text-placeholder shadow-sm focus:border-emerald-600 focus:outline-none focus:ring-1 focus:ring-emerald-600"
                />
                {flagError && (
                  <p className="mt-2 text-xs text-danger-600" role="alert">
                    {flagError}
                  </p>
                )}
              </div>

              <div className="mt-4 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={handleCloseFlagModal}
                  className="rounded-md border border-line-strong bg-surface px-3 py-1.5 text-xs font-medium text-fg-2 hover:bg-surface-muted"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleSubmitFlag}
                  disabled={flagSubmitting}
                  className="rounded-md bg-red-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-red-700 disabled:cursor-not-allowed disabled:opacity-70"
                >
                  {flagSubmitting ? "Saving…" : isFlagged ? "Save Reason" : "Flag Order"}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </AuthGuard>
  );
}

function MapPinIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 20 20" fill="currentColor" className="h-3.5 w-3.5 shrink-0">
      <path
        fillRule="evenodd"
        d="M10 18s6-5.33 6-10a6 6 0 1 0-12 0c0 4.67 6 10 6 10Zm0-7.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z"
        clipRule="evenodd"
      />
    </svg>
  );
}

/** A real link (opens a new tab, never blocked as a pop-up); clicking it records the check. */
function MapsCheckButton({
  address,
  disabled,
  onOpened,
}: {
  address: CanonicalAddress;
  disabled: boolean;
  onOpened: () => void;
}) {
  const className =
    "inline-flex items-center gap-1.5 rounded-md border border-line-strong bg-surface px-3 py-1.5 text-xs font-medium text-fg hover:bg-surface-muted";
  if (disabled) {
    return (
      <button
        type="button"
        disabled
        title="Save or cancel your address changes first."
        className={`${className} cursor-not-allowed opacity-70`}
      >
        <MapPinIcon />
        Check address on Google Maps
      </button>
    );
  }
  return (
    <a
      href={googleMapsUrl(address)}
      target="_blank"
      rel="noopener noreferrer"
      onClick={() => onOpened()}
      className={className}
      data-testid="maps-check-link"
    >
      <MapPinIcon />
      Check address on Google Maps
    </a>
  );
}
