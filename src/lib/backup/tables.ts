/**
 * What the nightly backup exports: the ONE place every public table is
 * listed, either as included (with any columns left out) or as excluded
 * (with the reason). A test fails when a table appears in the migrations or
 * the code that is in neither list, so a new table can't be missed. At run
 * time, live tables in neither list are reported in the manifest and not
 * exported.
 *
 * Always left out: authentication data, API keys and tokens, the Google
 * connection, alert recipient addresses, and Shopify customer personal data
 * (names, emails, phones and addresses; Shopify stays the source for those;
 * order numbers, items, totals, statuses and dates are kept).
 */

export type ExcludedTable = { table: string; reason: string };
export type ExcludedColumn = { table: string; column: string; reason: string };
/** A JSON column of which only these top-level keys are kept (everything else is dropped). */
export type JsonKeep = { table: string; column: string; keep: readonly string[]; reason: string };

const SHOPIFY = "Shopify customer personal data (Shopify stays the source)";

export const EXCLUDED_TABLES: readonly ExcludedTable[] = [
  { table: "google_connection", reason: "Google OAuth refresh token (encrypted) and connected account" },
  { table: "shopify_auth_tokens", reason: "Shopify API access token" },
  { table: "document_email_log", reason: "Document emails sent: recipient addresses (personal data)" },
  { table: "activity_line_parks", reason: "Activity log: ingredient lines held for a few seconds while a formula save finishes (transient)" },
];

export const EXCLUDED_COLUMNS: readonly ExcludedColumn[] = [
  { table: "orders", column: "customer_email", reason: SHOPIFY },
  { table: "orders", column: "customer_name", reason: SHOPIFY },
  { table: "orders", column: "billing_name", reason: SHOPIFY },
  { table: "order_address_verification", column: "address_verification_details", reason: SHOPIFY },
  { table: "order_address_verification", column: "accepted_address", reason: SHOPIFY },
  { table: "order_status", column: "address_verified_hash", reason: "Derived from the customer's shipping address" },
  { table: "fulfillment_log", column: "label_url", reason: "The shipping label shows the customer's name and address" },
  { table: "employee_accounts", column: "email", reason: "Sign-in identity (authentication data)" },
  { table: "employee_accounts", column: "auth_delete_pending_user_id", reason: "Authentication data" },
  { table: "team_alert_settings", column: "recipient_email", reason: "Alert recipient address" },
  { table: "notification_config", column: "recipient_emails", reason: "Notification recipient addresses" },
];

export const JSON_KEEP: readonly JsonKeep[] = [
  {
    table: "fulfillment_orders_cache",
    column: "payload",
    keep: ["orderId", "name", "createdAt", "itemCount", "totalProductWeightOz", "totalPrice", "currencyCode", "lineItems"],
    reason: `${SHOPIFY}: customerName and any other key are dropped`,
  },
];

/** Business tables exported in full (minus the columns above). Append-only logs included. */
export const INCLUDED_TABLES: readonly string[] = [
  // Access and people (no sign-in data)
  "access_audit_log", "employee_accounts", "employee_roles", "employees", "role_features", "roles",
  // Alerts and settings
  "alert_email_log", "team_alert_settings", "notification_config", "notifications", "stats_settings", "fulfillments_settings", "bundle_settings",
  "google_calendar_settings", "calendar_event_links", "document_archives", "drive_folders", "asset_mirror_settings", "asset_drive_mirror", "document_email_templates", "activity_log",
  "backup_settings", "backup_runs", "backup_document_copies",
  // Business profiles and company
  "business_profiles", "business_profile_history", "company_profiles",
  // Products, formulas and BOMs
  "products", "product_variants", "bom_lines", "formulations", "formulation_lines", "formulation_products", "finished_goods",
  "microgreens", "microgreen_mixes", "microgreen_mix_components", "variant_component_map", "deleted_mapping_components", "unmapped_line_items",
  "package_presets", "product_packaging_rules", "shipping_method_map",
  // Production and planning
  "production_cycles", "production_plan_lines", "production_targets", "schedule_events", "cycle_completion_snapshots", "optimization_runs",
  "demand_calibration_overrides", "demand_calibration_settings", "calibration", "freeze_dryer_machine_settings", "freeze_dryer_profiles",
  "yield_entries", "test_batches", "botaniqals_production_batches", "finished_goods_batches", "finished_products_inventory",
  "batch_compliance_reviews", "batch_expiry_events", "batch_ingredient_lots",
  // Inventory and lots
  "inventory", "inventory_items", "inventory_adjustments", "inventory_logs", "inventory_production_events", "inventory_transactions",
  "inventory_webhook_events", "ingredient_lot_events",
  // Procurement and receiving
  "suppliers", "raw_material_suppliers", "equipment_categories", "equipment_items", "equipment_suppliers", "procurement_delete_log",
  "purchase_orders", "po_lines", "po_counters", "purchase_order_receipts", "receiving_details",
  // Compliance logs and SOPs (text and file records; files themselves go to Documents weekly)
  "log_types", "log_fields", "log_entries", "log_entry_files", "log_entry_reviews",
  "sops", "sop_versions", "sop_images", "sop_formula_refs", "sop_migration_staging", "reference_notes",
  // Orders and fulfillment (no customer personal data)
  "orders", "order_line_items", "order_status", "order_events", "order_packaging", "order_batch_picks", "order_address_verification",
  "fulfillment_log", "fulfillment_orders_cache", "fulfillment_orders_cache_state", "sales_import_state",
  "staging_boxes", "staging_box_assignments", "staging_box_counter", "markets",
  // Retail
  "retailers", "retailer_prices", "retailer_terms", "invoices", "invoice_lines", "invoice_counters", "invoice_settings", "line_sheets", "line_sheet_lines",
  // Marketing and growth
  "marketing_assets", "marketing_product_profiles", "asset_categories", "asset_ingredient_links", "asset_ingredient_tags", "asset_product_links",
  "claims", "claim_events", "risky_words", "avoid_phrases", "closing_lines", "caption_templates", "content_pillars", "content_series",
  "content_posts", "content_post_assets", "content_post_claims", "posting_rhythm", "posting_time_windows", "posting_day_notes",
  "premade_posts", "premade_post_assets", "premade_post_caption_history", "premade_post_claims", "premade_post_flags", "premade_post_products",
  "launches", "launch_tasks", "launch_events", "launch_ingredients",
  "leads", "lead_activities", "trips", "trip_stops", "prospecting_settings",
  // Ops metrics
  "ops_events", "ops_annotations",
];

export const excludedTableSet = new Set(EXCLUDED_TABLES.map((t) => t.table));
export const includedTableSet = new Set(INCLUDED_TABLES);
export const excludedColumnsOf = (table: string) => new Set(EXCLUDED_COLUMNS.filter((c) => c.table === table).map((c) => c.column));
export const jsonKeepOf = (table: string) => JSON_KEEP.filter((j) => j.table === table);

/** Everything left out, for the manifest and the admin card. */
export function exclusionList(): Array<{ table: string; column: string | null; reason: string }> {
  return [
    ...EXCLUDED_TABLES.map((t) => ({ table: t.table, column: null, reason: t.reason })),
    ...EXCLUDED_COLUMNS.map((c) => ({ table: c.table, column: c.column, reason: c.reason })),
    ...JSON_KEEP.map((j) => ({ table: j.table, column: `${j.column} (only ${j.keep.join(", ")})`, reason: j.reason })),
  ];
}
