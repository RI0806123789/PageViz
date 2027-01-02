// オーバーレイの見た目の部品（overlayDom.ts）。要素の組み立て・動きの定義・スクロール固定を確かめる。
// 実際の描画（画素・アニメーションの時刻）は、E2E（e2e/animation.mjs など）が確かめる。
import { afterEach, describe, expect, it } from "vitest";
import { AI_NOTICE_TEXT, ARTIFACT_PALETTE, TRUNCATED_NOTICE_TEXT } from "../shared/constants";
import {
  BRUSH_HEIGHT_PX,
  HOST_ID,
  HOST_STYLE,
  SHADOW_STYLE,
  applyShadowStyle,
  brushFrames,
  buildOverlayElements,
  lockDocumentScroll,
  restoreDocumentOverflow,
  wipeFrames,
} from "./overlayDom";

describe("wipeFrames（結果の見えている範囲）", () => {
  it("表示は、上端から下端へ広がる", () => {
    const frames = wipeFrames(false);
    expect(frames[0]).toEqual({ clipPath: "inset(0 0 100% 0)" }); // 全部隠れている
    expect(frames.at(-1)).toEqual({ clipPath: "inset(0 0 0 0)" }); // 全部見えている
  });

  it("解除は、向きが逆（下から上へ引き戻す）", () => {
    expect(wipeFrames(true)).toEqual([...wipeFrames(false)].reverse());
  });

  it("呼ぶたびに新しい配列を返す（呼び出し側が並べ替えても、次に影響しない）", () => {
    const first = wipeFrames(true);
    first.reverse();
    expect(wipeFrames(true)).toEqual([...wipeFrames(false)].reverse());
    expect(wipeFrames(false)[0]).toEqual({ clipPath: "inset(0 0 100% 0)" });
  });
});

describe("brushFrames（筆の動き）", () => {
  const half = BRUSH_HEIGHT_PX / 2;

  it("表示は、上端から始まり、下端で終わる。両端では見えない", () => {
    const frames = brushFrames(false);
    expect(frames[0]).toMatchObject({ transform: `translateY(-${half}px)`, opacity: 0, offset: 0 });
    expect(frames.at(-1)).toMatchObject({ transform: `translateY(calc(100vh - ${half}px))`, opacity: 0, offset: 1 });
  });

  it("解除は、始まりと終わりの位置が、入れ替わる", () => {
    const frames = brushFrames(true);
    expect(frames[0]).toMatchObject({ transform: `translateY(calc(100vh - ${half}px))`, offset: 0 });
    expect(frames.at(-1)).toMatchObject({ transform: `translateY(-${half}px)`, offset: 1 });
  });

  it("途中では、見える（フェードイン・フェードアウトは、端の 8% だけ）", () => {
    const frames = brushFrames(false);
    expect(frames.map((frame) => frame.offset)).toEqual([0, 0.08, 0.92, 1]);
    expect(frames[1]?.opacity).toBe(1);
    expect(frames[2]?.opacity).toBe(1);
  });
});

describe("スタイルの定義", () => {
  it("ホストの inline style は、ページの CSS で上書きされないよう、すべて !important", () => {
    const declarations = HOST_STYLE.split(";")
      .map((part) => part.trim())
      .filter((part) => part !== "");
    expect(declarations.length).toBeGreaterThan(5);
    for (const declaration of declarations) expect(declaration).toMatch(/!important$/);
    // ページの CSS の指定を、まとめて打ち消す
    expect(HOST_STYLE).toContain("all: initial !important");
  });

  it("層（.layer）は、UA の popover の既定の見た目を打ち消して全画面にする。閉じていても表示する（#106）", () => {
    const rule = /\.layer\s*\{([^}]*)\}/.exec(SHADOW_STYLE)?.[1] ?? "";
    // UA の既定（width: fit-content・枠線・地の色・閉じている間の display: none）を打ち消す
    expect(rule).toMatch(/all:\s*initial;\s*display:\s*block;/);
    expect(rule).toContain("position: fixed");
    expect(rule).toContain("width: 100vw");
    expect(rule).toContain("height: 100vh");
    // 見張り（IntersectionObserver v2）の判定のため、透明度・変形を持たない
    expect(rule).not.toMatch(/opacity|transform|filter/);
  });

  it("結果の地は、ライト・ダークとも、図解のパレットの背景（明るい地が透けない）", () => {
    expect(SHADOW_STYLE).toContain(ARTIFACT_PALETTE.light.bg);
    expect(SHADOW_STYLE).toContain(ARTIFACT_PALETTE.dark.bg);
  });

  it("結果が届くまでは、完全に隠す", () => {
    expect(SHADOW_STYLE).toMatch(/\.frame\s*\{[^}]*clip-path:\s*inset\(0 0 100% 0\)/);
  });

  it("見張り（.sentinel）は、操作を通し、透明度・変形を持たない（IntersectionObserver v2 の判定のため）", () => {
    const rule = /\.sentinel\s*\{([^}]*)\}/.exec(SHADOW_STYLE)?.[1] ?? "";
    expect(rule).toContain("pointer-events: none");
    expect(rule).not.toMatch(/opacity|transform|filter/);
  });
});

describe("buildOverlayElements", () => {
  const src = "chrome-extension://abc/shell.html#token";

  it("ホストと closed の Shadow DOM を作る（ページには、まだ付けない）", () => {
    const { host, shadow } = buildOverlayElements(document, src);
    expect(host.id).toBe(HOST_ID);
    expect(host.isConnected).toBe(false);
    expect(shadow.host).toBe(host);
    expect(shadow.mode).toBe("closed");
    expect(host.shadowRoot).toBeNull(); // closed なので、ページからは見えない
  });

  it("Shadow DOM の中の層（popover にする要素）に、結果・筆・通知・ボタン・見張りが、この順で入る（見張りが最前面）", () => {
    const { shadow, layer } = buildOverlayElements(document, src);
    const children = Array.from(shadow.children).filter((child) => child.tagName !== "STYLE");
    expect(children).toEqual([layer]);
    expect(Array.from(layer.children, (child) => child.className)).toEqual(["focus-edge", "frame", "brush", "notice", "controls", "sentinel"]);
  });

  it("結果の iframe は、スクリプトだけを許し、ページの URL を送らず、殻を読み込む", () => {
    const { frame } = buildOverlayElements(document, src);
    expect(frame.title).toBe("PageViz の図解");
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
    expect(frame.referrerPolicy).toBe("no-referrer");
    expect(frame.getAttribute("src")).toBe(src);
  });

  it("AI の注意書きと閉じるボタンは、生成物の外で結果の到着を待つ（#288）", () => {
    const { controls, closeButton, shadow } = buildOverlayElements(document, src);
    expect(controls.hidden).toBe(true);
    expect(controls.getRootNode()).toBe(shadow);
    expect(AI_NOTICE_TEXT).toMatch(/AI.*生成.*誤り/s);
    expect(controls.querySelector('[role="note"]')?.textContent).toBe(AI_NOTICE_TEXT);
    expect(controls.contains(closeButton)).toBe(true);
    expect(closeButton.type).toBe("button");
    expect(closeButton.textContent).toBe("元の表示に戻す");
  });

  it("打ち切りの通知は、最初は隠れていて、×で閉じられる", () => {
    const { notice } = buildOverlayElements(document, src);
    expect(notice.hidden).toBe(true);
    expect(notice.getAttribute("role")).toBe("status");
    expect(notice.textContent).toContain(TRUNCATED_NOTICE_TEXT);

    notice.hidden = false;
    const close = notice.querySelector<HTMLButtonElement>(".notice-close");
    expect(close?.getAttribute("aria-label")).toBe("通知を閉じる");
    close?.click();
    expect(notice.hidden).toBe(true);
  });

  it("スタイルが当たる（constructable stylesheet、なければ <style> 要素）", () => {
    const { shadow } = buildOverlayElements(document, src);
    const adopted = "adoptedStyleSheets" in shadow ? shadow.adoptedStyleSheets : [];
    const style = shadow.querySelector("style");
    expect(adopted.length > 0 || style?.textContent === SHADOW_STYLE).toBe(true);
  });

  it("呼ぶたびに、別の要素を作る", () => {
    const a = buildOverlayElements(document, src);
    const b = buildOverlayElements(document, src);
    expect(a.host).not.toBe(b.host);
    expect(a.frame).not.toBe(b.frame);
  });
});

describe("applyShadowStyle", () => {
  it("同じ Shadow DOM に当てても、例外にならない", () => {
    const host = document.createElement("div");
    const shadow = host.attachShadow({ mode: "open" });
    applyShadowStyle(shadow);
    expect(() => applyShadowStyle(shadow)).not.toThrow();
  });
});

describe("ページのスクロール固定", () => {
  const root = document.documentElement;

  afterEach(() => {
    root.removeAttribute("style");
  });

  it("固定すると overflow: hidden が !important で付き、戻すと、何もない状態に戻る", () => {
    const previous = lockDocumentScroll(root);
    expect(root.style.getPropertyValue("overflow")).toBe("hidden");
    expect(root.style.getPropertyPriority("overflow")).toBe("important");

    restoreDocumentOverflow(root, previous);
    expect(root.style.getPropertyValue("overflow")).toBe("");
    expect(root.style.getPropertyValue("overflow-x")).toBe("");
    expect(root.style.getPropertyValue("overflow-y")).toBe("");
  });

  it("元のページが指定していた値は、軸ごとに覚えて、戻す（片軸だけの指定でも、失われない。#50）", () => {
    root.style.setProperty("overflow-x", "hidden");
    root.style.setProperty("overflow-y", "scroll", "important");

    const previous = lockDocumentScroll(root);
    expect(previous.x).toEqual({ value: "hidden", priority: "" });
    expect(previous.y).toEqual({ value: "scroll", priority: "important" });

    restoreDocumentOverflow(root, previous);
    expect(root.style.getPropertyValue("overflow-x")).toBe("hidden");
    expect(root.style.getPropertyValue("overflow-y")).toBe("scroll");
    expect(root.style.getPropertyPriority("overflow-y")).toBe("important");
  });

  it("元の指定がない軸は、戻した後も、指定されない", () => {
    root.style.setProperty("overflow-x", "auto");
    const previous = lockDocumentScroll(root);
    restoreDocumentOverflow(root, previous);
    expect(root.style.getPropertyValue("overflow-x")).toBe("auto");
    expect(root.style.getPropertyValue("overflow-y")).toBe("");
  });
});

it("XML でも HTML のホストと iframe を作り、style がないルートを扱える", () => {
  const xml = new DOMParser().parseFromString("<root/>", "application/xml");
  const { host, frame } = buildOverlayElements(xml, "about:blank");
  expect(host).toBeInstanceOf(HTMLDivElement);
  expect(frame).toBeInstanceOf(HTMLIFrameElement);
  const root = xml.documentElement;
  restoreDocumentOverflow(root, lockDocumentScroll(root));
});
