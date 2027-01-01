import { describe, expect, it } from "vitest";
import { ELLIPSIS, clipWithEllipsis, sliceSafe } from "./text";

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

describe("clipWithEllipsis（#121）", () => {
  it("max 文字以内なら、そのまま", () => {
    expect(clipWithEllipsis("abc", 3)).toBe("abc");
    expect(clipWithEllipsis("", 3)).toBe("");
  });

  it.each([
    ["", 0, ""],
    ["abc", 0, ""],
    ["", 1, ""],
    ["a", 1, "a"],
    ["abc", 1, ELLIPSIS],
  ])("上限が 0・1 でも、印を含めて上限以内に収める（%j, %i）（#296）", (text, max, expected) => {
    expect(clipWithEllipsis(text, max)).toBe(expected);
  });

  it("超えたら、印を含めて max 文字以内に切り、末尾に印を付ける", () => {
    const clipped = clipWithEllipsis("abcdef", 4);
    expect(clipped).toBe(`abc${ELLIPSIS}`);
    expect(clipped.length).toBe(4);
  });

  it("切り口がサロゲートペアの途中なら、その手前で切る（壊れた文字を出さない）", () => {
    const clipped = clipWithEllipsis("ab😀cd", 4); // 印を除いて 3 文字 → 😀 の途中
    expect(clipped).toBe(`ab${ELLIPSIS}`);
    expect(clipped).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])/);
  });
});
