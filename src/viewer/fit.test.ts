import { describe, expect, it } from "vitest";
import { SCREEN_CLASS, SCREEN_MIN_SCALE } from "../shared/constants";
import { fitScale, fitScreen, screenMainOf, screenStyles } from "./fit";

// 倍率 s のときの見た目の高さ。縮めると幅が広がって並べ直されるので、中身の高さも少し縮む、という模型。
const shrinking = (contentHeight: number) => (s: number) => contentHeight * s * (0.8 + 0.2 * s);

describe("fitScale（画面に収まる倍率）", () => {
  it("収まっていれば、縮めない（1）", () => {
    expect(fitScale(() => 790, 800)).toBe(1);
    expect(fitScale(() => 800.4, 800)).toBe(1); // 小数の丸めの誤差は、収まっているとみなす
  });

  it("はみ出していれば、収まる倍率まで縮める（収まり、かつ、縮めすぎない）", () => {
    const heightAt = shrinking(950);
    const scale = fitScale(heightAt, 800);
    expect(scale).toBeLessThan(1);
    expect(scale).toBeGreaterThanOrEqual(SCREEN_MIN_SCALE);
    expect(heightAt(scale)).toBeLessThanOrEqual(800.5);
    expect(heightAt(scale + 0.01)).toBeGreaterThan(800 - 8); // 二分探索の誤差（約 0.004）の範囲で、最大に近い
  });

  it("下限でも収まらなければ、下限で止める（内容は切らず、残りはスクロール）", () => {
    expect(fitScale(() => 5000, 800)).toBe(SCREEN_MIN_SCALE);
    expect(fitScale(() => 5000, 800, 0.5)).toBe(0.5);
  });

  it("画面の高さが読めない（0）ときは、縮めない", () => {
    expect(fitScale(() => 950, 0)).toBe(1);
  });
});

describe("screenStyles（main のインラインのスタイル）", () => {
  it("倍率 1 でも、最小の高さを、比べる基準と同じ画面の高さ（px）にする（#93）", () => {
    expect(screenStyles(1, 785)).toEqual({ "min-height": "785px" });
  });

  it("縮めるときは、幅と最小の高さを 1/倍率 に広げて、左上を起点に縮める（見た目は画面いっぱいのまま）", () => {
    expect(screenStyles(0.8, 800)).toEqual({
      transform: "scale(0.8)",
      "transform-origin": "0 0",
      width: "125%",
      "min-height": "1000px",
    });
  });

  it("画面の高さが読めない（0）ときは、最小の高さを当てない（部品集の 100vh のまま）", () => {
    expect(screenStyles(1, 0)).toEqual({});
    expect(screenStyles(0.8, 0)).toEqual({ transform: "scale(0.8)", "transform-origin": "0 0", width: "125%" });
  });
});

// 横のスクロールバーがある画面の模型（#93）。Chrome の vh はスクロールバーの分を引かないが、
// 比べる基準の clientHeight は引く。main の見た目の高さ = 倍率 × max(中身, 最小の高さ)。
describe("横のスクロールバーがあるとき（#93）", () => {
  const VH = 800; // 100vh
  const CLIENT = 785; // 横のスクロールバー（15px）を除いた高さ
  const minHeightPx = (styles: Record<string, string>): number => {
    const value = styles["min-height"];
    if (value === undefined) return VH; // 部品集の min-height:100vh
    if (value.endsWith("vh")) return (Number.parseFloat(value) / 100) * VH;
    return Number.parseFloat(value);
  };
  const heightAt = (content: number) => (s: number) => s * Math.max(content, minHeightPx(screenStyles(s, CLIENT)));

  it("中身が収まっていれば、縮めない", () => {
    expect(fitScale(heightAt(600), CLIENT)).toBe(1);
  });

  it("中身が少しはみ出すだけなら、下限まで縮めない", () => {
    const scale = fitScale(heightAt(900), CLIENT);
    expect(scale).toBeGreaterThan(SCREEN_MIN_SCALE);
    expect(heightAt(900)(scale)).toBeLessThanOrEqual(CLIENT + 0.5);
  });
});

describe("fitScreen（文書への適用）", () => {
  it("1 画面の図解（body 直下の main.viz-screen）だけを対象にする", () => {
    document.body.innerHTML = `<main><section><h1>従来</h1></section></main>`;
    expect(screenMainOf(document)).toBeNull();
    expect(fitScreen(document)).toBe(1); // 対象がなければ、何もしない

    document.body.innerHTML = `<main class="${SCREEN_CLASS}"><section><h1>1 画面</h1></section></main>`;
    expect(screenMainOf(document)?.tagName).toBe("MAIN");
  });

  it("収まっていれば（jsdom は高さ 0）、main にスタイルを付けない", () => {
    document.body.innerHTML = `<main class="${SCREEN_CLASS}" style="transform:scale(0.5)"><section></section></main>`;
    fitScreen(document);
    const main = screenMainOf(document) as HTMLElement;
    expect(main.style.transform).toBe("");
    expect(main.style.width).toBe("");
  });
});
