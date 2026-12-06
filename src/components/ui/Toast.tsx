"use client";

/**
 * One toast for the whole app: bottom centre, stacked (never overlapping),
 * success and info close after 5 s, errors stay until dismissed. Success and
 * info are announced politely (role="status"), errors assertively
 * (role="alert"). Mount <Toaster /> once (Navigation does); call toast.*
 * from anywhere.
 */
import { useSyncExternalStore } from "react";
import { X } from "lucide-react";

export type ToastKind = "success" | "error" | "info";
export type ToastItem = { id: number; kind: ToastKind; text: string };

export const TOAST_DURATION_MS = 5000;
/** Same colors in both themes (light "island" fills). */
export const TOAST_STYLE: Record<ToastKind, string> = {
  success: "border-green-300 bg-green-50 text-green-900",
  error: "border-red-300 bg-red-50 text-red-900",
  info: "border-line-strong bg-surface text-fg",
};

const store = { items: [] as ToastItem[], next: 1, listeners: new Set<() => void>(), timers: new Map<number, ReturnType<typeof setTimeout>>() };
const emit = () => store.listeners.forEach((l) => l());
const EMPTY: ToastItem[] = [];

export function dismissToast(id: number) {
  const t = store.timers.get(id);
  if (t) clearTimeout(t);
  store.timers.delete(id);
  store.items = store.items.filter((i) => i.id !== id);
  emit();
}

function push(kind: ToastKind, text: string): number {
  const id = store.next++;
  // At most 4 at once: the oldest non-error goes first.
  let items = [...store.items, { id, kind, text }];
  while (items.length > 4) {
    const drop = items.find((i) => i.kind !== "error") ?? items[0];
    items = items.filter((i) => i !== drop);
  }
  store.items = items;
  if (kind !== "error") store.timers.set(id, setTimeout(() => dismissToast(id), TOAST_DURATION_MS));
  emit();
  return id;
}

export const toast = {
  success: (text: string) => push("success", text),
  error: (text: string) => push("error", text),
  info: (text: string) => push("info", text),
  clear: () => {
    for (const id of [...store.timers.keys()]) clearTimeout(store.timers.get(id)!);
    store.timers.clear();
    store.items = [];
    emit();
  },
};

const subscribe = (l: () => void) => {
  store.listeners.add(l);
  return () => {
    store.listeners.delete(l);
  };
};

export function Toaster() {
  const items = useSyncExternalStore(subscribe, () => store.items, () => EMPTY);
  return (
    <div className="pointer-events-none fixed bottom-4 left-1/2 z-[70] flex w-[min(28rem,calc(100vw-2rem))] -translate-x-1/2 flex-col gap-2" data-testid="toaster">
      {/* Live regions exist before any message so screen readers pick them up. */}
      <div role="status" aria-live="polite" className="flex flex-col gap-2">
        {items.filter((i) => i.kind !== "error").map((i) => (
          <ToastCard key={i.id} item={i} />
        ))}
      </div>
      <div role="alert" aria-live="assertive" className="flex flex-col gap-2">
        {items.filter((i) => i.kind === "error").map((i) => (
          <ToastCard key={i.id} item={i} />
        ))}
      </div>
    </div>
  );
}

function ToastCard({ item }: { item: ToastItem }) {
  return (
    <div className={`pointer-events-auto flex items-start gap-2 rounded-md border px-3 py-2 text-sm shadow-lg ${TOAST_STYLE[item.kind]}`} data-testid="toast" data-kind={item.kind}>
      <p className="min-w-0 flex-1">{item.text}</p>
      <button type="button" onClick={() => dismissToast(item.id)} aria-label="Dismiss message" className="-mr-1 rounded p-0.5 opacity-80 hover:opacity-100">
        <X aria-hidden="true" className="h-4 w-4" />
      </button>
    </div>
  );
}
