/**
 * npm run check:contrast
 *
 * WCAG 2.1 AA contrast for the Light and Dark themes. Reads the theme tokens
 * from src/app/globals.css (the :root and .dark blocks) and Tailwind's
 * palette, computes each foreground/background pair actually used in the
 * app, prints a table, and exits 1 if any pair is below its threshold:
 * 4.5 for text, 3.0 for large text, interface boundaries (input borders,
 * focus rings) and disabled controls.
 *
 * Pairs marked "same in both" are accent fills and status chips: they keep
 * one look in both themes (chips are light "islands" in Dark), so they are
 * checked with the Light values in both columns.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { blend, ratio, readTokenBlock, resolveColor, type Rgba } from "../src/lib/themeContrast";

const root = path.resolve(__dirname, "..");
const css = readFileSync(path.join(root, "src/app/globals.css"), "utf8");
const twCss = readFileSync(path.join(root, "node_modules/tailwindcss/theme.css"), "utf8");

const palette: Record<string, string> = {};
for (const m of twCss.matchAll(/^\s*(--color-[\w-]+)\s*:\s*([^;]+);/gm)) palette[m[1]] = m[2].trim();

const light = { ...palette, ...readTokenBlock(css, ":root") };
const dark = { ...light, ...readTokenBlock(css, ".dark") };

type Kind = "text" | "large" | "ui" | "disabled";
const MIN: Record<Kind, number> = { text: 4.5, large: 3, ui: 3, disabled: 3 };

/**
 * A color reference: "token" (theme token, e.g. "surface"), "tw:red-600"
 * (palette, same in both themes) or "#rrggbb".
 */
type Ref = string;
type Pair = {
  label: string;
  fg: Ref;
  bg: Ref;
  kind: Kind;
  /** Same look in both themes (accent fills, status chips): Light values in both columns. */
  fixed?: boolean;
  /** Element opacity (disabled controls), composited over `over`. */
  opacity?: number;
  over?: Ref;
};

function color(ref: Ref, vars: Record<string, string>): Rgba {
  const expr = ref.startsWith("#") ? ref : ref.startsWith("tw:") ? `var(--color-${ref.slice(3)})` : `var(--${ref})`;
  const c = resolveColor(expr, vars);
  if (!c) throw new Error(`Unknown color "${ref}"`);
  return c;
}

function measure(p: Pair, vars: Record<string, string>): number {
  const over = color(p.over ?? "surface", vars);
  let bg = color(p.bg, vars);
  if (bg.a < 1) bg = blend(bg, over);
  let fg = blend(color(p.fg, vars), bg);
  if (p.opacity != null) {
    bg = blend(bg, over, p.opacity);
    fg = blend(fg, over, p.opacity);
  }
  return ratio(fg, bg);
}

const text = (label: string, fg: Ref, bg: Ref, extra: Partial<Pair> = {}): Pair => ({ label, fg, bg, kind: "text", ...extra });
const ui = (label: string, fg: Ref, bg: Ref): Pair => ({ label, fg, bg, kind: "ui" });
const chip = (label: string, fg: Ref, bg: Ref): Pair => ({ label, fg, bg, kind: "text", fixed: true });

const PAIRS: Pair[] = [
  text("Text on page", "fg", "page"),
  text("Text on surface (cards, tables, modals, menus, sidebar)", "fg", "surface"),
  text("Headings on surface", "fg-1", "surface"),
  text("Body text (zinc-800) on surface", "fg-2", "surface"),
  text("Body text (zinc-700) on surface", "fg-3", "surface"),
  text("Text on muted surface (table headers, panels)", "fg", "surface-muted"),
  text("Body text (zinc-700) on muted surface", "fg-3", "surface-muted"),
  text("Text on hover / selected rows", "fg", "surface-strong"),
  text("Text on strong fill (zinc-200)", "fg-2", "surface-stronger"),
  text("Secondary text on surface", "fg-muted", "surface"),
  text("Secondary text on muted surface", "fg-muted", "surface-muted"),
  text("Secondary text on page", "fg-muted", "page"),
  text("Helper text / timestamps on surface", "fg-subtle", "surface"),
  text("Helper text / timestamps on muted surface", "fg-subtle", "surface-muted"),
  text("Helper text on page", "fg-subtle", "page"),
  text("Helper text (gray) on surface", "fg-subtle-cool", "surface"),
  text("Faint text (empty states) on surface", "fg-faint", "surface"),
  text("Placeholder on input", "placeholder", "surface"),
  text("Link green on page", "success-700", "page"),
  text("Link green on surface", "success-700", "surface"),
  text("Link green on muted surface", "success-700", "surface-muted"),
  text("Green text (800) on surface", "success-800", "surface"),
  text("Green text (600) on surface", "success-600", "surface"),
  text("Green text (alt) on surface", "success-alt-700", "surface"),
  text("Error text (600) on surface", "danger-600", "surface"),
  text("Error text (600) on muted surface", "danger-600", "surface-muted"),
  text("Error text (700) on surface", "danger-700", "surface"),
  text("Error text (700) on page", "danger-700", "page"),
  text("Error text (800) on surface", "danger-800", "surface"),
  text("Warning text (500) on surface", "warning-500", "surface"),
  text("Warning text (700) on surface", "warning-700", "surface"),
  text("Warning text (800) on surface", "warning-800", "surface"),
  text("Warning text (900) on surface", "warning-900", "surface"),
  text("Info text on surface", "info-700", "surface"),
  text("Chart axis labels and legends on surface", "chart-text", "surface"),
  text("Text on Stats dashboard panel", "fg", "stats-panel"),
  text("White text on dark button / toast", "#ffffff", "inverse"),
  text("White text on dark button (hover)", "#ffffff", "inverse-hover"),
  { label: "White text on green button", fg: "#ffffff", bg: "tw:emerald-700", kind: "text", fixed: true },
  { label: "White text on green button (hover)", fg: "#ffffff", bg: "tw:emerald-800", kind: "text", fixed: true },
  { label: "White text on red button", fg: "#ffffff", bg: "tw:red-600", kind: "text", fixed: true },
  { label: "White text on blue button", fg: "#ffffff", bg: "tw:blue-600", kind: "text", fixed: true },
  chip("Chip: Preparing Shipment", "#ffffff", "tw:zinc-500"),
  chip("Chip: Picked", "#ffffff", "tw:violet-600"),
  chip("Chip: Label Generated", "#ffffff", "tw:amber-700"),
  chip("Chip: Label Printed", "#ffffff", "tw:blue-600"),
  chip("Chip: Fulfilled / Active", "#ffffff", "tw:emerald-700"),
  chip("Chip: green text on green-50", "tw:emerald-700", "tw:emerald-50"),
  chip("Chip: green text on green-100", "tw:emerald-800", "tw:emerald-100"),
  chip("Chip: amber text on amber-50", "tw:amber-800", "tw:amber-50"),
  chip("Chip: amber text on amber-100", "tw:amber-800", "tw:amber-100"),
  chip("Chip: In development (amber-700 on amber-50)", "tw:amber-700", "tw:amber-50"),
  chip("Chip: Flagged / error (red-700 on red-50)", "tw:red-700", "tw:red-50"),
  chip("Chip: red-800 on red-100", "tw:red-800", "tw:red-100"),
  chip("Chip: Needs new label (black on amber-200)", "#000000", "tw:amber-200"),
  chip("Notice: black on amber-50", "#000000", "tw:amber-50"),
  chip("Notice: black on sky-50", "#000000", "tw:sky-50"),
  chip("Chip: black on violet-100", "#000000", "tw:violet-100"),
  chip("Chip: red-700 on amber-200", "tw:red-700", "tw:amber-200"),
  chip("Bottleneck row: green link on amber-50", "tw:emerald-700", "tw:amber-50"),
  chip("Bottleneck row: red link on amber-50", "tw:red-700", "tw:amber-50"),
  { label: "Disabled green button (white on green, 70% opacity) on surface", fg: "#ffffff", bg: "tw:emerald-700", kind: "disabled", fixed: false, opacity: 0.7, over: "surface" },
  { label: "Disabled dark button (70% opacity) on surface", fg: "#ffffff", bg: "inverse", kind: "disabled", opacity: 0.7, over: "surface" },
  { label: "Disabled secondary button text (70% opacity)", fg: "fg", bg: "surface", kind: "disabled", opacity: 0.7, over: "surface" },
  { label: "Disabled input text on disabled field", fg: "fg", bg: "surface-strong", kind: "disabled", opacity: 0.7, over: "surface" },
  { label: "Disabled text (gray)", fg: "fg-subtle-cool", bg: "surface", kind: "disabled" },
  text("Sidebar item text", "fg", "surface"),
  text("Sidebar item text on hover", "fg", "surface-strong"),
  ui("Sidebar item icon", "fg-muted", "surface"),
  ui("Sidebar item icon on hover", "fg-muted", "surface-strong"),
  { label: "Sidebar active item text and icon", fg: "#ffffff", bg: "tw:emerald-700", kind: "text", fixed: true },
  text("Sidebar group header", "fg", "surface"),
  ui("Sidebar group icon and chevron", "fg-muted", "surface"),
  text("Sidebar neutral count pill", "pill-neutral-fg", "pill-neutral"),
  { label: "Sidebar red count pill (white on red)", fg: "#ffffff", bg: "tw:red-600", kind: "text", fixed: true },
  ui("Sidebar red count pill against sidebar", "tw:red-600", "surface"),
  ui("Account settings gear icon", "fg-muted", "surface"),
  text("Dashboard card header", "fg-1", "surface"),
  text("Dashboard card header on hover", "fg-1", "surface-muted"),
  text("Dashboard card page count", "fg-muted", "surface"),
  text("Dashboard card page row", "fg", "surface"),
  text("Dashboard card page row on hover", "fg", "surface-muted"),
  text("Dashboard card page description", "fg-muted", "surface"),
  text("Dashboard card page description on hover", "fg-muted", "surface-muted"),
  ui("Dashboard card icons and chevrons", "fg-muted", "surface"),
  ui("Dashboard card icons and chevrons on hover", "fg-muted", "surface-muted"),
  text("Dashboard card neutral count pill", "pill-neutral-fg", "pill-neutral"),
  { label: "Dashboard card red count pill (white on red)", fg: "#ffffff", bg: "tw:red-600", kind: "text", fixed: true },
  ui("Dashboard card red count pill against card", "tw:red-600", "surface"),
  ui("Dashboard card red count pill against hovered row", "tw:red-600", "surface-muted"),
  chip("PO status: Open (blue-800 on blue-100)", "tw:blue-800", "tw:blue-100"),
  chip("PO status: Partially received (amber-900 on amber-100)", "tw:amber-900", "tw:amber-100"),
  chip("PO status: Received (green-800 on green-100)", "tw:green-800", "tw:green-100"),
  chip("PO status: Cancelled (gray-800 on gray-200)", "tw:gray-800", "tw:gray-200"),
  chip("PO status: Before tracking (gray-700 on gray-100)", "tw:gray-700", "tw:gray-100"),
  chip("Raw Materials tag: Reorder needed (red-800 on red-100)", "tw:red-800", "tw:red-100"),
  chip("Raw Materials tag: Below par, on order (amber-900 on amber-100)", "tw:amber-900", "tw:amber-100"),
  ui("Raw Materials tag icon: Reorder needed", "tw:red-800", "tw:red-100"),
  ui("Raw Materials tag icon: Below par, on order", "tw:amber-900", "tw:amber-100"),
  { label: "Below par filter chip, selected (white on green)", fg: "#ffffff", bg: "tw:emerald-700", kind: "text", fixed: true },
  text("Below par filter chip, not selected", "fg", "surface"),
  text("Alerts Reorder count pill", "pill-neutral-fg", "pill-neutral"),
  ui("PO receipt progress bar fill against its track", "tw:emerald-600", "surface-strong"),
  text("Over-receipt warning text", "warning-800", "surface"),
  text("Locked PO lines note", "fg-2", "surface-muted"),
  chip("Lot status: Active (green-800 on green-100)", "tw:green-800", "tw:green-100"),
  chip("Lot status: Used up (gray-800 on gray-200)", "tw:gray-800", "tw:gray-200"),
  chip("Lot status: Discarded (red-800 on red-100)", "tw:red-800", "tw:red-100"),
  chip("Batch label: Expired (red-800 on red-100)", "tw:red-800", "tw:red-100"),
  chip("Expiry band: Expired (red-800 on red-100)", "tw:red-800", "tw:red-100"),
  chip("Expiry band: Expiring (amber-900 on amber-100)", "tw:amber-900", "tw:amber-100"),
  chip("Trace: Matched by order number (blue-800 on blue-100)", "tw:blue-800", "tw:blue-100"),
  chip("Trace: gaps note (amber-900 on amber-50)", "tw:amber-900", "tw:amber-50"),
  text("Batch Exp label (muted)", "fg-muted", "surface"),
  text("Batch Exp label on a striped row", "fg-muted", "surface-muted"),
  text("Trace and expiry table rows", "fg", "surface"),
  text("Trace retail invoice row", "fg", "surface-muted"),
  text("Trace links and Retry", "success-700", "surface"),
  text("Past-date warning", "warning-800", "surface"),
  text("Search dialog: input and results", "fg", "surface"),
  text("Search dialog: highlighted option", "fg-1", "surface-strong"),
  text("Search dialog: secondary line on highlighted option", "fg-muted", "surface-strong"),
  text("Search dialog: secondary line", "fg-muted", "surface"),
  text("Search dialog: group headings", "fg-subtle", "surface"),
  text("Search dialog: placeholder", "placeholder", "surface"),
  text("Search dialog: bold match", "fg-1", "surface"),
  text("Search dialog: error", "danger-700", "surface"),
  text("Search button in the sidebar", "fg-2", "surface"),
  text("Search button shortcut", "fg-muted", "surface"),
  ui("Search dialog: icons", "fg-muted", "surface"),
  text("Skeleton: screen-reader Loading text on surface", "fg", "surface"),
  ui("Copy button icon on surface", "fg-muted", "surface"),
  ui("Copy button icon on a hovered row", "fg-muted", "surface-muted"),
  text("Copy button: Copied tooltip", "tw:white", "inverse"),
  ui("Empty state icon", "fg-muted", "surface"),
  text("Empty state line", "fg", "surface"),
  text("Empty state: Clear filters", "success-700", "surface"),
  chip("Toast: success (green-900 on green-50)", "tw:green-900", "tw:green-50"),
  chip("Toast: error (red-900 on red-50)", "tw:red-900", "tw:red-50"),
  text("Toast: info", "fg", "surface"),
  text("Error page: message", "fg", "surface"),
  text("Error page: reference code label", "fg-muted", "surface"),
  text("Error page: reference code", "fg-1", "surface"),
  text("Error page: Try again", "fg-2", "surface"),
  chip("Error page: Back to Dashboard (white on emerald-700)", "tw:white", "tw:emerald-700"),
  text("Filters applied line", "fg-muted", "page"),
  text("Filters applied: Reset", "success-700", "page"),
  text("Unsaved changes: Stay", "fg-2", "surface"),
  chip("Unsaved changes: Leave (white on red-700)", "tw:white", "tw:red-700"),
  // Ops Metrics: cards, chips, chart text and series, tables, badges, annotation markers.
  text("Ops Metrics: KPI value on card", "fg-1", "surface"),
  text("Ops Metrics: KPI label, n and notes on card", "fg-muted", "surface"),
  text("Ops Metrics: change, better", "success-700", "surface"),
  text("Ops Metrics: change, worse", "danger-700", "surface"),
  text("Ops Metrics: table text", "fg", "surface"),
  text("Ops Metrics: range line on page", "fg-muted", "page"),
  text("Ops Metrics: range error on page", "danger-700", "page"),
  text("Ops Metrics: tab, not selected", "fg-muted", "page"),
  text("Ops Metrics: step tooltip", "tw:white", "inverse"),
  chip("Ops Metrics: Low sample badge", "tw:amber-900", "tw:amber-100"),
  chip("Ops Metrics: Bottleneck badge", "tw:red-900", "tw:red-100"),
  chip("Ops Metrics: selected preset (white on emerald-700)", "tw:white", "tw:emerald-700"),
  text("Ops Metrics: chart axis text", "chart-text", "surface"),
  ui("Ops Metrics: series 1 (teal) on surface", "#0d9488", "surface"),
  ui("Ops Metrics: series 2 (amber) on surface", "#d97706", "surface"),
  ui("Ops Metrics: series 3 (blue) on surface", "#3b82f6", "surface"),
  ui("Ops Metrics: series 4 (violet) on surface", "#8b5cf6", "surface"),
  ui("Ops Metrics: annotation marker on surface", "#db2777", "surface"),
  ui("Ops Metrics: hour bars (teal-600) on surface", "tw:teal-600", "surface"),
  // Team alert emails card (Notification Settings).
  text("Team alerts card: text and help", "fg", "surface"),
  text("Team alerts card: headings and labels", "fg-1", "surface"),
  text("Team alerts card: failed result and errors", "danger-600", "surface"),
  chip("Team alerts card: Save button", "tw:white", "tw:emerald-700"),
  // Business Profiles: tabs, read-only letterhead and notes, and the document previews (white paper in both themes).
  chip("Business Profiles: selected business tab", "tw:white", "tw:emerald-700"),
  text("Business Profiles: business tab", "fg", "surface"),
  text("PO Settings: read-only letterhead field", "fg", "surface-muted"),
  text("Managed in Business Profiles note", "fg", "surface-muted"),
  text("Managed note link", "success-700", "surface-muted"),
  chip("Preview paper: text", "tw:zinc-900", "tw:white"),
  chip("Preview paper: secondary text", "tw:zinc-600", "tw:white"),
  chip("Preview paper: label", "tw:zinc-700", "tw:white"),
  chip("Preview payment box: secondary text", "tw:zinc-600", "tw:zinc-50"),
  chip("Preview payment box: text", "tw:zinc-900", "tw:zinc-50"),
  // The incomplete banner is the shared warnBox (a light island in Dark): "Notice: black on amber-50" above.
  // Google Workspace page and the Drive archive chips.
  text("Google Workspace: card text", "fg", "surface"),
  text("Google Workspace: headings and labels", "fg-1", "surface"),
  chip("Google Workspace: Connected chip", "tw:white", "tw:emerald-700"),
  text("Google Workspace: Not connected chip", "fg", "surface"),
  ui("Google Workspace: Not connected chip border", "input-border", "surface"),
  chip("Google Workspace: Needs reconnect / Archiving failed chip", "tw:red-700", "tw:red-50"),
  chip("Google Workspace: warning banner", "#000000", "tw:amber-50"),
  chip("Google Workspace: Connect button", "tw:white", "tw:emerald-700"),
  text("Google Workspace: Retry link and Open in Drive", "success-700", "surface"),
  text("Archived to Drive chip", "fg", "surface"),
  ui("Archived to Drive chip border", "input-border", "surface"),
  ui("Google Workspace: switch (emerald accent) on surface", "tw:emerald-700", "surface"),
  // Google Workspace › Calendar card and Fix file names.
  text("Calendar card: text, counts and failures", "fg", "surface"),
  text("Calendar card: headings and labels", "fg-1", "surface"),
  chip("Calendar card: Sync now button", "tw:white", "tw:emerald-700"),
  chip("Calendar card: needs-permission banner", "#000000", "tw:amber-50"),
  chip("Calendar card: Reconnect link in the banner", "tw:emerald-800", "tw:amber-50"),
  text("Calendar card: sync error text", "danger-600", "surface"),
  chip("Fix file names: confirmation text", "#000000", "tw:amber-50"),
  text("Fix file names: progress text", "fg", "surface"),
  // Google Workspace › Backups card and the Alerts page item.
  text("Backups card: text, counts and history", "fg", "surface"),
  text("Backups card: headings and labels", "fg-1", "surface"),
  chip("Backups card: Run backup now button", "tw:white", "tw:emerald-700"),
  chip("Backups history: Succeeded chip", "tw:white", "tw:emerald-700"),
  chip("Backups history: Failed chip", "tw:red-700", "tw:red-50"),
  chip("Backups history: Partial chip", "#000000", "tw:amber-50"),
  text("Backups history: Running chip", "fg", "surface"),
  ui("Backups history: Running chip border", "input-border", "surface"),
  chip("Backups card: stale banner", "#000000", "tw:amber-50"),
  text("Backups card: row counts toggle", "success-700", "surface"),
  chip("Alerts: Nightly backup is stale", "#000000", "tw:amber-50"),
  chip("Alerts: Open Google Workspace link", "tw:emerald-800", "tw:amber-50"),
  // Ad Library files in Google Drive: the unavailable message, the large-download note, the Workspace line.
  chip("Asset viewer: original unavailable (reconnect Google)", "#000000", "tw:amber-50"),
  text("Asset viewer: large-download note", "fg", "surface"),
  text("Google Workspace: Ad Library files in Drive line", "fg", "surface"),
  text("Google Workspace: Ad Library files in Drive label", "fg-1", "surface"),
  // Google Workspace › Asset mirror card.
  text("Asset mirror: text, counts and lists", "fg", "surface"),
  text("Asset mirror: headings and labels", "fg-1", "surface"),
  chip("Asset mirror: Set up / Copy / Sync now button", "tw:white", "tw:emerald-700"),
  chip("Asset mirror: confirmation and paused note", "#000000", "tw:amber-50"),
  text("Asset mirror: secondary buttons", "fg-1", "surface"),
  // Document emails: Business Profiles card, the Email dialog and the Emailed chip.
  text("Document emails: text, help and log", "fg", "surface"),
  text("Document emails: headings, labels and tabs", "fg-1", "surface"),
  text("Document emails: field errors", "danger-600", "surface"),
  chip("Document emails: selected tab and Send button (white on emerald-700)", "tw:white", "tw:emerald-700"),
  text("Document emails: placeholder chips", "fg-1", "surface-muted"),
  text("Document emails: preview and last-emailed box", "fg", "surface-muted"),
  chip("Document emails: unresolved placeholder (black on amber-100)", "#000000", "tw:amber-100"),
  chip("Document emails: notes (black on amber-50)", "#000000", "tw:amber-50"),
  chip("Document emails: log Sent (black on emerald-100)", "#000000", "tw:emerald-100"),
  chip("Document emails: log Failed (red-800 on red-100)", "tw:red-800", "tw:red-100"),
  text("Document emails: Preview PDF link", "success-800", "surface"),
  text("Emailed chip", "fg", "surface"),
  ui("Emailed chip border", "input-border", "surface"),
  // Activity Log page and the History drawer.
  text("Activity Log: table text and footer", "fg", "surface"),
  text("Activity Log: headings, labels and record names", "fg-1", "surface"),
  text("Activity Log: table header and filter labels", "fg-1", "surface-muted"),
  text("Activity Log: expanded changes", "fg", "surface-muted"),
  text("Activity Log: Show all / History links", "success-700", "surface"),
  ui("Activity Log: filter and History button borders", "input-border", "surface"),
  // Sidebar indent and the description counter.
  ui("Sidebar: guide line beside a group's pages", "input-border", "surface"),
  chip("Sidebar: indented active item (white on emerald-700)", "tw:white", "tw:emerald-700"),
  text("Sidebar: indented item text", "fg", "surface"),
  text("Description counter", "fg-muted", "surface"),
  text("Description counter: over the limit", "danger-700", "surface"),
  ui("Focus ring on page", "focus-ring", "page"),
  ui("Focus ring on surface", "focus-ring", "surface"),
  ui("Focus ring on muted surface", "focus-ring", "surface-muted"),
  ui("Input border on surface", "input-border", "surface"),
  ui("Input border on page", "input-border", "page"),
  ui("Input border on muted surface", "input-border", "surface-muted"),
];

const rows = PAIRS.map((p) => {
  const l = measure(p, light);
  const d = measure(p, p.fixed ? light : dark);
  const min = MIN[p.kind];
  return { ...p, light: l, dark: d, min, ok: l >= min && d >= min };
});

const pad = (s: string, n: number) => (s.length >= n ? s : s + " ".repeat(n - s.length));
const fmt = (n: number) => n.toFixed(2).padStart(6);
const width = Math.max(...rows.map((r) => r.label.length)) + 2;
console.log(`${pad("Pair", width)}  Light   Dark   Min  Result`);
console.log("-".repeat(width + 32));
for (const r of rows) {
  const note = r.fixed ? " (same in both)" : "";
  console.log(`${pad(r.label, width)}${fmt(r.light)} ${fmt(r.dark)}  ${r.min.toFixed(1)}  ${r.ok ? "pass" : "FAIL"}${note}`);
}
const failed = rows.filter((r) => !r.ok);
console.log("");
if (failed.length) {
  console.error(`check:contrast FAILED: ${failed.length} of ${rows.length} pairs are below their minimum.`);
  process.exit(1);
}
console.log(`check:contrast OK (${rows.length} pairs, Light and Dark).`);
