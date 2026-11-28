// Table helpers (pure): word search in any order, pagination edges,
// natural name order, and the Products & BOM business filter. Invented data.
import { describe, expect, it } from "vitest";
import { businessCounts, businessFromParam, filterProductsByBusiness, matchesWordsInAnyOrder, naturalCompare, pageNumbers, paginate } from "@/lib/listFilters";

describe("matchesWordsInAnyOrder", () => {
  it("case, any order, extra spaces, partial words, empty query, accents", () => {
    expect(matchesWordsInAnyOrder("Ingredient A Powder", "powder ingredient")).toBe(true);
    expect(matchesWordsInAnyOrder("Ingredient A Powder", "  POWD   ingr  ")).toBe(true);
    expect(matchesWordsInAnyOrder("Ingredient A Powder", "ingredient liquid")).toBe(false);
    expect(matchesWordsInAnyOrder("Ingredient A", "")).toBe(true);
    expect(matchesWordsInAnyOrder("Ingredient A", "   ")).toBe(true);
    expect(matchesWordsInAnyOrder("Crème Base", "creme")).toBe(true);
    expect(matchesWordsInAnyOrder(null, "x")).toBe(false);
  });
});

describe("paginate", () => {
  it("edges: 0, 1, 50, 51 and 100 items", () => {
    expect(paginate(0, 1)).toEqual({ page: 1, pages: 1, from: 0, to: 0 });
    expect(paginate(1, 1)).toEqual({ page: 1, pages: 1, from: 0, to: 1 });
    expect(paginate(50, 1)).toEqual({ page: 1, pages: 1, from: 0, to: 50 });
    expect(paginate(51, 2)).toEqual({ page: 2, pages: 2, from: 50, to: 51 });
    expect(paginate(100, 2)).toEqual({ page: 2, pages: 2, from: 50, to: 100 });
    expect(paginate(100, 9).page).toBe(2);
    expect(paginate(100, 0).page).toBe(1);
  });
  it("page numbers with ellipses", () => {
    expect(pageNumbers(1, 3)).toEqual([1, 2, 3]);
    expect(pageNumbers(5, 12)).toEqual([1, "…", 4, 5, 6, "…", 12]);
    expect(pageNumbers(1, 12)).toEqual([1, 2, "…", 12]);
  });
});

describe("naturalCompare", () => {
  it("numbers in order, case ignored", () => {
    expect(["Jar 10", "jar 2", "Jar 1", "Ingredient B", "ingredient a"].sort(naturalCompare)).toEqual(["ingredient a", "Ingredient B", "Jar 1", "jar 2", "Jar 10"]);
  });
});

describe("filterProductsByBusiness", () => {
  const products = [
    { name: "Product A", is_microgreen: true },
    { name: "Product B", is_microgreen: false },
    { name: "Product C", is_microgreen: null },
  ];
  it("true is MiniLeaf; false and blank are BotanIQals", () => {
    expect(filterProductsByBusiness(products, "minileaf").map((p) => p.name)).toEqual(["Product A"]);
    expect(filterProductsByBusiness(products, "botaniqals").map((p) => p.name)).toEqual(["Product B", "Product C"]);
    expect(filterProductsByBusiness(products, "all")).toHaveLength(3);
    expect(businessCounts(products)).toEqual({ all: 3, botaniqals: 2, minileaf: 1 });
    expect([businessFromParam("minileaf"), businessFromParam("x"), businessFromParam(null)]).toEqual(["minileaf", "all", "all"]);
  });
});
