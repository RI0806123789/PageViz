// 計算済みのスタイルの値の解釈（visibilityCss.ts。#269）。jsdom の CSS の実装が受け付けない値も確かめるため、
// 判定が読む値だけを持つ、作り物のスタイルを渡す（実際の文書での抽出は extract.test.ts）。
import { describe, expect, it } from "vitest";
import { clipsBackgroundToText, colorAlpha, hidesOwnText, hidesSubtree, isInvisible, opacityOf } from "./visibilityCss";

/** props（CSS のプロパティ名 → 値）だけを持つスタイル。キャメルケースのプロパティと getPropertyValue の、両方で読める。 */
function styleOf(props: Record<string, string>): CSSStyleDeclaration {
  const style: Record<string, unknown> = { opacity: "", fontSize: "", getPropertyValue: (name: string) => props[name] ?? "" };
  for (const [name, value] of Object.entries(props)) {
    style[name.replace(/-([a-z])/g, (_match, letter: string) => letter.toUpperCase())] = value;
  }
  return style as unknown as CSSStyleDeclaration;
}

describe("colorAlpha", () => {
  it.each([
    ["transparent", 0],
    ["color(srgb 0 0 0 / none)", 0],
    ["oklch(0.5 0.2 120 / none)", 0],
    ["rgba(0, 0, 0, 0)", 0],
    ["rgba(10, 20, 30, 0.5)", 0.5],
    ["rgb(0 0 0 / 0)", 0],
    ["rgb(0 0 0 / 40%)", 0.4],
    ["color(srgb 1 0 0 / 0.001)", 0.001],
    ["oklch(0.5 0.1 20)", 1],
    ["rgb(0, 0, 0)", 1],
    ["canvastext", 1],
    ["", 1],
  ])("%s → %s", (value, alpha) => {
    expect(colorAlpha(value)).toBeCloseTo(alpha);
  });
});

describe("opacityOf", () => {
  it.each<[Record<string, string>, number]>([
    [{}, 1],
    [{ opacity: "0.5" }, 0.5],
    [{ opacity: "読めない" }, 1],
    [{ opacity: "0.5", filter: "blur(1px) opacity(50%)" }, 0.25],
    [{ filter: "opacity(0)" }, 0],
    [{ filter: "opacity(3)" }, 1], // 1 を超える値は、1 とみなす
    [{ opacity: "0", display: "contents" }, 1], // 箱のない要素には、適用されない
  ])("%j → %s", (props, expected) => {
    expect(opacityOf(styleOf(props))).toBeCloseTo(expected);
  });
});

describe("hidesSubtree", () => {
  const div = document.createElement("div");

  it.each<[Record<string, string>, boolean]>([
    [{ display: "none" }, true],
    [{ display: "block", "content-visibility": "hidden" }, true],
    [{ display: "block" }, false],
    [{ display: "block", scale: "0" }, true],
    [{ display: "block", scale: "1 0%" }, true],
    [{ display: "block", transform: "matrix(0, 0, 0, 1, 0, 0)" }, true], // 横の倍率が 0
    [{ display: "block", transform: "matrix(0, 1, -1, 0, 0, 0)" }, false], // 90 度の回転（倍率は 1）
    [{ display: "block", transform: "matrix3d(1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1)" }, true], // 縦の倍率が 0
    [{ display: "contents", transform: "scale(0)" }, false],
  ])("%j → %s", (props, expected) => {
    expect(hidesSubtree(div, styleOf(props), 1)).toBe(expected);
  });

  it("opacity の積が 0.01 未満なら、隠れている", () => {
    expect(hidesSubtree(div, styleOf({ display: "block" }), 0.009)).toBe(true);
    expect(hidesSubtree(div, styleOf({ display: "block" }), 0.01)).toBe(false);
  });

  it("変形は、置換要素でないインラインの HTML 要素には、適用されない", () => {
    const style = styleOf({ display: "inline", transform: "scale(0)" });
    expect(hidesSubtree(document.createElement("span"), style, 1)).toBe(false);
    expect(hidesSubtree(document.createElement("img"), style, 1)).toBe(true);
  });
});

describe("hidesOwnText・isInvisible", () => {
  it.each<[Record<string, string>, boolean]>([
    [{ color: "rgb(0, 0, 0)" }, false],
    [{ color: "rgb(0, 0, 0)", visibility: "hidden" }, true],
    [{ color: "rgb(0, 0, 0)", visibility: "collapse" }, true],
    [{ color: "rgb(0, 0, 0)", "font-size": "0.5px" }, true],
    [{ color: "rgb(0, 0, 0)", "font-size": "1px" }, false],
    [{ color: "transparent" }, true],
    [{ color: "rgb(0, 0, 0)", "-webkit-text-fill-color": "transparent" }, true], // 塗りの色が、color より優先される
    [{ color: "transparent", "text-shadow": "rgb(0, 0, 0) 1px 1px 0px" }, false], // 影が見える
    [{ color: "transparent", "text-shadow": "rgba(0, 0, 0, 0) 1px 1px 0px" }, true],
    [{ color: "transparent", "-webkit-text-stroke-width": "1px", "-webkit-text-stroke-color": "rgb(0, 0, 0)" }, false], // 縁取りが見える
    [{ color: "transparent", "-webkit-text-stroke-width": "0px", "-webkit-text-stroke-color": "rgb(0, 0, 0)" }, true],
  ])("%j → %s", (props, expected) => {
    expect(hidesOwnText(styleOf(props))).toBe(expected);
  });

  it("背景を文字の形に切り抜いていれば、透明な文字でも、見えるとみなす（極小・非表示の文字は、別）", () => {
    expect(hidesOwnText(styleOf({ color: "transparent" }), true)).toBe(false);
    expect(hidesOwnText(styleOf({ color: "transparent", visibility: "hidden" }), true)).toBe(true);
  });

  it("isInvisible は、visibility だけを見る", () => {
    expect(isInvisible(styleOf({ visibility: "hidden" }))).toBe(true);
    expect(isInvisible(styleOf({ visibility: "visible", color: "transparent" }))).toBe(false);
  });
});

describe("clipsBackgroundToText", () => {
  it.each<[Record<string, string>, boolean]>([
    [{ "background-clip": "text", "background-image": "linear-gradient(red, blue)" }, true],
    [{ "-webkit-background-clip": "text", "background-color": "rgb(255, 0, 0)" }, true],
    [{ "background-clip": "text", "background-image": "none", "background-color": "rgba(0, 0, 0, 0)" }, false], // 見える背景がない
    [{ "background-clip": "border-box", "background-image": "linear-gradient(red, blue)" }, false],
  ])("%j → %s", (props, expected) => {
    expect(clipsBackgroundToText(styleOf(props))).toBe(expected);
  });
});
