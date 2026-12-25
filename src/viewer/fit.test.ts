import { afterEach, describe, expect, it, vi } from "vitest";
import { SCREEN_CLASS, SCREEN_MIN_SCALE } from "../shared/constants";
import { fitScale, fitScreen, screenMainOf, screenStyles } from "./fit";

// jsdom は配置をしない（高さ 0）ため、fitScreen の縮小・復帰テストで画面の高さと main の視覚高さを差し替える。
const layoutMock = vi.hoisted(() => ({
  viewportHeight: null as number | null,
  heightOf: null as ((el: Element) => number) | null,
}));
vi.mock("./natives", async (importOriginal) => {
  const original = await importOriginal<typeof import("./natives")>();
  return {
    ...original,
    clientHeightOf: (el: Element) =>
      el === document.documentElement && layoutMock.viewportHeight !== null
        ? layoutMock.viewportHeight
        : original.clientHeightOf(el),
    rectOf: (el: Element) =>
      layoutMock.heightOf ? ({ height: layoutMock.heightOf(el) } as DOMRect) : original.rectOf(el),
  };
});

afterEach(() => {
  layoutMock.viewportHeight = null;
  layoutMock.heightOf = null;
});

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

  it("縮めるときは、通常フローから外し、幅と最小の高さを 1/倍率 に広げて、左上を起点に縮める（#108）", () => {
    expect(screenStyles(0.8, 800)).toEqual({
      position: "absolute",
      top: "0",
      left: "0",
      transform: "scale(0.8)",
      "transform-origin": "0 0",
      width: "125%",
      "min-height": "1000px",
    });
  });

  it("画面の高さが読めない（0）ときは、最小の高さを当てない（部品集の 100vh のまま）", () => {
    expect(screenStyles(1, 0)).toEqual({});
    expect(screenStyles(0.8, 0)).toEqual({
      position: "absolute",
      top: "0",
      left: "0",
      transform: "scale(0.8)",
      "transform-origin": "0 0",
      width: "125%",
    });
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

  it("収まっていれば（jsdom は高さ 0）、main に縮小用のスタイルを残さない", () => {
    document.body.innerHTML = `<main class="${SCREEN_CLASS}" style="position:absolute;top:0;left:0;transform:scale(0.5);transform-origin:0 0;width:200%"><section></section></main>`;
    fitScreen(document);
    const main = screenMainOf(document) as HTMLElement;
    expect(main.style.position).toBe("");
    expect(main.style.top).toBe("");
    expect(main.style.left).toBe("");
    expect(main.style.transform).toBe("");
    expect(main.style.transformOrigin).toBe("");
    expect(main.style.width).toBe("");
  });

  it.each([-15, 15])("横スクロールバーによる高さの変化 %i px を反映する", (delta) => {
    document.body.innerHTML = `<main class="${SCREEN_CLASS}"></main>`;
    layoutMock.viewportHeight = 650;
    layoutMock.heightOf = (el) => {
      const scale = Number((el as HTMLElement).style.transform.slice(6, -1)) || 1;
      layoutMock.viewportHeight = scale < 1 ? 650 + delta : 650;
      return 711 * scale;
    };
    const scale = fitScreen(document);
    expect(scale).toBe(fitScale((s) => 711 * s, 650 + delta));
    const main = screenMainOf(document) as HTMLElement;
    expect(parseFloat(main.style.minHeight) * scale).toBeCloseTo(650 + delta);
  });

  it("縮小が発動すると絶対配置と拡大・縮小スタイルを当て、画面が広がって倍率 1 に戻ると外す（#108）", () => {
    document.body.innerHTML = `<main class="${SCREEN_CLASS}"><section><h1>1 画面</h1></section></main>`;
    const main = screenMainOf(document) as HTMLElement;
    const contentHeight = 711;
    // 倍率に応じた見た目の高さ = 倍率 × max(中身, min-height)
    layoutMock.heightOf = (el) => {
      const style = (el as HTMLElement).style;
      const matched = /scale\(([\d.]+)\)/.exec(style.transform);
      const scale = matched ? Number(matched[1]) : 1;
      const minHeight = Number.parseFloat(style.minHeight) || 0;
      return scale * Math.max(contentHeight, minHeight);
    };

    // 1280×650 相当: 中身 711px が収まらず、縮小が発動する
    layoutMock.viewportHeight = 650;
    const shrunk = fitScreen(document);
    expect(shrunk).toBeLessThan(1);
    expect(shrunk).toBeGreaterThanOrEqual(SCREEN_MIN_SCALE);
    expect(main.style.position).toBe("absolute");
    expect(main.style.top).toBe("0px");
    expect(main.style.left).toBe("0px");
    const appliedScale = /scale\(([\d.]+)\)/.exec(main.style.transform);
    expect(appliedScale).not.toBeNull();
    expect(Number(appliedScale?.[1])).toBeCloseTo(shrunk, 4);
    expect(main.style.transformOrigin).toBe("0px 0px");
    expect(Number.parseFloat(main.style.width)).toBeCloseTo(100 / shrunk, 2);
    expect(Number.parseFloat(main.style.minHeight)).toBeCloseTo(650 / shrunk, 2);

    // 1280×800 相当に広がると倍率 1 に復帰し、position・top・left・transform・width がすべて外れる
    layoutMock.viewportHeight = 800;
    const restored = fitScreen(document);
    expect(restored).toBe(1);
    expect(main.style.position).toBe("");
    expect(main.style.top).toBe("");
    expect(main.style.left).toBe("");
    expect(main.style.transform).toBe("");
    expect(main.style.transformOrigin).toBe("");
    expect(main.style.width).toBe("");
    expect(main.style.minHeight).toBe("800px");
  });

  it("下限でも収まらない場合は下限倍率で絶対配置を保つ（#108）", () => {
    document.body.innerHTML = `<main class="${SCREEN_CLASS}"><section><h1>背の高い 1 画面</h1></section></main>`;
    const main = screenMainOf(document) as HTMLElement;
    layoutMock.viewportHeight = 650;
    layoutMock.heightOf = (el) => {
      const matched = /scale\(([\d.]+)\)/.exec((el as HTMLElement).style.transform);
      const scale = matched ? Number(matched[1]) : 1;
      return scale * 1600;
    };

    expect(fitScreen(document)).toBe(SCREEN_MIN_SCALE);
    expect(main.style.position).toBe("absolute");
    expect(main.style.top).toBe("0px");
    expect(main.style.left).toBe("0px");
    expect(main.style.transform).toBe(`scale(${SCREEN_MIN_SCALE})`);
  });
});
