import { describe, expect, it } from "vitest";
import { WCAG_AA, composite, contrast, contrastOf, hexToRgb, luminance } from "./contrast";

describe("コントラスト比（WCAG）", () => {
  it("黒と白は 21、同じ色は 1", () => {
    expect(contrast("#000000", "#ffffff")).toBeCloseTo(21, 10);
    expect(contrast("#ffffff", "#ffffff")).toBe(1);
  });

  it("順序によらない", () => {
    expect(contrast("#ffffff", "#d42020")).toBe(contrast("#d42020", "#ffffff"));
    expect(contrastOf([13, 17, 23], [240, 246, 252])).toBe(contrastOf([240, 246, 252], [13, 17, 23]));
  });

  it("4.5 の境目（白の上の #767676 は超え、#777777 は届かない）", () => {
    expect(contrast("#767676", "#ffffff")).toBeGreaterThanOrEqual(WCAG_AA);
    expect(contrast("#777777", "#ffffff")).toBeLessThan(WCAG_AA);
  });

  it("16 進数の色を RGB にし、相対輝度を求める", () => {
    expect(hexToRgb("#0d1117")).toEqual([13, 17, 23]);
    expect(luminance([0, 0, 0])).toBe(0);
    expect(luminance([255, 255, 255])).toBeCloseTo(1, 10);
  });

  it("半透明の色は、下の色と混ぜる（不透明ならそのまま、透明なら下の色）", () => {
    expect(composite([0, 0, 0], 0.5, [255, 255, 255])).toEqual([127.5, 127.5, 127.5]);
    expect(composite([1, 2, 3], 1, [255, 255, 255])).toEqual([1, 2, 3]);
    expect(composite([1, 2, 3], 0, [200, 100, 50])).toEqual([200, 100, 50]);
  });
});
