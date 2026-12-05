// The contrast math behind npm run check:contrast: WCAG ratio, color
// parsing (hex, rgba, oklch), var() resolution, opacity blending, and
// reading the token blocks.
import { describe, expect, it } from "vitest";
import { blend, contrastRatio, parseColor, ratio, readTokenBlock, resolveColor, toHex } from "@/lib/themeContrast";

describe("contrast ratio", () => {
  it("matches WCAG reference values", () => {
    expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 5);
    expect(contrastRatio("#ffffff", "#ffffff")).toBeCloseTo(1, 5);
    expect(contrastRatio("#767676", "#ffffff")).toBeCloseTo(4.54, 2);
    expect(contrastRatio("#ffffff", "#767676")).toBeCloseTo(4.54, 2); // order does not matter
  });
});

describe("color parsing", () => {
  it("reads hex, rgb/rgba and oklch", () => {
    expect(toHex(parseColor("#fff")!)).toBe("#ffffff");
    expect(parseColor("rgba(0, 0, 0, 0.1)")).toEqual({ r: 0, g: 0, b: 0, a: 0.1 });
    expect(toHex(parseColor("oklch(98.5% 0 0)")!)).toBe("#fafafa"); // Tailwind zinc-50
    expect(toHex(parseColor("oklch(0% 0 0)")!)).toBe("#000000");
    expect(parseColor("not-a-color")).toBeNull();
  });
  it("resolves var() chains", () => {
    const vars = { "--surface": "var(--color-white)", "--color-white": "#fff" };
    expect(toHex(resolveColor("var(--surface)", vars)!)).toBe("#ffffff");
    expect(resolveColor("var(--missing)", vars)).toBeNull();
  });
  it("blends for opacity before measuring", () => {
    const white = parseColor("#ffffff")!;
    const black = parseColor("#000000")!;
    expect(toHex(blend(black, white, 0.5))).toBe("#808080");
    expect(ratio(blend(black, white, 0.5), white)).toBeCloseTo(3.95, 2);
  });
  it("reads one token per line from a block", () => {
    const css = ":root {\n  --fg: #000;\n  --surface: var(--color-white);\n}\n.dark {\n  --fg: #ededed;\n}";
    expect(readTokenBlock(css, ":root")).toEqual({ "--fg": "#000", "--surface": "var(--color-white)" });
    expect(readTokenBlock(css, ".dark")).toEqual({ "--fg": "#ededed" });
  });
});
