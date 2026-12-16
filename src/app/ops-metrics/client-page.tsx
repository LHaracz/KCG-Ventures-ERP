"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { AuthGuard } from "@/components/AuthGuard";
import { useSupabase } from "@/components/InstantProvider";
import { useAccess } from "@/components/access/AccessProvider";
import { useUrlParams, listParam } from "@/components/growth/useUrlParams";
import { RestoredFiltersLine, usePersistedFilters } from "@/components/ui/usePersistedFilters";
import { Skeleton } from "@/components/ui/Skeleton";
import { EmptyState } from "@/components/ui/EmptyState";
import { toast } from "@/components/ui/Toast";
import { nyToday } from "@/lib/nyTime";
import { eventFromRow, type OpenOrder, type OpsEvent, type OrderFacts, type ProductionFacts } from "@/lib/opsMetrics";
import { buildOpsModel, presetDays, RANGE_PRESETS, toRange, type Person, type RangePreset } from "@/lib/opsMetricsView";
import { OpsFilterBar, type Business } from "@/components/opsMetrics/OpsFilterBar";
import { EmployeesTab, FulfillmentTab, OverviewTab, ProductionTab, ViewOrdersPanel, type OpsTabContext } from "@/components/opsMetrics/OpsTabs";
import type { Annotation } from "@/components/opsMetrics/OpsCharts";
import type { DrillRow } from "@/components/opsMetrics/OpsUi";

/** Remembered per admin: range, custom dates, people, business (never the tab). Explicit address parameters win. */
const FILTERS = {
  range: { default: "7d", allowed: RANGE_PRESETS.map((p) => p.key), label: (v: string) => RANGE_PRESETS.find((p) => p.key === v)?.label ?? null },
  from: { default: "", label: (v: string) => (v ? `from ${v}` : null) },
  to: { default: "", label: (v: string) => (v ? `to ${v}` : null) },
  people: { default: "", label: (v: string) => (v ? `${listParam(v).length} employees` : null) },
  biz: { default: "all", allowed: ["all", "BotanIQals", "MiniLeaf"], label: (v: string) => (v === "all" ? null : v) },
} as const;

const TABS = [
  { key: "overview", label: "Overview" },
  { key: "fulfillment", label: "Fulfillment" },
  { key: "production", label: "Production" },
  { key: "employees", label: "Employees" },
] as const;
type TabKey = (typeof TABS)[number]["key"];

type Loaded = {
  events: OpsEvent[];
  facts: Map<string, OrderFacts>;
  open: OpenOrder[];
  production: Map<string, ProductionFacts>;
  people: Person[];
  productNames: Map<string, string>;
  annotations: Annotation[];
};

const ms = (v: unknown) => (typeof v === "string" ? Date.parse(v) : NaN);
const numOrNull = (v: unknown) => (v === null || v === undefined || v === "" ? null : Number.isFinite(Number(v)) ? Number(v) : null);

export default function OpsMetricsPage() {
  const { supabase } = useSupabase();
  const { me } = useAccess();
  const url = useUrlParams();
  const filters = usePersistedFilters("ops-metrics", FILTERS);
  const tabParam = url.get("tab", "overview");
  const tab: TabKey = (TABS.find((t) => t.key === tabParam)?.key ?? "overview") as TabKey;
  const today = nyToday();
  const preset = filters.values.range as RangePreset;
  const days = presetDays(preset, today, { from: filters.values.from, to: filters.values.to });
  const rangeError = "error" in days ? days.error : null;
  const dayKeyOf = "error" in days ? "" : `${days.fromDay}|${days.toDay}|${days.days}`;
  const range = useMemo(() => {
    if (!dayKeyOf) return null;
    const [fromDay, toDay, n] = dayKeyOf.split("|");
    return toRange({ fromDay, toDay, days: Number(n) });
  }, [dayKeyOf]);
  const selectedIds = useMemo(() => listParam(filters.values.people), [filters.values.people]);
  const selected = useMemo(() => (selectedIds.length ? new Set(selectedIds) : null), [selectedIds]);
  const business = filters.values.biz as Business;

  const [data, setData] = useState<Loaded | null>(null);
  // Loaded on its own, so the employee list works even if another part fails.
  const [people, setPeople] = useState<Person[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [drill, setDrill] = useState<{ title: string; rows: DrillRow[] } | null>(null);
  const [now] = useState(() => Date.now());

  const load = useCallback(async () => {
    if (!range) return;
    setLoading(true);
    setLoadError(null);
    try {
      const fromIso = new Date(range.prevFrom).toISOString();
      const toIso = new Date(range.to).toISOString();
      const [ev, peopleRes, open, prod, notes] = await Promise.all([
        supabase.rpc("ops_events_in_range", { p_from: fromIso, p_to: toIso, p_actor_ids: null }),
        supabase.rpc("ops_people"),
        supabase.rpc("ops_open_orders"),
        supabase.rpc("ops_production_context", { p_from: fromIso, p_to: toIso }),
        supabase.from("ops_annotations").select("id, note_date, text").order("note_date", { ascending: true }),
      ]);
      const loadedPeople: Person[] = ((peopleRes.data ?? []) as Array<Record<string, unknown>>).map((p) => ({
        accountId: String(p.account_id),
        name: String(p.name),
        status: String(p.status),
        isAdmin: !!p.is_admin,
      }));
      if (!peopleRes.error) setPeople(loadedPeople);
      const parts: Array<[string, { error: { message: string } | null }]> = [
        ["events", ev],
        ["employees", peopleRes],
        ["open orders", open],
        ["production", prod],
        ["notes", notes],
      ];
      const failed = parts.find(([, r]) => r.error);
      if (failed) throw new Error(`${failed[0]}: ${failed[1].error!.message}`);
      const events = ((ev.data ?? []) as Array<Parameters<typeof eventFromRow>[0]>).map(eventFromRow);
      const orderIds = [...new Set([...events.filter((e) => e.subjectType === "order").map((e) => e.subjectId), ...((open.data ?? []) as Array<{ order_id: string }>).map((o) => o.order_id)])];
      const facts = new Map<string, OrderFacts>();
      for (let i = 0; i < orderIds.length; i += 5000) {
        const ctx = await supabase.rpc("ops_order_context", { p_order_ids: orderIds.slice(i, i + 5000) });
        if (ctx.error) throw new Error(ctx.error.message);
        for (const r of (ctx.data ?? []) as Array<Record<string, unknown>>) {
          facts.set(String(r.order_id), {
            orderId: String(r.order_id),
            orderName: (r.order_name as string | null) ?? null,
            placedAt: Number.isFinite(ms(r.placed_at)) ? ms(r.placed_at) : null,
            lines: Number(r.line_count) || 0,
            units: Number(r.unit_count) || 0,
            shippingCharged: numOrNull(r.shipping_charged),
          });
        }
      }
      const production = new Map<string, ProductionFacts>();
      for (const r of (prod.data ?? []) as Array<Record<string, unknown>>) {
        production.set(String(r.production_id), {
          productionId: String(r.production_id),
          business: (r.business as string | null) ?? null,
          status: (r.status as string | null) ?? null,
          createdAt: Number.isFinite(ms(r.created_at)) ? ms(r.created_at) : null,
          completedAt: Number.isFinite(ms(r.completed_at)) ? ms(r.completed_at) : null,
          plannedDate: (r.planned_date as string | null) ?? null,
          plannedQty: numOrNull(r.planned_qty),
          actualQty: numOrNull(r.actual_qty),
        });
      }
      const productIds = [...new Set(events.filter((e) => e.type === "batch_created").map((e) => String(e.meta?.product_id ?? "")).filter(Boolean))];
      const productNames = new Map<string, string>();
      if (productIds.length) {
        const pr = await supabase.from("products").select("id, name").in("id", productIds.slice(0, 500));
        for (const p of (pr.data ?? []) as Array<{ id: string; name: string }>) productNames.set(p.id, p.name);
      }
      setData({
        events,
        facts,
        open: ((open.data ?? []) as Array<Record<string, unknown>>).map((o) => ({
          orderId: String(o.order_id),
          orderName: (o.order_name as string | null) ?? null,
          status: String(o.status),
          isFlagged: !!o.is_flagged,
          placedAt: Number.isFinite(ms(o.placed_at)) ? ms(o.placed_at) : null,
        })),
        production,
        people: loadedPeople,
        productNames,
        annotations: ((notes.data ?? []) as Array<{ id: string; note_date: string; text: string }>).map((n) => ({ id: n.id, noteDate: n.note_date, text: n.text })),
      });
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : "Couldn't load Ops Metrics.");
    } finally {
      setLoading(false);
    }
  }, [supabase, range]);

  useEffect(() => {
    void load();
  }, [load]);

  const model = useMemo(
    () => (data && range ? buildOpsModel({ events: data.events, facts: data.facts, open: data.open, production: data.production, people: data.people, selected, range, business, now }) : null),
    [data, range, selected, business, now],
  );

  const peopleOptions = useMemo(() => {
    const active = new Set(data && range ? data.events.filter((e) => e.at >= range.from && e.at < range.to && e.actorId).map((e) => e.actorId!) : []);
    // Everyone who can use the ERP (active employee and admin accounts), plus
    // former accounts only when they have activity in the range.
    return people
      .filter((p) => p.status === "active" || p.status === "invited" || active.has(p.accountId))
      .map((p) => ({ accountId: p.accountId, name: p.name, inactive: p.status === "deactivated" || p.status === "deleted", hasActivity: active.has(p.accountId) }));
  }, [data, range, people]);

  const names = useMemo(() => new Map(people.map((p) => [p.accountId, p.status === "deactivated" || p.status === "deleted" ? `${p.name} (inactive)` : p.name])), [people]);
  const notesInRange = useMemo(() => (data && range ? data.annotations.filter((n) => n.noteDate >= range.fromDay && n.noteDate <= range.toDay) : []), [data, range]);

  const addNote = async (day: string, text: string) => {
    const { data: row, error } = await supabase.from("ops_annotations").insert({ note_date: day, text }).select("id, note_date, text").single();
    if (error) return "Couldn't add the note.";
    setData((d) => (d ? { ...d, annotations: [...d.annotations, { id: row.id, noteDate: row.note_date, text: row.text }].sort((a, b) => a.noteDate.localeCompare(b.noteDate)) } : d));
    toast.success("Note added.");
    return null;
  };
  const removeNote = async (id: string) => {
    const { error } = await supabase.from("ops_annotations").delete().eq("id", id);
    if (error) {
      toast.error("Couldn't remove the note.");
      return;
    }
    setData((d) => (d ? { ...d, annotations: d.annotations.filter((n) => n.id !== id) } : d));
    toast.success("Note removed.");
  };

  const ctx: OpsTabContext | null = model && data ? { model, names, facts: data.facts, productNames: data.productNames, openDrill: (title, rows) => setDrill({ title, rows }) } : null;

  return (
    <AuthGuard>
      <div className="mx-auto max-w-7xl space-y-4 text-fg">
        <header>
          <h1 className="text-2xl font-semibold text-fg-1">Ops Metrics</h1>
          <p className="text-sm text-fg-muted">Fulfillment and production performance for admins. No customer data is shown.</p>
        </header>
        <OpsFilterBar
          preset={preset}
          customFrom={filters.values.from}
          customTo={filters.values.to}
          today={today}
          range={range}
          rangeError={rangeError}
          business={business}
          people={peopleOptions}
          selected={selectedIds}
          onPreset={(p) => filters.set(p === "custom" ? { range: p, from: filters.values.from || range?.fromDay || today, to: filters.values.to || range?.toDay || today } : { range: p, from: null, to: null })}
          onCustom={(from, to) => filters.set({ range: "custom", from, to })}
          onBusiness={(b) => filters.set({ biz: b })}
          onPeople={(ids) => filters.set({ people: ids.join(",") || null })}
        />
        <RestoredFiltersLine summary={filters.restored} onReset={filters.reset} />
        <div role="tablist" aria-label="Ops Metrics sections" className="flex gap-1 border-b border-line">
          {TABS.map((t) => (
            <button
              key={t.key}
              type="button"
              role="tab"
              id={`ops-tab-${t.key}`}
              aria-selected={tab === t.key}
              aria-controls="ops-tabpanel"
              onClick={() => url.set({ tab: t.key === "overview" ? null : t.key })}
              className={`-mb-px border-b-2 px-3 py-2 text-sm font-medium ${tab === t.key ? "border-emerald-700 text-fg-1" : "border-transparent text-fg-muted hover:text-fg"}`}
            >
              {t.label}
            </button>
          ))}
        </div>
        <div id="ops-tabpanel" role="tabpanel" aria-labelledby={`ops-tab-${tab}`}>
          {rangeError ? (
            <EmptyState message="Choose a valid date range to see the numbers." />
          ) : loading && !data ? (
            <Skeleton variant="card" cards={8} label="Loading Ops Metrics" />
          ) : loadError ? (
            <EmptyState message={`Couldn't load Ops Metrics: ${loadError}`} action={{ label: "Try again", onClick: () => void load() }} />
          ) : !ctx ? null : !ctx.model.hasEvents ? (
            <EmptyState message="No data yet. Events are recorded from now on; history is filled in only where a person and time were stored." />
          ) : tab === "overview" ? (
            <OverviewTab ctx={ctx} annotations={notesInRange} canEdit={!!me?.isAdmin} onAddNote={addNote} onRemoveNote={removeNote} />
          ) : tab === "fulfillment" ? (
            <FulfillmentTab ctx={ctx} />
          ) : tab === "production" ? (
            <ProductionTab ctx={ctx} business={business} />
          ) : (
            <EmployeesTab ctx={ctx} />
          )}
        </div>
        {drill ? <ViewOrdersPanel title={drill.title} rows={drill.rows} onClose={() => setDrill(null)} /> : null}
      </div>
    </AuthGuard>
  );
}
