"use client";

import { EmptyState } from "@/components/ui/EmptyState";
import { Skeleton } from "@/components/ui/Skeleton";
import { FollowUpsDueWidget, LaunchTasksDueWidget } from "@/components/growth/DashboardWidgets";
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { AuthGuard } from "@/components/AuthGuard";
import { useSupabase } from "@/components/InstantProvider";
import { formatDate } from "@/lib/date";
import { normalizeBusinessType } from "@/lib/businessType";
import {
  computeMinileafAggregate,
  computeFeasibility,
  computeShortages,
  feasibilityBadge,
} from "@/lib/feasibility";
import { FlaggedOrdersCard } from "@/components/fulfillment/FlaggedOrdersCard";
import { useAccess } from "@/components/access/AccessProvider";
import { CategoryCards } from "@/components/dashboard/CategoryCards";
import { welcomeTitle } from "@/lib/welcomeTitle";

const ACTIVE_STATUSES = ["draft", "planned"];


export default function Home() {
  const { user, isLoading, supabase } = useSupabase();
  const { has, me } = useAccess();
  // "Active production cycles" follows the planner: all cycles, BotanIQals and MiniLeaf.
  const canPlanner = has("production.planner");
  const canOrders = has("fulfillment.orders");
  // Marketing & Sales cards: never fetched or rendered without their feature.
  const canLaunches = has("growth.launches");
  const canProspecting = has("growth.prospecting");
  // The category cards are the signed-in employee's own sidebar groups.
  const groups = me?.sidebar.groups ?? [];

  const [cycles, setCycles] = useState<any[]>([]);
  const [targets, setTargets] = useState<any[]>([]);
  const [products, setProducts] = useState<any[]>([]);
  const [microgreens, setMicrogreens] = useState<any[]>([]);
  const [bomLines, setBomLines] = useState<any[]>([]);
  const [items, setItems] = useState<any[]>([]);
  const [calibration, setCalibration] = useState<any | null>(null);
  const [machine, setMachine] = useState<any | null>(null);
  const [yieldEntries, setYieldEntries] = useState<any[]>([]);
  const [variants, setVariants] = useState<any[]>([]);
  const [dataLoading, setDataLoading] = useState(true);

  useEffect(() => {
    if (!user || !canPlanner) return;
    let cancelled = false;
    const load = async () => {
      setDataLoading(true);
      const [c, t, p, m, b, i, cal, y, v, mach] = await Promise.all([
        supabase
          .from("production_cycles")
          .select("*")
          .in("status", ACTIVE_STATUSES)
          .order("start_date", { ascending: true }),
        supabase.from("production_targets").select("*"),
        supabase.from("products").select("*"),
        supabase.from("microgreens").select("*"),
        supabase.from("bom_lines").select("*"),
        supabase.from("inventory_items").select("*"),
        supabase.from("calibration").select("*").limit(1).maybeSingle(),
        supabase.from("yield_entries").select("*"),
        supabase.from("product_variants").select("*"),
        supabase.from("freeze_dryer_machine_settings").select("*").maybeSingle(),
      ]);
      if (cancelled) return;
      setCycles(c.data || []);
      setTargets(t.data || []);
      setProducts(p.data || []);
      setMicrogreens(m.data || []);
      setBomLines(b.data || []);
      setItems(i.data || []);
      setCalibration(cal.data || null);
      setYieldEntries(y.data || []);
      setVariants(v.data || []);
      setMachine(mach.data || null);
      setDataLoading(false);
    };
    load();
    return () => {
      cancelled = true;
    };
  }, [user, supabase, canPlanner]);

  const cycleRows = useMemo(() => {
    return cycles.map((cycle: any) => {
      const isMiniLeaf = normalizeBusinessType(cycle, { defaultType: "BotanIQals" }) === "MiniLeaf";
      const cycleTargets = targets.filter((t: any) => t.production_cycle === cycle.id);

      const minileafAggregate = computeMinileafAggregate({
        isMiniLeaf,
        targets: cycleTargets,
        products,
        variants,
        microgreens,
        yieldEntries,
      });
      const feasibility = computeFeasibility({
        cycle,
        isMiniLeaf,
        targets: cycleTargets,
        products,
        bomLines,
        calibration,
        machine,
        minileafAggregate,
      });
      const shortages = computeShortages({
        targets: cycleTargets,
        products,
        bomLines,
        items,
      });
      const shortageCount = shortages.filter((s) => s.shortage > 0).length;

      return {
        cycle,
        isMiniLeaf,
        targetCount: cycleTargets.length,
        feasibility,
        shortageCount,
      };
    });
  }, [cycles, targets, products, variants, microgreens, yieldEntries, bomLines, calibration, machine, items]);

  if (isLoading) {
    return (
      <div className="mx-auto max-w-6xl p-4">
        <Skeleton variant="card" cards={4} label="Loading dashboard" />
      </div>
    );
  }

  if (!user) {
    return (
      <div className="mx-auto flex min-h-[70vh] max-w-2xl flex-col justify-center">
        <h1 className="mb-3 text-2xl font-semibold text-fg-1">
          Welcome to KCG Ventures ERP
        </h1>
        <p className="mb-6 text-sm text-fg">
          Plan production cycles, check freeze dryer feasibility, manage
          inventory, and project cycle-level costs and profit for the shared
          BotanIQals + MiniLeaf facility.
        </p>
        <Link
          href="/login"
          className="inline-flex w-full items-center justify-center rounded-md bg-emerald-700 px-4 py-2 text-sm font-medium text-white shadow-sm hover:bg-emerald-800 sm:w-auto"
        >
          Log in to get started
        </Link>
      </div>
    );
  }

  return (
    <AuthGuard>
      <div className="mx-auto max-w-6xl space-y-8">
        <section>
          <h1 className="mb-2 text-2xl font-semibold text-fg-1" data-testid="dashboard-title">
            {welcomeTitle(me)}
          </h1>
          <p className="text-sm text-fg">
            Active production cycles and quick access to your most-used tools.
          </p>
        </section>

        {canPlanner && <ActiveCyclesTable rows={cycleRows} loading={dataLoading} />}

        {canOrders && <FlaggedOrdersCard />}

        {(canLaunches || canProspecting) && (
          <section className="grid gap-6 lg:grid-cols-2">
            {canLaunches && <LaunchTasksDueWidget />}
            {canProspecting && <FollowUpsDueWidget />}
          </section>
        )}

        <CategoryCards groups={groups} />
      </div>
    </AuthGuard>
  );
}

function ActiveCyclesTable({
  rows,
  loading,
}: {
  rows: any[];
  loading: boolean;
}) {
  return (
    <section className="rounded-lg border border-line bg-surface p-4 shadow-sm">
      <h2 className="mb-3 text-sm font-semibold text-fg-1">
        Active Production Cycles
      </h2>
      {loading ? (
        <Skeleton variant="table" rows={4} columns={6} label="Loading cycles" />
      ) : rows.length === 0 ? (
        <EmptyState message="No active cycles right now. Cycles marked Draft or Planned will show up here." />
      ) : (
        <div className="overflow-x-auto">
          <table className="min-w-full border-collapse text-left text-xs">
            <thead className="bg-surface-muted text-[11px] uppercase tracking-wide text-fg-subtle">
              <tr>
                <th className="px-3 py-2 font-medium">Production Cycle</th>
                <th className="px-3 py-2 font-medium">Start Date</th>
                <th className="px-3 py-2 font-medium">End Date</th>
                <th className="px-3 py-2 font-medium">Feasibility Status</th>
                <th className="px-3 py-2 font-medium">Business</th>
                <th className="px-3 py-2 font-medium">Targets / Shortages</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ cycle, isMiniLeaf, targetCount, feasibility, shortageCount }) => {
                const badge = feasibilityBadge(feasibility);
                return (
                  <tr key={cycle.id} className="border-b border-line-soft">
                    <td className="px-3 py-2">
                      <Link
                        href={`/cycles/${cycle.id}/plan`}
                        title={cycle.id}
                        className="inline-flex items-center rounded-md bg-inverse px-2.5 py-1 text-[11px] font-medium text-white hover:bg-inverse-hover"
                      >
                        {String(cycle.id).slice(0, 8)}
                      </Link>
                    </td>
                    <td className="px-3 py-2 text-fg-3">{formatDate(cycle.start_date)}</td>
                    <td className="px-3 py-2 text-fg-3">{formatDate(cycle.end_date)}</td>
                    <td className="px-3 py-2">
                      <span
                        className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold leading-4 ${badge.className}`}
                      >
                        {badge.label}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-fg-3">
                      {isMiniLeaf ? "MiniLeaf" : "BotanIQals"}
                    </td>
                    <td className="px-3 py-2 text-fg-3">
                      {targetCount} target{targetCount === 1 ? "" : "s"}
                      {shortageCount > 0 && (
                        <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold leading-4 ml-2 bg-red-100 text-danger-800">
                          {shortageCount} shortage{shortageCount === 1 ? "" : "s"}
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
