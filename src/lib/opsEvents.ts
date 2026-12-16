/**
 * Ops Metrics event recording for server routes (service role). Each route
 * calls recordOpsEvent AFTER its action has succeeded, with the acting
 * employee taken from the verified session (callerOf), never from the
 * request body. It never throws and never changes the route's response: it
 * waits at most about one second, logs one warning line on failure (event
 * type and a short reason only) and does not retry. A dedupe key with a
 * unique index makes a retried request a no-op.
 */
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { callerOf } from "@/lib/access/api";

export type OpsEventType =
  | "order_picked"
  | "order_staged"
  | "address_edited"
  | "label_generated"
  | "label_printed"
  | "label_voided"
  | "order_flagged"
  | "order_unflagged"
  | "order_shipped"
  | "production_status_changed"
  | "production_produced"
  | "batch_created";

export type OpsSubjectType = "order" | "production" | "batch";
export type OpsMetaValue = string | number | boolean | null | undefined;

export type OpsEventInput = {
  type: OpsEventType;
  subjectType: OpsSubjectType;
  subjectId: string;
  /** employee_accounts.id from the verified session; null = system (no signed-in user). */
  actorId: string | null;
  /** The action's own time when one exists (ISO). */
  occurredAt?: string | null;
  meta?: Record<string, OpsMetaValue>;
  /** Stable per action: type + subject + a reference such as the label id or the action time. */
  dedupeKey: string;
};

type InsertClient = {
  from(table: "ops_events"): {
    upsert(row: Record<string, unknown>, opts: { onConflict: string; ignoreDuplicates: boolean }): PromiseLike<{ error: { message: string } | null }>;
  };
};

export const OPS_META_KEYS = new Set([
  "reason_code", "lines", "units", "suggested_package", "chosen_package", "tare_oz", "parcel_weight_oz", "carrier", "service",
  "cheapest_rate", "label_cost", "shipping_charged", "replacement", "product_id", "planned_qty", "actual_qty", "planned_date",
  "from_status", "to_status", "business", "system", "label_id", "correction", "box",
]);

export const OPS_RECORD_TIMEOUT_MS = 1000;

/** Keeps only allow-listed keys with short, non-personal scalar values (same rule as the database check). */
export function cleanOpsMeta(meta: Record<string, OpsMetaValue> | undefined, system: boolean): Record<string, string | number | boolean> | null {
  const out: Record<string, string | number | boolean> = {};
  for (const [k, v] of Object.entries(meta ?? {})) {
    if (!OPS_META_KEYS.has(k) || v === null || v === undefined) continue;
    if (typeof v === "number") {
      if (Number.isFinite(v)) out[k] = v;
    } else if (typeof v === "boolean") {
      out[k] = v;
    } else {
      const s = String(v).replace(/[\u0000-\u001f\u007f]/g, " ").trim();
      if (s && s.length <= 80 && !s.includes("@")) out[k] = s;
    }
  }
  if (system) out.system = true;
  return Object.keys(out).length ? out : null;
}

/** The acting employee's account id from the request verified by guardApi (null if none). */
export function opsActorOf(request: Request): string | null {
  try {
    return callerOf(request).access.accountId ?? null;
  } catch {
    return null;
  }
}

/** Records one event; resolves true when written (or already there), false otherwise. Never throws. */
export async function recordOpsEvent(input: OpsEventInput, db: InsertClient | null = supabaseAdmin as unknown as InsertClient | null, timeoutMs = OPS_RECORD_TIMEOUT_MS): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    if (!db) throw new Error("not configured");
    const subjectId = String(input.subjectId ?? "").slice(0, 100);
    if (!subjectId || !input.dedupeKey) throw new Error("missing subject");
    const row = {
      event_type: input.type,
      subject_type: input.subjectType,
      subject_id: subjectId,
      actor_id: input.actorId,
      occurred_at: input.occurredAt ?? new Date().toISOString(),
      source: "live",
      meta: cleanOpsMeta(input.meta, input.actorId === null),
      dedupe_key: input.dedupeKey.slice(0, 300),
    };
    const write = Promise.resolve(db.from("ops_events").upsert(row, { onConflict: "dedupe_key", ignoreDuplicates: true }));
    const timeout = new Promise<{ error: { message: string } }>((resolve) => {
      timer = setTimeout(() => resolve({ error: { message: "timed out" } }), timeoutMs);
    });
    const { error } = await Promise.race([write, timeout]);
    if (error) throw new Error(error.message);
    return true;
  } catch (e) {
    const reason = (e instanceof Error ? e.message : "unknown").replace(/\s+/g, " ").slice(0, 120);
    console.warn(`[ops-events] ${input.type} not recorded: ${reason}`);
    return false;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Dedupe-key time part to the minute (UTC): a retried request within the minute is the same action. */
export const opsKeyMinute = (iso: string) => new Date(iso).toISOString().slice(0, 16);

/**
 * Records the automatic out-of-stock flags a sync set or cleared: system
 * events (no signed-in user), except the one order an employee explicitly
 * unflagged, which is credited to them.
 */
export function recordFlagSyncEvents(credit?: { orderId: string; actorId: string | null }) {
  return async (changes: { flagged: string[]; cleared: string[] }) => {
    const minute = opsKeyMinute(new Date().toISOString());
    const actorFor = (id: string) => (credit && credit.orderId === id ? credit.actorId : null);
    await Promise.all([
      ...changes.flagged.slice(0, 200).map((id) =>
        recordOpsEvent({ type: "order_flagged", subjectType: "order", subjectId: id, actorId: null, meta: { reason_code: "out_of_stock" }, dedupeKey: `order_flagged:${id}:${minute}` }),
      ),
      ...changes.cleared.slice(0, 200).map((id) =>
        recordOpsEvent({ type: "order_unflagged", subjectType: "order", subjectId: id, actorId: actorFor(id), meta: { reason_code: "out_of_stock" }, dedupeKey: `order_unflagged:${id}:${minute}` }),
      ),
    ]);
  };
}
