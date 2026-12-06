/**
 * Copy helpers (pure part + the browser call). copyTextFor() is exactly the
 * text shown (trimmed), never anything hidden. copyToClipboard() uses the
 * Clipboard API and falls back to a hidden text area + execCommand (older
 * Edge, non-secure contexts).
 */
export function copyTextFor(shown: string | number | null | undefined): string {
  return String(shown ?? "").replace(/\s+/g, " ").trim();
}

export async function copyToClipboard(text: string, doc: Document = document): Promise<boolean> {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall back below.
  }
  try {
    const ta = doc.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    doc.body.appendChild(ta);
    ta.select();
    const ok = typeof doc.execCommand === "function" ? doc.execCommand("copy") : false;
    doc.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}
