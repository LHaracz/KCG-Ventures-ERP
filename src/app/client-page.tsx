"use client";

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
import { welcomeTitle } from "@/lib/welcomeTitle";
import type { FeatureKey, NavCategory } from "@/lib/access/catalog";

const ACTIVE_STATUSES = ["draft", "planned"];

// Each widget belongs to a feature; it is neither fetched nor rendered for
// someone without it.
const MINILEAF_CARDS: Array<{ href: string; title: string; description: string; feature: FeatureKey }> = [
  { href: "/microgreens", title: "Microgreens Guide", description: "Manage microgreen parameters for planning and logging.", feature: "minileaf.guide" },
  { href: "/yield", title: "Yield Logging", description: "Log fresh and dried yields per tray and microgreen.", feature: "minileaf.yield_logging" },
  { href: "/microgreen-optimization", title: "Microgreen Optimization", description: "Optimize mixes and container counts across active products.", feature: "minileaf.optimization" },
];

export default function Home() {
  const { user, isLoading, supabase } = useSupabase();
  const { has, me } = useAccess();
  // "Active production cycles" follows the planner: all cycles, BotanIQals and MiniLeaf.
  const canPlanner = has("production.planner");
  const canOrders = has("fulfillment.orders");
  // Marketing & Sales cards: never fetched or rendered without their feature.
  const canLaunches = has("growth.launches");
  const canProspecting = has("growth.prospecting");
  const miniLeafCards = MINILEAF_CARDS.filter((c) => has(c.feature));
  // The BotanIQals dropdowns mirror the signed-in employee's own sidebar
  // groups (all of them except Microgreens, which were the MiniLeaf pages).
  const botaniqalsCategories: NavCategory[] = (me?.sidebar.groups ?? []).filter((g) => g.key !== "microgreens");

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
      <div className="flex min-h-[60vh] items-center justify-center text-sm text-fg">
        Loading dashboard…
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

        {(miniLeafCards.length > 0 || botaniqalsCategories.length > 0) && (
          <section className="grid gap-6 lg:grid-cols-2">
            {miniLeafCards.length > 0 && (
              <BusinessColumn title="MiniLeaf" cards={miniLeafCards.map(({ href, title, description }) => ({ href, title, description }))} />
            )}
            {botaniqalsCategories.length > 0 && (
              <div>
                <h2 className="mb-3 text-sm font-semibold text-fg-1 underline decoration-line-strong underline-offset-4">
                  BotanIQals
                </h2>
                <div className="space-y-3">
                  {botaniqalsCategories.map((category) => (
                    <CategoryDropdown key={category.title} category={category} />
                  ))}
                </div>
              </div>
            )}
          </section>
        )}
      </div>
    </AuthGuard>
  );
}

// Mirrors the sidebar's collapsible BotanIQals categories (Production /
// Inventory / Fulfillment) as a stack of dropdowns: click a category to
// reveal the same pages as buttons, instead of one long flat card list.
function CategoryDropdown({ category }: { category: NavCategory }) {
  const [isOpen, setIsOpen] = useState(false);

  return (
    <div className="rounded-lg border border-line bg-surface shadow-sm">
      <button
        type="button"
        onClick={() => setIsOpen((prev) => !prev)}
        aria-expanded={isOpen}
        className="flex w-full items-center justify-between px-4 py-3 text-left text-sm font-semibold text-fg-1"
      >
        <span>{category.title}</span>
        <svg
          viewBox="0 0 20 20"
          fill="currentColor"
          aria-hidden="true"
          className={`h-4 w-4 shrink-0 text-fg-subtle transition-transform ${
            isOpen ? "rotate-90" : ""
          }`}
        >
          <path
            fillRule="evenodd"
            d="M7.21 14.77a.75.75 0 01.02-1.06L11.168 10 7.23 6.29a.75.75 0 111.04-1.08l4.5 4.25a.75.75 0 010 1.08l-4.5 4.25a.75.75 0 01-1.06-.02z"
            clipRule="evenodd"
          />
        </svg>
      </button>
      {isOpen && (
        <div className="flex flex-wrap gap-2 border-t border-line px-4 py-3">
          {category.items.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className="rounded-md border border-line-strong bg-surface px-3 py-1.5 text-xs font-medium text-fg-2 shadow-sm hover:border-emerald-500 hover:bg-surface-muted"
            >
              {item.label}
            </Link>
          ))}
        </div>
      )}
    </div>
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
        <p className="text-xs text-fg">Loading cycles…</p>
      ) : rows.length === 0 ? (
        <p className="text-xs text-fg">
          No active cycles right now. Cycles marked Draft or Planned will show up
          here.
        </p>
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
                        className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-medium ${badge.className}`}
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
                        <span className="ml-2 inline-flex rounded-full bg-red-100 px-2 py-0.5 text-[11px] font-medium text-danger-800">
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

function BusinessColumn({
  title,
  cards,
}: {
  title: string;
  cards: { href: string; title: string; description: string }[];
}) {
  return (
    <div>
      <h2 className="mb-3 text-sm font-semibold text-fg-1 underline decoration-line-strong underline-offset-4">
        {title}
      </h2>
      <div className="space-y-3">
        {cards.map((card) => (
          <ShortcutCard key={card.href} {...card} />
        ))}
      </div>
    </div>
  );
}

function ShortcutCard({
  href,
  title,
  description,
}: {
  href: string;
  title: string;
  description: string;
}) {
  return (
    <Link
      href={href}
      className="flex flex-col rounded-lg border border-line bg-surface p-4 text-left shadow-sm transition hover:border-emerald-500 hover:shadow-md"
    >
      <span className="mb-1 text-sm font-semibold text-fg-1">{title}</span>
      <span className="text-xs text-fg-muted">{description}</span>
    </Link>
  );
}
