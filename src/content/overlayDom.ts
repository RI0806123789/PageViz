// オーバーレイの見た目: Shadow DOM の CSS・要素の組み立て・切り替えの動きの定義・ページのスクロール固定。
// overlay.ts から分けた（#51）。chrome.* にも状態にも触れないので、jsdom で単体テストできる（overlayDom.test.ts）。
// 配色はグレースケールだけ（src/ui/theme.test.ts が、このファイルの色リテラルを検査する）。
import { AI_NOTICE_TEXT, ARTIFACT_PALETTE, EASE_CURVE, TRUNCATED_NOTICE_TEXT } from "../shared/constants";
import { createElementIn, htmlStyleOf } from "./dom";

export const HOST_ID = "pageviz-root";
// ホストの inline style。ページの CSS で、隠したり、大きさを 0 にしたりできないよう、すべて !important にする。
export const HOST_STYLE =
  "all: initial !important; position: fixed !important; inset: 0 !important; width: 100vw !important; height: 100vh !important; z-index: 2147483647 !important; display: block !important; visibility: visible !important; opacity: 1 !important; pointer-events: auto !important;";

// 切り替えのアニメーション。
// 表示: 結果を上から下へ塗り替えるように見せる。結果の画面（iframe）を上端から下端へ向けて少しずつ
//       見せ（クリップ）、その縁に光る「筆」を走らせる。
// 解除: その逆。結果を下から上へ引き戻し、元のページが下から現れる。
// 緩急は「ぬるっと始まり、ぬるっと止まる」形にする（弾ませない）。
export const BRUSH_HEIGHT_PX = 96;
const HALF_BRUSH = BRUSH_HEIGHT_PX / 2;

export const SHADOW_STYLE = `
  :host { all: initial; }
  /* Top Layer に載せる層（topLayer.ts）。ホストではなく、closed の Shadow DOM の中の要素を popover にする（#106）。
     ホストはページの Light DOM にあるので、ホストを popover にすると、ページが beforetoggle を受け取り、preventDefault で
     進入を取り消せる。この層の beforetoggle・toggle は、Shadow DOM の外へ伝わらず、ページは hidePopover も呼べない。
     UA の popover の既定の見た目は、まとめて打ち消す。display: block にするので、閉じていても（載せられなくても）表示する。
     透明度・変形を持たせないこと（下の .sentinel と同じ理由）。 */
  .layer { all: initial; display: block; position: fixed; inset: 0; width: 100vw; height: 100vh; }
  /* 結果が届くまでは完全に隠し、元のページをそのまま見せる（白い画面を一瞬かぶせない）。 */
  .frame {
    position: fixed; inset: 0; width: 100vw; height: 100vh; border: 0; background: ${ARTIFACT_PALETTE.light.bg};
    clip-path: inset(0 0 100% 0);
  }
  /* 図解が背景を指定しない場合の地も、ダークモードでは暗くする（明るい地が透けない）。 */
  @media (prefers-color-scheme: dark) { .frame { background: ${ARTIFACT_PALETTE.dark.bg}; } }
  .brush {
    position: fixed; top: 0; left: 0; right: 0; height: ${BRUSH_HEIGHT_PX}px;
    pointer-events: none; opacity: 0; z-index: 1;
    /* 無彩色の「筆」: 中心に白い芯、その両側に灰色のにじみ */
    background: linear-gradient(to bottom,
      rgba(128, 128, 128, 0) 0%,
      rgba(128, 128, 128, 0.14) 36%,
      rgba(200, 200, 200, 0.55) 48.5%,
      rgba(255, 255, 255, 0.95) 50%,
      rgba(200, 200, 200, 0.42) 51.5%,
      rgba(128, 128, 128, 0.1) 70%,
      rgba(128, 128, 128, 0) 100%);
  }
  /* Shift+Tab で図解の先頭より前へ抜けないように受ける、見えない要素（focusTrap.ts。表示が終わるまでは hidden）。 */
  .focus-edge { position: fixed; top: 0; left: 0; width: 1px; height: 1px; opacity: 0; pointer-events: none; }
  .focus-edge[hidden] { display: none; }
  /* 図解が見えている間、AI の注意書きは常に戻すボタンの隣に置く。打ち切り通知を閉じても残る。 */
  .controls {
    position: fixed; top: 9px; right: 9px; z-index: 2; box-sizing: border-box; max-width: calc(100vw - 18px);
    display: flex; align-items: center; gap: 12px; padding: 4px 4px 4px 16px;
    border: 1px solid rgba(0, 0, 0, 0.16); border-radius: 24px; background: #fafafa; color: #171717;
    box-shadow: 0 2px 6px rgba(0, 0, 0, 0.12), 0 8px 24px rgba(0, 0, 0, 0.1);
  }
  .controls[hidden] { display: none !important; }
  .ai-notice {
    font: 500 12px/16px system-ui, -apple-system, "Segoe UI", "Hiragino Sans", "Yu Gothic UI", Meiryo, sans-serif;
    white-space: pre-line;
  }
  .close {
    flex: none;
    padding: 9px 16px; border: 1px solid rgba(255, 255, 255, 0.16); border-radius: 999px;
    background: #171717; color: #fafafa;
    font: 600 13px/1 system-ui, -apple-system, "Segoe UI", "Hiragino Sans", "Yu Gothic UI", Meiryo, sans-serif;
    letter-spacing: 0.01em;
    cursor: pointer;
    transition: background-color 0.16s ${EASE_CURVE};
  }
  /* 打ち切りの通知。結果（iframe）の外、オーバーレイの Shadow DOM の中にあるので、生成物は、隠したり書き換えたりできない。 */
  .notice {
    position: fixed; left: 50%; bottom: 16px; z-index: 2; transform: translateX(-50%);
    box-sizing: border-box; max-width: min(720px, calc(100vw - 32px));
    display: flex; align-items: center; gap: 12px; padding: 10px 12px 10px 16px;
    border: 1px solid rgba(0, 0, 0, 0.18); border-radius: 10px;
    background: rgba(250, 250, 250, 0.97); color: #0a0a0a;
    font: 500 13px/1.6 system-ui, -apple-system, "Segoe UI", "Hiragino Sans", "Yu Gothic UI", Meiryo, sans-serif;
    box-shadow: 0 2px 6px rgba(0, 0, 0, 0.16), 0 8px 24px rgba(0, 0, 0, 0.16);
  }
  .notice[hidden] { display: none !important; }
  .notice-close {
    flex: none; width: 28px; height: 28px; padding: 0; border: 0; border-radius: 50%;
    background: transparent; color: inherit; font: 600 16px/1 system-ui, sans-serif; cursor: pointer;
  }
  .notice-close:hover { background: rgba(128, 128, 128, 0.22); }
  .notice-close:focus-visible { outline: 2px solid currentColor; outline-offset: 1px; }
  @media (prefers-color-scheme: dark) {
    .notice { border-color: rgba(255, 255, 255, 0.2); background: rgba(23, 23, 23, 0.97); color: #fafafa; }
  }
  .close:hover { background: rgba(0, 0, 0, 0.94); }
  .close:focus-visible { outline: 2px solid #171717; outline-offset: 2px; }
  /* ダークモードでは、暗い地に溶けないよう、明るいボタンに反転する。 */
  @media (prefers-color-scheme: dark) {
    .controls { background: #171717; color: #fafafa; border-color: rgba(255, 255, 255, 0.2); }
    .close { background: rgba(250, 250, 250, 0.92); color: #0a0a0a; border-color: rgba(0, 0, 0, 0.12); }
    .close:hover { background: #ffffff; }
    .close:focus-visible { outline-color: #fafafa; }
  }
  /* 覆われていないかの見張り（topLayer.ts の keepOnTopLayer）。全画面・透明で、操作は、下の要素に通す。オーバーレイの中で、
     いちばん上に置く（自分の結果・ボタンに覆われると、ページの画面に覆われたのと区別できない）。透明度・変形を持たせないこと
     （IntersectionObserver v2 は、それらがあると、覆われていなくても「見えない」とする）。 */
  .sentinel { position: fixed; inset: 0; pointer-events: none; z-index: 3; }
`;

// ---------- 切り替えの動き ----------

// 結果の見えている範囲（上端から下端へ広がる）。reverse が true なら、下から上へ引き戻す向き。
export function wipeFrames(reverse: boolean): Keyframe[] {
  const frames: Keyframe[] = [{ clipPath: "inset(0 0 100% 0)" }, { clipPath: "inset(0 0 0 0)" }];
  return reverse ? frames.reverse() : frames;
}

// 筆の動き。中心が、結果の見えている端に重なるように動かす（同じ長さ・同じ緩急）。
export function brushFrames(reverse: boolean): Keyframe[] {
  const top = `translateY(-${HALF_BRUSH}px)`;
  const bottom = `translateY(calc(100vh - ${HALF_BRUSH}px))`;
  return [
    { transform: reverse ? bottom : top, opacity: 0, offset: 0 },
    { opacity: 1, offset: 0.08 },
    { opacity: 1, offset: 0.92 },
    { transform: reverse ? top : bottom, opacity: 0, offset: 1 },
  ];
}

// ---------- Shadow DOM のスタイル ----------

let cachedShadowSheet: CSSStyleSheet | null | undefined;

function getShadowStyleSheet(): CSSStyleSheet | null {
  if (cachedShadowSheet !== undefined) return cachedShadowSheet;
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(SHADOW_STYLE);
    cachedShadowSheet = sheet;
  } catch {
    cachedShadowSheet = null;
  }
  return cachedShadowSheet;
}

/** Shadow DOM にスタイルを当てる。constructable stylesheet が使えなければ、<style> 要素にする。 */
export function applyShadowStyle(shadow: ShadowRoot, doc: Document = document): void {
  const sheet = getShadowStyleSheet();
  if (sheet && "adoptedStyleSheets" in shadow) {
    try {
      shadow.adoptedStyleSheets = [sheet];
      return;
    } catch {
      // フォールバックへ進む
    }
  }
  const style = createElementIn(doc, "style");
  style.textContent = SHADOW_STYLE;
  shadow.append(style);
}

// ---------- 要素の組み立て ----------

export interface OverlayElements {
  /** ページの Light DOM に付ける、ホスト要素 */
  host: HTMLElement;
  /** ホストの closed な Shadow DOM（ページからは見えない。単体テストで中を調べるために返す） */
  shadow: ShadowRoot;
  /** Shadow DOM の中の、popover にして Top Layer に載せる層。下の要素は、すべてこの中に入る（topLayer.ts） */
  layer: HTMLElement;
  /** 結果を表示する iframe（殻 shell.html を読み込む） */
  frame: HTMLIFrameElement;
  /** iframe の手前の、見えないフォーカス可能な要素（focusTrap.ts） */
  edge: HTMLElement;
  /** 塗り替えの縁を走る「筆」 */
  brush: HTMLElement;
  /** AI 生成の注意書きと「元の表示に戻す」ボタンを一緒に表示する領域 */
  controls: HTMLElement;
  /** 「元の表示に戻す」ボタン（結果が届くまでは見えない） */
  closeButton: HTMLButtonElement;
  /** 打ち切りの通知（最初は隠れている） */
  notice: HTMLElement;
  /** 覆われていないかを見張る、全画面・透明の要素（topLayer.ts） */
  sentinel: HTMLElement;
}

/**
 * ホスト・closed の Shadow DOM・その中の要素を組み立てる（ページには、まだ付けない）。
 * 文書の組み込みは、ページが名前つきの要素で覆い隠せる（#46）ので、./dom の関数で、プロトタイプのものを使う。
 * iframe は、ホストがページに付くまで読み込まれない。viewerChannel.ts の connectViewer は、ホストを付ける前に呼ぶこと。
 *
 * frameSrc: iframe が読み込む URL（殻 shell.html と、接続のトークンのフラグメント）。
 * sandbox 属性は、スクリプトだけを許す（allow-same-origin・allow-popups・allow-forms・allow-top-navigation は、与えない）。
 * マニフェストの sandbox CSP と二重にしておくことで、viewer の中のページが、別の文書へ移動できたとしても、
 * 移動先も、同じ制限を受ける。referrerPolicy: ページの URL を、送らない。
 */
export function buildOverlayElements(doc: Document, frameSrc: string): OverlayElements {
  const host = createElementIn(doc, "div");
  host.id = HOST_ID;
  host.style.cssText = HOST_STYLE;
  const shadow = host.attachShadow({ mode: "closed" });
  applyShadowStyle(shadow, doc);

  const frame = createElementIn(doc, "iframe");
  frame.title = "PageViz の図解";
  frame.className = "frame";
  frame.setAttribute("sandbox", "allow-scripts");
  frame.referrerPolicy = "no-referrer";
  frame.src = frameSrc;

  const edge = createElementIn(doc, "div");
  edge.className = "focus-edge";
  edge.tabIndex = 0;
  edge.hidden = true;

  const brush = createElementIn(doc, "div");
  brush.className = "brush";

  const closeButton = createElementIn(doc, "button");
  closeButton.className = "close";
  closeButton.type = "button";
  closeButton.textContent = "元の表示に戻す";

  const aiNotice = createElementIn(doc, "span");
  aiNotice.className = "ai-notice";
  aiNotice.setAttribute("role", "note");
  aiNotice.textContent = AI_NOTICE_TEXT;
  const controls = createElementIn(doc, "div");
  controls.className = "controls";
  controls.lang = "ja";
  controls.hidden = true;
  controls.append(aiNotice, closeButton);

  // 打ち切りの通知（最初は隠す）。結果が打ち切られたときだけ、出す。
  const notice = createElementIn(doc, "div");
  notice.className = "notice";
  notice.setAttribute("role", "status");
  notice.hidden = true;
  const noticeText = createElementIn(doc, "span");
  noticeText.textContent = TRUNCATED_NOTICE_TEXT;
  const noticeClose = createElementIn(doc, "button");
  noticeClose.className = "notice-close";
  noticeClose.type = "button";
  noticeClose.setAttribute("aria-label", "通知を閉じる");
  noticeClose.textContent = "×";
  noticeClose.addEventListener("click", () => {
    notice.hidden = true;
  });
  notice.append(noticeText, noticeClose);

  // 覆われていないかの見張り（topLayer.ts。最前面に置く）
  const sentinel = createElementIn(doc, "div");
  sentinel.className = "sentinel";

  const layer = createElementIn(doc, "div");
  layer.className = "layer";
  layer.append(edge, frame, brush, notice, controls, sentinel);
  shadow.append(layer);
  return { host, shadow, layer, edge, frame, brush, controls, closeButton, notice, sentinel };
}

// ---------- ページのスクロール固定 ----------

export interface PreviousOverflow {
  x: { value: string; priority: string };
  y: { value: string; priority: string };
}

// <html style="overflow-x: hidden"> のように片軸だけ指定されていると、省略形（overflow）の値は空になる（CSSOM の仕様）。
// 省略形の値だけを覚えて戻すと、片軸の指定が消えるので、軸ごとに覚える。
function readDocumentOverflow(docStyle: CSSStyleDeclaration): PreviousOverflow {
  return {
    x: { value: docStyle.getPropertyValue("overflow-x"), priority: docStyle.getPropertyPriority("overflow-x") },
    y: { value: docStyle.getPropertyValue("overflow-y"), priority: docStyle.getPropertyPriority("overflow-y") },
  };
}

// form の名前付き要素による style の上書きを避ける（./dom の htmlStyleOf）。XML の汎用要素には style がない。
function rootStyle(root: Element): CSSStyleDeclaration | undefined {
  if (root instanceof HTMLElement) return htmlStyleOf(root);
  return root instanceof SVGElement ? root.style : undefined;
}

/** 結果の裏でページが動かないよう、<html> のスクロールを止める。元の指定（軸ごと）を返す。 */
export function lockDocumentScroll(root: Element): PreviousOverflow {
  const style = rootStyle(root);
  if (!style) return { x: { value: "", priority: "" }, y: { value: "", priority: "" } };
  const previous = readDocumentOverflow(style);
  style.setProperty("overflow", "hidden", "important");
  return previous;
}

/** lockDocumentScroll で止めたスクロールを、元の指定（軸ごと）に戻す。 */
export function restoreDocumentOverflow(root: Element, previous: PreviousOverflow): void {
  const docStyle = rootStyle(root);
  if (!docStyle) return;
  docStyle.removeProperty("overflow");
  if (previous.x.value) docStyle.setProperty("overflow-x", previous.x.value, previous.x.priority);
  if (previous.y.value) docStyle.setProperty("overflow-y", previous.y.value, previous.y.priority);
}
