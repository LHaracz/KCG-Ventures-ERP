"use client";

/**
 * Chart.js colors that follow the theme: axis labels, legends and grid
 * lines (text and neutral lines only). Series colors are set per chart and
 * are the same in both themes. Light values are Chart.js's own defaults,
 * so Light charts look exactly as before.
 */
import { useSyncExternalStore } from "react";
import type { Chart as ChartJSType } from "chart.js";
import { currentTheme, subscribeTheme, type Theme } from "@/lib/theme";

type ChartStatic = typeof ChartJSType;

const LIGHT = { text: "#666666", grid: "rgba(0, 0, 0, 0.1)", surface: "#ffffff" };

function cssVar(name: string, fallback: string) {
  if (typeof document === "undefined") return fallback;
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
}

function setDefaults(Chart: ChartStatic, colors: { text: string; grid: string; surface: string }) {
  Chart.defaults.color = colors.text;
  Chart.defaults.borderColor = colors.grid;
  Chart.defaults.elements.arc.borderColor = colors.surface;
  for (const chart of Object.values(Chart.instances)) chart?.update("none");
}

/** Applies the current theme's chart colors and redraws every chart. */
export function applyChartTheme(Chart: ChartStatic) {
  setDefaults(Chart, {
    text: cssVar("--chart-text", LIGHT.text),
    grid: cssVar("--chart-grid", LIGHT.grid),
    surface: currentTheme() === "dark" ? cssVar("--surface", LIGHT.surface) : LIGHT.surface,
  });
}

/** Light chart colors, for exports (PDF) that must look like Light. */
export function applyLightChartTheme(Chart: ChartStatic) {
  setDefaults(Chart, LIGHT);
}

/** The current theme, updated when the `dark` class on <html> changes. */
export function useTheme(): Theme {
  return useSyncExternalStore(subscribeTheme, currentTheme, () => "light");
}
