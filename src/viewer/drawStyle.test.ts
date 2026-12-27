import { describe, expect, it } from "vitest";
import { STYLE } from "./drawStyle";

// 印刷では、まだ描き始めていない図表（画面の外のもの）も、隠さずに完成形で出す。
describe("描画の CSS", () => {
  it("隠す・動かす規則は、すべて印刷以外の媒体だけに効く", () => {
    const style = document.createElement("style");
    style.textContent = STYLE;
    document.head.append(style);
    const rules = [...(style.sheet?.cssRules ?? [])];

    const topLevel = rules.filter((rule) => rule instanceof CSSStyleRule).map((rule) => (rule as CSSStyleRule).selectorText);
    const screenOnly = rules.filter((rule): rule is CSSMediaRule => rule instanceof CSSMediaRule && rule.media.mediaText === "not print");

    expect(topLevel.some((selector) => selector.includes(".pv-"))).toBe(false);
    expect(screenOnly).toHaveLength(1);
    const hidden = [...screenOnly[0]!.cssRules].map((rule) => (rule as CSSStyleRule).selectorText ?? "");
    expect(hidden.some((selector) => selector.includes("html.pv-armed .pv-draw"))).toBe(true);
    style.remove();
  });

  it("網点の面は、点の大きさを 0 からふくらませ、描画前は隠す（#206）", () => {
    expect(STYLE).toContain("@keyframes pv-swell { from { --viz-r: 0px; } }");
    expect(STYLE).toContain("html.pv-armed .pv-swell:not(.pv-on),");
  });

  it("網点の矢印は、描き終わりに変形が変わるようにする（Chromium が、マスクの範囲に矢じりを入れ直すように。#206）", () => {
    expect(STYLE).toMatch(/\.viz-arrow\.pv-on\.pv-draw \{ translate: 0 0\.01px; \}/);
  });
});
