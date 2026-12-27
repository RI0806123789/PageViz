import { afterEach, describe, expect, it, vi } from "vitest";
import { docView } from "./dom";
import { extractPage } from "./extract";
import { cleanClone } from "./visibility";

describe("#212: 変形や文字の装飾を含む本文の可視性", () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  const clip = "color: transparent; background-clip: text; background-image:";
  const shadow = "color: transparent; text-shadow:";
  const ink = "rgb(0, 0, 0)";

  it("回転の丸め誤差があっても1pxの文字を残す", () => {
    document.body.innerHTML = `<p style="rotate: 2deg; font-size: 1px">本文</p>
      <p style="rotate: 2deg; font-size: 0.999px">極小</p>`;
    expect(extractPage(document).text).toBe("本文");
  });

  it("斜めに回転した画像と文字も最も縮んだ方向で判定する", () => {
    document.body.innerHTML = `本文
      <div style="scale: 0.05 1"><p style="rotate: 45deg; font-size: 16px">極小文字</p></div>
      <div style="scale: 0.0000008 1"><img style="rotate: 45deg" alt="極小画像"></div>`;
    expect(extractPage(document).text).toBe("本文");
  });

  it("極小の画像だけ代替テキストを除き、逆変形で戻した画像を残す", () => {
    document.body.innerHTML = `本文<div style="transform: scale(0.0000001)">
      <img alt="極小"><img alt="等倍" style="transform: scale(10000000)">
    </div>`;
    const { text } = extractPage(document);
    expect(text).not.toContain("極小");
    expect(text).toContain("等倍");
  });

  it("個別の回転後に親の縮小軸と一致する拡大だけを相殺する", () => {
    document.body.innerHTML = `<div style="scale: 0.01 1">
      <p style="rotate: 90deg; scale: 100 1">極小</p>
      <p style="rotate: 90deg; scale: 1 100">本文</p>
    </div>`;
    expect(extractPage(document).text).toBe("本文");
  });

  it.each([
    ["scale: 0.01 1", "scale: 100 1"],
    ["transform: matrix(0.01,0,0,1,0,0)", "transform: matrix(100,0,0,1,0,0)"],
    ["transform: scaleX(0.01)", "transform: scaleX(100)"],
  ])("親の %s が子で相殺された本文を残す", (parent, child) => {
    document.body.innerHTML = `<div style="${parent}">極小<p style="${child}">本文</p></div>`;
    expect(extractPage(document).text).toBe("本文");
    expect(cleanClone(document.querySelector("p")!)?.textContent).toBe("本文");
  });

  it.each([
    "transform: matrix(1, 1, 1, 1, 0, 0)",
    "transform: scale(0.001)",
    "scale: 0.001",
    "zoom: 0.001",
    clip + "linear-gradient(transparent, transparent)",
    clip + "radial-gradient(transparent, rgba(0, 0, 0, 0.001)), linear-gradient(transparent, transparent)",
    shadow + "0 0 99999px " + ink,
    shadow + "999999px 0 0 " + ink,
    shadow + ink + " 0 -999999px, transparent 1px 1px",
  ])("%s で見えない文字を除く", (css) => {
    document.body.innerHTML = `<p style="${css}">非表示</p><p>本文</p>`;
    expect(extractPage(document).text).toBe("本文");
  });

  it("計算済みの zoom が 0 なら子孫ごと除く", () => {
    // jsdom は指定値 0 を計算済みの値 1 に直すため、0 が返る場合を直接確かめる。
    document.body.innerHTML = "<main><p>本文</p></main>";
    const root = document.querySelector("main")!;
    const view = docView(document)!;
    const computed = view.getComputedStyle.bind(view);
    const spy = vi.spyOn(view, "getComputedStyle").mockImplementation((el) => {
      const style = computed(el);
      if (el === root) Object.defineProperty(style, "zoom", { value: "0" });
      return style;
    });
    try {
      expect(cleanClone(root)).toBeNull();
    } finally {
      spy.mockRestore();
    }
  });

  it("入れ子の縮小を掛け合わせ、別の枝には引き継がない", () => {
    document.body.innerHTML = `<div style="transform: scale(0.2)"><p style="scale: 0.2">非表示</p></div><p>本文</p>`;
    expect(extractPage(document).text).toBe("本文");
  });

  it("本文の祖先から子孫までの倍率を掛け合わせ、実効サイズが 1px 以上の文字を残す", () => {
    document.body.innerHTML = `<div style="zoom: 50%"><main style="scale: 0.5">
      <p style="transform: scale(0.25); font-size: 15px">非表示<span style="font-size: 16px">本文</span></p>
    </main></div>`;
    expect(cleanClone(document.querySelector("main")!)?.textContent?.trim()).toBe("本文");
  });

  it.each([
    "transform: matrix(0, 1, -1, 0, 0, 0)",
    "transform: scale(-0.5)",
    clip + "linear-gradient(90deg, transparent, blue)",
    shadow + "0 0 99999px " + ink + ", " + ink + " 1px 1px 2px",
  ])("%s で見える見出しを残す", (css) => {
    document.body.innerHTML = `<h2 style="${css}">見出し</h2><p>本文</p>`;
    expect(extractPage(document).text).toContain("見出し");
  });
});
