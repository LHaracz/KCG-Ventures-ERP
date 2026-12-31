/** Calendar sync categories (no imports, safe in the browser). */
export type SourceType = "production_cycle" | "launch_task" | "lead_follow_up" | "po_delivery" | "invoice_due" | "grow_sow" | "grow_harvest" | "marketing_post";
export type Category = "production_cycles" | "tasks" | "po_deliveries" | "invoice_due" | "grow_schedule" | "marketing_posts";
export const CATEGORIES: readonly Category[] = ["production_cycles", "tasks", "po_deliveries", "invoice_due", "grow_schedule", "marketing_posts"];
export const CATEGORY_LABEL: Record<Category, string> = {
  production_cycles: "Production cycles",
  tasks: "Launch tasks and lead follow-ups",
  po_deliveries: "Purchase order deliveries (needed-by date)",
  invoice_due: "Invoice due dates",
  grow_schedule: "MiniLeaf grow schedule (sow and harvest)",
  marketing_posts: "Marketing posts",
};
export const CATEGORY_OF: Record<SourceType, Category> = {
  production_cycle: "production_cycles",
  launch_task: "tasks",
  lead_follow_up: "tasks",
  po_delivery: "po_deliveries",
  invoice_due: "invoice_due",
  grow_sow: "grow_schedule",
  grow_harvest: "grow_schedule",
  marketing_post: "marketing_posts",
};

