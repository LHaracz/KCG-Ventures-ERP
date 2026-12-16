"use client";

import { useEffect } from "react";
import { ArcElement, BarElement, CategoryScale, Chart as ChartJS, Legend, LinearScale, LineElement, PointElement, Tooltip } from "chart.js";
import { Bar } from "react-chartjs-2";
import { applyChartTheme, useTheme } from "@/lib/chartTheme";
import { BACKLOG_STAGES, type BacklogDay } from "@/lib/opsMetrics";
import { ChartWithTable, TextTable } from "@/components/opsMetrics/OpsUi";

// ArcElement too: the shared chart theme sets arc colors.
ChartJS.register(CategoryScale, LinearScale, BarElement, LineElement, PointElement, ArcElement, Tooltip, Legend);

/** Series colors: the same in both themes, each at least 3:1 against the surface in both (check:contrast). */
export const OPS_SERIES = ["#0d9488", "#d97706", "#3b82f6", "#8b5cf6"] as const;
export const OPS_MARKER = "#db2777";

export type Annotation = { id: string; noteDate: string; text: string };

const shortDay = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;

function useChartTheme() {
  const theme = useTheme();
  useEffect(() => {
    applyChartTheme(ChartJS);
  }, [theme]);
}

/** Marker dataset: a point at the top of each annotated day. */
function markerDataset(days: string[], notes: Annotation[], top: number) {
  const byDay = new Map<string, string[]>();
  for (const n of notes) byDay.set(n.noteDate, [...(byDay.get(n.noteDate) ?? []), n.text]);
  return {
    type: "line" as const,
    label: "Notes",
    data: days.map((d) => (byDay.has(d) ? top : null)),
    showLine: false,
    pointStyle: "triangle" as const,
    pointRadius: 6,
    borderColor: OPS_MARKER,
    backgroundColor: OPS_MARKER,
    notes: days.map((d) => byDay.get(d) ?? []),
  };
}

export function ShippedPerDayChart({ points, notes }: { points: Array<{ day: string; shipped: number }>; notes: Annotation[] }) {
  useChartTheme();
  const days = points.map((p) => p.day);
  const top = Math.max(1, ...points.map((p) => p.shipped)) * 1.08;
  const markers = markerDataset(days, notes, top);
  const noteFor = (d: string) => notes.filter((n) => n.noteDate === d).map((n) => n.text).join("; ");
  return (
    <ChartWithTable
      title="Orders shipped per day"
      chart={
        <Bar
          data={{
            labels: days.map(shortDay),
            datasets: [{ type: "bar" as const, label: "Orders shipped", data: points.map((p) => p.shipped), backgroundColor: OPS_SERIES[0] }, markers] as never,
          }}
          options={{
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
              legend: { display: true },
              tooltip: {
                callbacks: {
                  label: (ctx) => (ctx.dataset.label === "Notes" ? `Note: ${noteFor(days[ctx.dataIndex])}` : `${ctx.dataset.label}: ${ctx.raw}`),
                },
              },
            },
            scales: { y: { beginAtZero: true, ticks: { precision: 0 } } },
          }}
        />
      }
      table={<TextTable testId="shipped-table" caption="Orders shipped per day" columns={["Day", "Orders shipped", "Note"]} rows={points.map((p) => [p.day, p.shipped, noteFor(p.day)])} />}
    />
  );
}

export function BacklogPerDayChart({ rows, notes }: { rows: BacklogDay[]; notes: Annotation[] }) {
  useChartTheme();
  const days = rows.map((r) => r.day);
  const top = Math.max(1, ...rows.map((r) => r.total)) * 1.08;
  const noteFor = (d: string) => notes.filter((n) => n.noteDate === d).map((n) => n.text).join("; ");
  return (
    <ChartWithTable
      title="Open orders at the end of each day"
      chart={
        <Bar
          data={{
            labels: days.map(shortDay),
            datasets: [
              ...BACKLOG_STAGES.map((s, i) => ({ type: "bar" as const, label: s.label, data: rows.map((r) => r[s.key]), backgroundColor: OPS_SERIES[i], stack: "backlog" })),
              markerDataset(days, notes, top),
            ] as never,
          }}
          options={{
            responsive: true,
            maintainAspectRatio: false,
            plugins: { legend: { display: true } },
            scales: { x: { stacked: true }, y: { stacked: true, beginAtZero: true, ticks: { precision: 0 } } },
          }}
        />
      }
      table={
        <TextTable
          testId="backlog-table"
          caption="Open orders at the end of each day by stage"
          columns={["Day", ...BACKLOG_STAGES.map((s) => s.label), "Total", "Note"]}
          rows={rows.map((r) => [r.day, ...BACKLOG_STAGES.map((s) => r[s.key]), r.total, noteFor(r.day)])}
        />
      }
    />
  );
}

const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** Weekday × hour table (the table is the text alternative; a bar in each cell shows the size). */
export function HourHeatmap({ title, grid }: { title: string; grid: number[][] }) {
  const max = Math.max(1, ...grid.flat());
  const hours = Array.from({ length: 24 }, (_, h) => h).filter((h) => grid.some((row) => row[h] > 0));
  if (!hours.length) return <p className="text-sm text-fg">No data yet</p>;
  return (
    <div className="overflow-x-auto">
      <table className="text-left text-[11px]" data-testid="hour-table">
        <caption className="sr-only">{title}, New York time</caption>
        <thead className="text-fg-muted">
          <tr>
            <th scope="col" className="pr-2 font-medium">
              Day
            </th>
            {hours.map((h) => (
              <th key={h} scope="col" className="px-1 font-medium">
                {h === 0 ? "12a" : h < 12 ? `${h}a` : h === 12 ? "12p" : `${h - 12}p`}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {grid.map((row, d) => (
            <tr key={d} className="border-t border-line-soft">
              <th scope="row" className="pr-2 font-medium text-fg">
                {WEEKDAY_NAMES[d].slice(0, 3)}
              </th>
              {hours.map((h) => (
                <td key={h} className="px-1 py-0.5 text-center text-fg">
                  <div>{row[h] || ""}</div>
                  {row[h] ? <div aria-hidden="true" className="mx-auto h-1 rounded bg-teal-600" style={{ width: `${Math.max(15, (row[h] / max) * 100)}%` }} /> : null}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
