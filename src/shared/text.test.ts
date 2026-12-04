import { describe, expect, it } from "vitest";
import { sliceSafe } from "./text";

describe("sliceSafe", () => {
  it("通常は、先頭から end 文字まで", () => {
    expect(sliceSafe("abcdef", 3)).toBe("abc");
  });

  it("end が 0 以下なら空、長さ以上なら、そのまま", () => {
    expect(sliceSafe("abc", 0)).toBe("");
    expect(sliceSafe("abc", -5)).toBe("");
    expect(sliceSafe("abc", 3)).toBe("abc");
    expect(sliceSafe("abc", 99)).toBe("abc");
  });

  it("切り口がサロゲートペアの途中（上位サロゲートの直後）なら、その 1 文字手前で切る", () => {
    const text = "ab😀cd"; // 😀 は 2 コード単位（インデックス 2・3）
    expect(sliceSafe(text, 3)).toBe("ab");
    expect(sliceSafe(text, 4)).toBe("ab😀");
    expect(sliceSafe(text, 3)).not.toMatch(/[\ud800-\udbff]$/);
  });

  it("先頭がサロゲートペアで end が 1 のとき、空になる（壊れた文字を出さない）", () => {
    expect(sliceSafe("😀", 1)).toBe("");
  });
});
