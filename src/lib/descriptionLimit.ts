/**
 * The product description limit, defined here only: the Marketing Hub
 * short description (field, counter and server check), the per-sheet
 * description override on line sheets, the line sheet PDF and its pre-flight
 * warning. The database checks match (marketing_product_profiles.mpp_len,
 * line_sheet_lines_len). Characters are counted after trimming surrounding
 * whitespace. Typed text is never cut: the counter says when the limit is
 * reached or passed, and saving is refused over it.
 */
export const PRODUCT_DESCRIPTION_MAX = 500;

export const trimmedLength = (text: string | null | undefined) => (text ?? "").trim().length;

export type LimitState = "ok" | "at_limit" | "over";
export type LimitCounter = { count: number; max: number; text: string; state: LimitState; message: string | null };

/** "212 / 500", plus a message at or over the limit. */
export function limitCounter(text: string | null | undefined, max: number = PRODUCT_DESCRIPTION_MAX): LimitCounter {
  const count = trimmedLength(text);
  const state: LimitState = count > max ? "over" : count === max ? "at_limit" : "ok";
  const message =
    state === "over"
      ? `${count - max} ${count - max === 1 ? "character" : "characters"} over the ${max} limit. Shorten it to save.`
      : state === "at_limit"
        ? `Limit reached: ${max} characters.`
        : null;
  return { count, max, text: `${count} / ${max}`, state, message };
}

/** The trimmed text, or its first `max` characters ending with "…" when longer (older data). */
export function shortenTo(text: string | null | undefined, max: number = PRODUCT_DESCRIPTION_MAX): string {
  const t = (text ?? "").trim();
  if (t.length <= max) return t;
  return `${t.slice(0, max).trimEnd()}…`;
}

export const isOverLimit = (text: string | null | undefined, max: number = PRODUCT_DESCRIPTION_MAX) => trimmedLength(text) > max;
