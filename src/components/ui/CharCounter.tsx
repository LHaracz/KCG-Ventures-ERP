import { PRODUCT_DESCRIPTION_MAX, limitCounter } from "@/lib/descriptionLimit";

/** "212 / 300" under a field, with a message at or over the limit (announced politely). Never cuts the text. */
export function CharCounter({ text, max = PRODUCT_DESCRIPTION_MAX, id }: { text: string; max?: number; id?: string }) {
  const c = limitCounter(text, max);
  return (
    <span id={id} aria-live="polite" data-testid="char-counter" data-state={c.state} className="flex flex-wrap items-center gap-x-2">
      <span className={c.state === "over" ? "font-semibold text-danger-700" : "text-fg-muted"}>{c.text}</span>
      {c.message ? <span className={c.state === "over" ? "font-medium text-danger-700" : "font-medium text-fg"}>{c.message}</span> : null}
    </span>
  );
}
