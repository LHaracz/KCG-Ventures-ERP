/**
 * Activity log (pure): areas and actions, the changed-column diff (the same
 * rules as activity_diff in activity_log.sql), record labels, the one-line
 * summary per entry, the "Field: old -> new" lines, the History kinds and
 * building the page query from the filters. No I/O; safe in the browser.
 */

export const AREAS = ["Pricing", "Formulas", "Purchase orders", "Invoices", "Production", "Inventory", "Permissions", "Business settings", "Integrations"] as const;
export type Area = (typeof AREAS)[number];
export const ACTIONS = ["created", "updated", "deleted", "status_changed", "permission_changed", "connected", "disconnected"] as const;
export type Action = (typeof ACTIONS)[number];
export const ACTION_LABEL: Record<Action, string> = {
  created: "Created",
  updated: "Updated",
  deleted: "Deleted",
  status_changed: "Status changed",
  permission_changed: "Permission changed",
  connected: "Connected",
  disconnected: "Disconnected",
};
export const PAGE_SIZE = 50;
export const DEFAULT_DAYS = 30;

export type Change = { old?: unknown; new?: unknown; changed?: boolean };
export type Changes = Record<string, Change>;
export type ActivityRow = {
  id: string;
  occurred_at: string;
  actor_id: string | null;
  actor_name: string;
  area: Area;
  action: Action;
  table_name: string;
  record_id: string | null;
  record_label: string | null;
  changes: Changes | null;
  source: string;
};

// --- Diff and labels --------------------------------------------------------------------------
const blank = (v: unknown) => v === undefined || v === null;
const same = (a: unknown, b: unknown) => {
  if (blank(a) && blank(b)) return true;
  if (blank(a) || blank(b)) return false;
  const na = typeof a === "number" || (typeof a === "string" && a.trim() !== "" && !Number.isNaN(Number(a)));
  const nb = typeof b === "number" || (typeof b === "string" && b.trim() !== "" && !Number.isNaN(Number(b)));
  if (na && nb && (typeof a === "number" || typeof b === "number")) return Number(a) === Number(b);
  return JSON.stringify(a) === JSON.stringify(b);
};

/** The changed allowed columns only (updated_at never counts); masked columns say only that they changed. */
export function diffAllowed(oldRow: Record<string, unknown> | null, newRow: Record<string, unknown> | null, allowed: readonly string[], masked: readonly string[] = []): Changes {
  const out: Changes = {};
  for (const raw of allowed) {
    const c = raw.trim();
    if (!c || c === "updated_at") continue;
    const o = oldRow?.[c] ?? null;
    const n = newRow?.[c] ?? null;
    if (same(o, n)) continue;
    out[c] = masked.includes(c) ? { changed: true } : { old: o, new: n };
  }
  return out;
}

/** A short label for a record: its prefix and name or number, at most 200 characters (never a customer's details). */
export function recordLabel(prefix: string | null, name: string | number | null | undefined, extra?: string | null): string {
  const main = [prefix, name === null || name === undefined ? "" : String(name)].filter((x) => x && String(x).trim()).join(" ").trim();
  const full = extra ? `${main} (${extra})` : main;
  return (full || "Record").slice(0, 200);
}

// --- Display ----------------------------------------------------------------------------------
const FIELD_LABEL: Record<string, string> = {
  sale_price_per_unit: "Sale price per unit",
  sale_price: "Sale price",
  unit_cost: "Unit cost",
  cost_per_unit: "Cost per unit",
  par_level: "Par level",
  is_active: "Active",
  supplier_id: "Supplier",
  is_preferred: "Preferred",
  archived_at: "Archived",
  wholesale_price: "Wholesale price",
  msrp: "MSRP",
  draft_sale_price_per_unit: "Draft sale price",
  deleted_at: "Deleted",
  qty_per_unit: "Amount per unit",
  inventory_item: "Ingredient",
  unit_label: "Unit",
  vendor_name: "Vendor",
  due_date: "Due date",
  initial_qty: "Starting quantity",
  batch_code: "Batch code",
  batch_id: "Batch",
  quantity_produced: "Quantity produced",
  expiration_date: "Expiry date",
  adjustment_type: "Adjustment type",
  quantity_delta: "Quantity change",
  feature_key: "Feature",
  recipient_emails: "Recipients",
  recipient_email: "Recipient",
  bcc_addresses: "Hidden copies",
  connected_at: "Connection",
  company_profile_id: "Linked purchase order profile",
  po_footer: "PO footer",
};
export function fieldLabel(key: string): string {
  if (FIELD_LABEL[key]) return FIELD_LABEL[key];
  const s = key.replace(/_/g, " ").trim();
  return s ? s[0].toUpperCase() + s.slice(1) : key;
}

export function valueText(v: unknown): string {
  if (v === null || v === undefined || v === "") return "(blank)";
  if (typeof v === "boolean") return v ? "Yes" : "No";
  if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(v)) return v.slice(0, 10);
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

/** "Field: old -> new" lines for an entry's changes. */
export function changeLines(changes: Changes | null | undefined): string[] {
  if (!changes) return [];
  return Object.entries(changes).map(([k, c]) => (c && c.changed ? `${fieldLabel(k)}: changed (not shown)` : `${fieldLabel(k)}: ${valueText(c?.old)} -> ${valueText(c?.new)}`));
}

/** The one-line summary for an entry. */
export function summaryFor(row: Pick<ActivityRow, "action" | "table_name" | "record_label" | "changes">): string {
  const label = row.record_label || "a record";
  const ch = row.changes ?? {};
  const keys = Object.keys(ch);
  if (row.table_name === "formulation_lines") return row.action === "deleted" ? "Ingredients cleared" : "Ingredients edited";
  switch (row.action) {
    case "created":
      return `Created ${label}`;
    case "deleted":
      return `Deleted ${label}`;
    case "connected":
      return `Connected ${label}`;
    case "disconnected":
      return `Disconnected ${label}`;
    case "status_changed": {
      const status = ch.status;
      return status && !status.changed ? `Status ${valueText(status.old)} -> ${valueText(status.new)}` : `Status changed on ${label}`;
    }
    case "permission_changed": {
      const f = ch.feature_key;
      if (f) return f.new ? `Granted ${valueText(f.new)} to ${label}` : `Removed ${valueText(f.old)} from ${label}`;
      const r = ch.role;
      if (r) return r.new ? `Gave the ${valueText(r.new)} role to ${label}` : `Removed the ${valueText(r.old)} role from ${label}`;
      return `Permissions changed for ${label}`;
    }
    default:
      return keys.length ? `Changed ${keys.map((k) => fieldLabel(k).toLowerCase()).join(", ")}` : `Updated ${label}`;
  }
}

// --- History kinds ----------------------------------------------------------------------------
/** Which logged tables belong to each record's History (record_id is the record's id). */
export const HISTORY_TABLES = {
  product: ["products", "product_variants", "bom_lines"],
  formulation: ["formulation_products", "formulations", "formulation_lines"],
  purchase_order: ["purchase_orders"],
  invoice: ["invoices"],
  fg_batch: ["finished_goods_batches"],
  production_batch: ["botaniqals_production_batches"],
} as const;
export type HistoryKind = keyof typeof HISTORY_TABLES;
export const isHistoryKind = (v: unknown): v is HistoryKind => typeof v === "string" && Object.prototype.hasOwnProperty.call(HISTORY_TABLES, v);

// --- Filters to the query ---------------------------------------------------------------------
export type Filters = { from: string; to: string; people: string; area: string; action: string; q: string; page: number; entry?: string | null };
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** New York's UTC offset on a date, as "-05:00" or "-04:00". */
export function nyOffset(date: string): string {
  const d = new Date(`${date}T12:00:00Z`);
  const name = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", timeZoneName: "shortOffset" }).formatToParts(d).find((p) => p.type === "timeZoneName")?.value ?? "GMT-5";
  const m = /GMT([+-])(\d{1,2})(?::(\d{2}))?/.exec(name);
  return m ? `${m[1]}${m[2].padStart(2, "0")}:${m[3] ?? "00"}` : "-05:00";
}
const addDays = (date: string, n: number) => {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
/** Today in New York (YYYY-MM-DD). */
export const nyToday = (now: Date = new Date()) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);

/** The date range shown: the chosen dates, or the last 30 days (New York). */
export function effectiveRange(f: Pick<Filters, "from" | "to">, now: Date = new Date()): { from: string; to: string } {
  const to = DATE_RE.test(f.to) ? f.to : nyToday(now);
  const from = DATE_RE.test(f.from) ? f.from : addDays(to, -(DEFAULT_DAYS - 1));
  return from <= to ? { from, to } : { from: to, to: from };
}

export type PageQuery = { p_from: string; p_to: string; p_actors: string[] | null; p_area: string | null; p_action: string | null; p_q: string | null; p_limit: number; p_offset: number; p_entry: string | null };

/** The database call for the filters: New York day boundaries (the end date included), 50 per page. */
export function buildPageQuery(f: Filters, now: Date = new Date()): PageQuery {
  const { from, to } = effectiveRange(f, now);
  const end = addDays(to, 1);
  const people = f.people
    .split(",")
    .map((x) => x.trim())
    .filter((x) => x === "system" || UUID_RE.test(x));
  const page = Number.isFinite(f.page) && f.page >= 1 ? Math.floor(f.page) : 1;
  const entry = f.entry && UUID_RE.test(f.entry) ? f.entry : null;
  return {
    p_from: entry ? "2000-01-01T00:00:00Z" : new Date(`${from}T00:00:00${nyOffset(from)}`).toISOString(),
    p_to: entry ? "9999-12-31T00:00:00Z" : new Date(`${end}T00:00:00${nyOffset(end)}`).toISOString(),
    p_actors: people.length ? people : null,
    p_area: (AREAS as readonly string[]).includes(f.area) ? f.area : null,
    p_action: (ACTIONS as readonly string[]).includes(f.action) ? f.action : null,
    p_q: f.q.trim() ? f.q.trim().slice(0, 100) : null,
    p_limit: PAGE_SIZE,
    p_offset: (page - 1) * PAGE_SIZE,
    p_entry: entry,
  };
}

/** Column names that hold customer personal data somewhere in the app: none may be logged with its value. */
export const CUSTOMER_DATA_COLUMNS = [
  "customer_name",
  "customer_email",
  "customer_phone",
  "billing_name",
  "billing_address",
  "shipping_name",
  "shipping_address",
  "shipping_address1",
  "shipping_address2",
  "shipping_phone",
  "accepted_address",
  "address_verification_details",
  "retailer_snapshot",
  "bill_to",
  "ship_to",
  "contact_name",
  "contact_email",
  "contact_phone",
  "vendor_email",
  "vendor_phone",
  "vendor_contact_name",
  "to_addresses",
  "cc_addresses",
  "bcc_addresses",
  "recipient_emails",
  "recipient_email",
  "account_email",
  "encrypted_refresh_token",
  "token_iv",
  "granted_scopes",
  "access_token",
  "label_url",
] as const;
