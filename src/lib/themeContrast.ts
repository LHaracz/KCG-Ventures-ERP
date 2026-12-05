/**
 * Color math for the theme contrast check (scripts/check-contrast.ts):
 * parse the CSS color forms the theme uses (#hex, rgb()/rgba(), oklch()),
 * resolve var() references, blend for opacity, and the WCAG contrast
 * ratio. No dependencies; Node and browser alike.
 */
import { contrastRatio } from "@/lib/colorContrast";

export { contrastRatio };

export type Rgba = { r: number; g: number; b: number; a: number };

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));

function oklchToRgb(L: number, C: number, H: number): Rgba {
  const h = (H * Math.PI) / 180;
  const a = C * Math.cos(h);
  const b = C * Math.sin(h);
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.291485548 * b;
  const l = l_ ** 3;
  const m = m_ ** 3;
  const s = s_ ** 3;
  const lin = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
  const [r, g, bl] = lin.map((c) => {
    const v = clamp01(c);
    return 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);
  });
  return { r, g, b: bl, a: 1 };
}

/** Parses #rgb, #rrggbb, rgb()/rgba() and oklch(); null for anything else. */
export function parseColor(input: string): Rgba | null {
  const v = input.trim().toLowerCase();
  let m = /^#([0-9a-f]{3})$/.exec(v);
  if (m) {
    const [r, g, b] = m[1].split("").map((c) => parseInt(c + c, 16));
    return { r, g, b, a: 1 };
  }
  m = /^#([0-9a-f]{6})$/.exec(v);
  if (m) {
    return { r: parseInt(m[1].slice(0, 2), 16), g: parseInt(m[1].slice(2, 4), 16), b: parseInt(m[1].slice(4, 6), 16), a: 1 };
  }
  m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/.exec(v);
  if (m) {
    const alpha = m[4] == null ? 1 : m[4].endsWith("%") ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
    return { r: +m[1], g: +m[2], b: +m[3], a: alpha };
  }
  m = /^oklch\(\s*([\d.]+)(%?)\s+([\d.]+)\s+([\d.]+)\s*\)$/.exec(v);
  if (m) {
    const L = m[2] === "%" ? parseFloat(m[1]) / 100 : parseFloat(m[1]);
    return oklchToRgb(L, parseFloat(m[3]), parseFloat(m[4]));
  }
  return null;
}

/** Resolves var(--x) chains against a variable table, then parses. */
export function resolveColor(value: string, vars: Record<string, string>, depth = 0): Rgba | null {
  const v = value.trim();
  const m = /^var\(\s*(--[\w-]+)\s*\)$/.exec(v);
  if (m) {
    if (depth > 10 || !(m[1] in vars)) return null;
    return resolveColor(vars[m[1]], vars, depth + 1);
  }
  return parseColor(v);
}

/** `top` drawn over an opaque `bottom` with the given extra opacity. */
export function blend(top: Rgba, bottom: Rgba, opacity = 1): Rgba {
  const a = top.a * opacity;
  return {
    r: top.r * a + bottom.r * (1 - a),
    g: top.g * a + bottom.g * (1 - a),
    b: top.b * a + bottom.b * (1 - a),
    a: 1,
  };
}

export function toHex(c: Rgba): string {
  const h = (n: number) => Math.round(Math.min(255, Math.max(0, n))).toString(16).padStart(2, "0");
  return `#${h(c.r)}${h(c.g)}${h(c.b)}`;
}

/** WCAG ratio of two opaque colors. */
export function ratio(a: Rgba, b: Rgba): number {
  return contrastRatio(toHex(a), toHex(b)) ?? 1;
}

/** `--name: value;` lines inside the first `selector { ... }` block of a stylesheet. */
export function readTokenBlock(css: string, selector: string): Record<string, string> {
  const start = css.indexOf(`${selector} {`);
  if (start < 0) return {};
  const end = css.indexOf("}", start);
  const out: Record<string, string> = {};
  for (const line of css.slice(start, end).split("\n")) {
    const m = /^\s*(--[\w-]+)\s*:\s*(.+?);\s*$/.exec(line);
    if (m) out[m[1]] = m[2];
  }
  return out;
}
