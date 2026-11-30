// アーティファクトの上書き表示。
// 元のページには一切手を加えず、全画面のオーバーレイを重ねる。
// 解除はオーバーレイを取り除くだけなので、元の表示は必ず復元できる。
// AI が生成した HTML/JS は、拡張機能のサンドボックスページ（viewer.html）の中で
// 実行する。viewer はページとも拡張機能 API とも切り離され、ネットワークも使えない。
//
// viewer との接続は、使い捨てのトークン（iframe の URL のフラグメント）と MessageChannel で行う。
// ホストページは、closed Shadow DOM の中の iframe の URL を読めず、ポートも見えないので、
// window.postMessage で割り込んだり、やりとりを覗いたりできない（手順と理由は shared/messages.ts）。
import { ARTIFACT_PALETTE, CONCEAL_MS, EASE_CURVE, REVEAL_MS, TRUNCATED_NOTICE_TEXT } from "../shared/constants";
import {
  VIEWER_INIT,
  VIEWER_PLAY,
  VIEWER_RENDER,
  VIEWER_STREAM_CHUNK,
  VIEWER_STREAM_END,
  VIEWER_STREAM_START,
  type ViewerInitMessage,
  type ViewerMessage,
  isViewerReady,
  parseViewerOpenLink,
} from "../shared/messages";
import { addListener, createElementIn, docRoot, isConnectedNode, parentElementOf } from "./dom";
import { promotionDelay } from "./promotion";

const HOST_ID = "pageviz-root";
// ホストの inline style。ページの CSS で、隠したり、大きさを 0 にしたりできないよう、すべて !important にする
// （UA の popover の既定の width: fit-content で、幅・高さが 0 になるので、all: initial も要る）。
const HOST_STYLE =
  "all: initial !important; position: fixed !important; inset: 0 !important; width: 100vw !important; height: 100vh !important; z-index: 2147483647 !important; display: block !important; visibility: visible !important; opacity: 1 !important; pointer-events: auto !important;";
const VIEWER_READY_TIMEOUT_MS = 5_000;

// 切り替えのアニメーション。
// 表示: 結果を上から下へ塗り替えるように見せる。結果の画面（iframe）を上端から下端へ向けて少しずつ
//       見せ（クリップ）、その縁に光る「筆」を走らせる。
// 解除: その逆。結果を下から上へ引き戻し、元のページが下から現れる。
// 緩急は「ぬるっと始まり、ぬるっと止まる」形にする（弾ませない）。
const BRUSH_HEIGHT_PX = 96;

// loading: 結果の到着待ち（隠れている） / revealing: 表示アニメーション中
// shown: 表示中 / closing: 解除アニメーション中
type Phase = "loading" | "revealing" | "shown" | "closing";

interface OverlayState {
  host: HTMLElement;
  frame: HTMLIFrameElement;
  /** viewer とのやりとりの、こちら側のポート（ホストページには、見えない） */
  port: MessagePort;
  brush: HTMLElement;
  closeButton: HTMLButtonElement;
  /** 打ち切りの通知（オーバーレイの Shadow DOM の中。生成物の文書の外なので、生成物は、隠せない） */
  notice: HTMLElement;
  /** ホストが、Top Layer（popover）に載っている */
  inTopLayer: boolean;
  /** 覆われていないかを見張る、全画面・透明の要素（Shadow DOM の最前面。IntersectionObserver v2 で見る。#38） */
  sentinel: HTMLElement;
  /** Top Layer に載せ直した時刻（直近の窓の中だけ。ページとの、載せ合いの頻度の上限に使う） */
  promotionTimes: number[];
  /** 元のページの overflow-x・overflow-y（片軸だけの指定でも、失われないよう、軸ごとに持つ。#50） */
  previousOverflow: PreviousOverflow;
  phase: Phase;
  animations: Animation[];
  abortViewer: AbortController;
  concealTimer: number | null;
  closedNotified: boolean;
  /** 処理ごとの識別子（古い処理からの RESTORE や OVERLAY_CLOSED が新しい表示を壊さないように使う） */
  streamId?: string;
  /** 逐次の表示を、終わりまで受け取った */
  streamEnded: boolean;
  /** ホストが持つべき属性（id・style・popover）。ページが書き換えたら、これに戻す（guardHost。#46） */
  hostAttributes: Map<string, string>;
  /** 表示が取り除かれたことを、サービスワーカーへ伝える（利用者の解除・ページによる取り外し） */
  notifyClosed: (streamId?: string) => void;
  /** すぐに Top Layer へ載せ直す（keepOnTopLayer が設定する。上限の範囲で） */
  promoteNow?: () => void;
}

let overlay: OverlayState | null = null;
let cachedShadowSheet: CSSStyleSheet | null | undefined;

/** 表示が出ているか。streamId を渡したときは、その処理の表示が出ているときだけ true。 */
export function isOverlayShown(streamId?: string): boolean {
  if (overlay === null) return false;
  return streamId === undefined || overlay.streamId === streamId;
}

function canAnimate(): boolean {
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  return !reduceMotion && typeof HTMLElement.prototype.animate === "function";
}

interface PreviousOverflow {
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

function restoreDocumentOverflow(state: OverlayState): void {
  const root = docRoot(document);
  if (!root) return;
  const docStyle = root.style;
  docStyle.removeProperty("overflow");
  const { x, y } = state.previousOverflow;
  if (x.value) docStyle.setProperty("overflow-x", x.value, x.priority);
  if (y.value) docStyle.setProperty("overflow-y", y.value, y.priority);
}

// オーバーレイを即座に取り除き、タイマー・リスナー・ページのスクロール固定を元に戻す。何度呼んでも安全。
function removeOverlay(state: OverlayState): void {
  state.abortViewer.abort();
  state.port.onmessage = null;
  state.port.close();
  if (state.concealTimer !== null) {
    window.clearTimeout(state.concealTimer);
    state.concealTimer = null;
  }
  state.animations.forEach((animation) => animation.cancel());
  state.animations = [];
  state.host.remove();
  // 後から作られた別のオーバーレイの状態を壊さないよう、現在のものと一致するときだけ戻す。
  if (overlay === state) {
    restoreDocumentOverflow(state);
    overlay = null;
  }
}

/**
 * オーバーレイを解除する。
 * @param animate true なら、結果を下から上へ引き戻す演出をしてから取り除く（ユーザー操作による解除）。
 *                false なら即座に取り除く（失敗時のやり直し、別の結果での置き換え）。
 */
export function hideOverlay(animate = false): void {
  const state = overlay;
  if (!state) return;

  if (state.phase === "closing") {
    // 解除中に即時の解除を求められたら、演出を打ち切る。
    if (!animate) removeOverlay(state);
    return;
  }
  if (animate && state.phase !== "loading" && canAnimate()) {
    playConceal(state);
    return;
  }
  removeOverlay(state);
}

const SHADOW_STYLE = `
  :host { all: initial; }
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
  .close {
    position: fixed; top: 14px; right: 14px; z-index: 2;
    padding: 9px 16px; border: 1px solid rgba(255, 255, 255, 0.16); border-radius: 999px;
    background: rgba(23, 23, 23, 0.88); color: #fafafa;
    -webkit-backdrop-filter: blur(10px); backdrop-filter: blur(10px);
    font: 600 13px/1 system-ui, -apple-system, "Segoe UI", "Hiragino Sans", "Yu Gothic UI", Meiryo, sans-serif;
    letter-spacing: 0.01em;
    box-shadow: 0 2px 6px rgba(0, 0, 0, 0.18), 0 8px 24px rgba(0, 0, 0, 0.18);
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
  .close[data-loading="true"] { opacity: 0; pointer-events: none; }
  .close[hidden] { display: none !important; }
  .close:hover { background: rgba(0, 0, 0, 0.94); }
  .close:focus-visible { outline: 2px solid rgba(255, 255, 255, 0.7); outline-offset: 2px; }
  /* ダークモードでは、暗い地に溶けないよう、明るいボタンに反転する。 */
  @media (prefers-color-scheme: dark) {
    .close { background: rgba(250, 250, 250, 0.92); color: #0a0a0a; border-color: rgba(0, 0, 0, 0.12); }
    .close:hover { background: #ffffff; }
    .close:focus-visible { outline-color: rgba(10, 10, 10, 0.7); }
  }
  /* 覆われていないかの見張り（keepOnTopLayer）。全画面・透明で、操作は、下の要素に通す。オーバーレイの中で、いちばん上に置く
     （自分の結果・ボタンに覆われると、ページの画面に覆われたのと区別できない）。透明度・変形を持たせないこと
     （IntersectionObserver v2 は、それらがあると、覆われていなくても「見えない」とする）。 */
  .sentinel { position: fixed; inset: 0; pointer-events: none; z-index: 3; }
`;

const HALF_BRUSH = BRUSH_HEIGHT_PX / 2;

// 結果の見えている範囲（上端から下端へ広がる）。reverse が true なら、下から上へ引き戻す向き。
function wipeFrames(reverse: boolean): Keyframe[] {
  const frames: Keyframe[] = [{ clipPath: "inset(0 0 100% 0)" }, { clipPath: "inset(0 0 0 0)" }];
  return reverse ? frames.reverse() : frames;
}

// 筆の動き。中心が、結果の見えている端に重なるように動かす（同じ長さ・同じ緩急）。
function brushFrames(reverse: boolean): Keyframe[] {
  const top = `translateY(-${HALF_BRUSH}px)`;
  const bottom = `translateY(calc(100vh - ${HALF_BRUSH}px))`;
  return [
    { transform: reverse ? bottom : top, opacity: 0, offset: 0 },
    { opacity: 1, offset: 0.08 },
    { opacity: 1, offset: 0.92 },
    { transform: reverse ? top : bottom, opacity: 0, offset: 1 },
  ];
}

// 演出を終え、通常の表示（クリップなし）にする。
function settle(state: OverlayState): void {
  state.phase = "shown";
  state.frame.style.clipPath = "none";
  state.animations.forEach((animation) => animation.cancel());
  state.animations = [];
}

// 結果を上から下へ塗り替えるように表示する。アニメーションの完了は待たない
// （タブが裏にあっても、呼び出し元の処理を止めないため）。
// 塗り替えている間、viewer は図表を描画前の状態で待っている（見えるのは白いキャンバスだけ）。
// 塗り替えが終わったら、描画の合図（VIEWER_PLAY）を送る。合図が来なくても、viewer が自分で完成形にする。
function playReveal(state: OverlayState, animate: boolean): void {
  state.phase = "revealing";
  if (!animate) {
    delete state.closeButton.dataset.loading;
    settle(state);
    return;
  }

  const timing: KeyframeAnimationOptions = { duration: REVEAL_MS, easing: EASE_CURVE, fill: "both" };
  const wipe = state.frame.animate(wipeFrames(false), timing);
  const brush = state.brush.animate(brushFrames(false), timing);
  state.animations = [wipe, brush];
  // アニメーションの開始通知を妨げないよう、animate() 登録の後に閉じるボタンを見える状態にする。
  window.requestAnimationFrame(() => {
    if (state.phase === "revealing" || state.phase === "shown") {
      delete state.closeButton.dataset.loading;
    }
  });

  // 途中で解除（逆再生）された場合は、phase が変わっているので何もしない（描画の合図も送らない）。
  const finish = (): void => {
    if (state.phase !== "revealing") return;
    settle(state);
    postToViewer(state, { type: VIEWER_PLAY });
  };
  wipe.finished.then(finish, finish);
}

// 結果を下から上へ引き戻し、元のページを下から見せる。終わったらオーバーレイを取り除く。
function playConceal(state: OverlayState): void {
  const [wipe, brush] = state.animations;
  const stillRevealing =
    state.phase === "revealing" && wipe?.playState === "running" && brush?.playState === "running";

  state.phase = "closing";
  state.closeButton.hidden = true;
  state.closeButton.style.display = "none";
  // 打ち切りの通知帯も、引き戻しの間は隠す（隠さないと、元のページが現れる 1 秒間、宙に浮いて残る。#50）
  state.notice.hidden = true;

  let lead: Animation;
  if (stillRevealing && wipe && brush) {
    // 表示の途中なら、その位置から滑らかに逆再生する（途中で急に消えない）。
    wipe.reverse();
    brush.reverse();
    lead = wipe;
  } else {
    state.animations.forEach((animation) => animation.cancel());
    const timing: KeyframeAnimationOptions = { duration: CONCEAL_MS, easing: EASE_CURVE, fill: "both" };
    lead = state.frame.animate(wipeFrames(true), timing);
    state.animations = [lead, state.brush.animate(brushFrames(true), timing)];
  }

  const finish = (): void => removeOverlay(state);
  lead.finished.then(finish, finish);
  // 保険: タブが裏にあるなどでアニメーションが進まなくても、いずれ取り除く。
  if (state.concealTimer !== null) window.clearTimeout(state.concealTimer);
  state.concealTimer = window.setTimeout(finish, (stillRevealing ? REVEAL_MS : CONCEAL_MS) + 500);
}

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

function applyShadowStyle(shadow: ShadowRoot): void {
  const sheet = getShadowStyleSheet();
  if (sheet && "adoptedStyleSheets" in shadow) {
    try {
      shadow.adoptedStyleSheets = [sheet];
      return;
    } catch {
      // フォールバックへ進む
    }
  }
  const style = createElementIn(document, "style");
  style.textContent = SHADOW_STYLE;
  shadow.append(style);
}

// ---------- 最上位レイヤー（Top Layer） ----------
// z-index が最大でも、ページ側の <dialog>.showModal()・popover・全画面表示は、Top Layer に載るので、その下に潜る
// （結果が隠れる。ページが、自分の画面を、結果の上に重ねられる）。そこで、ホストを popover="manual" にして、
// Top Layer に載せる（後から載ったものほど上）。popover に対応していないブラウザでは、従来のまま（z-index）。
// ページが、その後に、Top Layer の要素を足したら、載せ直して、上に戻す。
//
// 載せ直しのきっかけ（#38）:
//   1. 覆われたこと（IntersectionObserver v2 の trackVisibility）。オーバーレイの最前面に置いた、全画面・透明の見張り
//      （.sentinel）が、何かに覆われると、isVisible が false になる。DOM のイベントではないので、ページは、止められない。
//      ブラウザ自身が、描画の重なりで判定するので、pointer-events: none・半透明・透明・1px の要素・closed Shadow DOM の
//      中の popover・modal dialog・全画面表示にも、反応する（実 Chromium で確かめた。elementFromPoint は、
//      pointer-events: none の要素を飛ばすので、使わない）。
//   2. ページの toggle・fullscreenchange・dialog の open 属性（速く反応するための経路。以前は、これだけだった）。
//      ページは、window の capture で stopImmediatePropagation() を呼んで、toggle・fullscreenchange を止められた。
// 載せ合いの上限は、通算ではなく、時間あたりの回数にする（以前は通算 50 回で、ページが popover を 50 回以上
// 出し入れすると、使い切って、それ以後は載せ直さなかった）。上限を超えた分は、捨てずに、窓が空くまで遅らせる。
// 覆われたままなら（ページが、すぐに載せ直し返した など）、間を置いて、試し直す。
//
// 限界:
//   - ページが、こちらの載せ直しに、毎回、載せ直し返すと、載せ合いになる（どちらが上かは、最後に載せた側）。こちらは、
//     時間あたりの上限の範囲で、載せ直し続ける（画面がちらつき、利用者は、異常に気づける）。完全には、防げない。
//   - ページが <dialog>.showModal() で開いた間は、ページの他の要素は、操作できなくなる（inert）。後から載せた
//     このホストも含まれる。見た目の上では、結果が上に出るが、その間は、閉じるボタンを押せない（dialog が閉じれば、戻る）。
//   - IntersectionObserver v2 に対応していないブラウザでは、2 だけで動く（Chrome は、74 から対応）。

// 載せ直しの頻度の上限（時間の窓と、その中の回数）は、promotion.ts。
// 覆われたままのとき、試し直す間隔（IntersectionObserver は、見え方が変わったときしか、知らせないため）
const COVERED_RETRY_MS = 250;
// IntersectionObserver v2 の、判定の間隔（仕様で、100ms 以上）
const VISIBILITY_DELAY_MS = 100;

// IntersectionObserver v2 の項目（TypeScript の DOM の型には、まだない）
type VisibilityEntry = IntersectionObserverEntry & { isVisible?: boolean };
const supportsVisibilityTracking = (): boolean =>
  typeof IntersectionObserver === "function" && "isVisible" in IntersectionObserverEntry.prototype;

function supportsPopover(el: HTMLElement): boolean {
  return "popover" in el && typeof el.showPopover === "function" && typeof el.hidePopover === "function";
}

// ホストを、Top Layer に載せる。載せられなければ（非対応・例外）false。ページに追加した後に呼ぶ。
function enterTopLayer(host: HTMLElement): boolean {
  if (!supportsPopover(host)) return false;
  try {
    host.showPopover();
    return true;
  } catch {
    return false;
  }
}

// ページが、Top Layer の要素を足したら、載せ直す（hide → show で、いちばん上に戻る。同じ処理の中なので、描画は、挟まらない）。
function keepOnTopLayer(state: OverlayState): void {
  const { signal } = state.abortViewer;
  let promoteTimer: number | null = null;
  let retryTimer: number | null = null;
  let covered = false;

  const active = (): boolean => overlay === state && state.phase !== "closing" && !signal.aborted;

  const promote = (): void => {
    promoteTimer = null;
    if (!active()) return;
    const wait = promotionDelay(state.promotionTimes, performance.now());
    if (wait > 0) {
      schedule(wait); // 上限を超えた。捨てずに、窓が空くまで遅らせる
      return;
    }
    // hide と show を、同じ処理の中で続けて行う。間に描画が挟まらないので、ホストの中のフォーカス（閉じるボタン・
    // 結果の iframe）は、外れない（実 Chromium で確かめた。e2e/security.mjs の E8）。
    // hide と show の失敗は、分けて扱う（#46）。以前は同じ try の中で、ページが host.hidePopover() で先に閉じると、
    // こちらの hidePopover() が毎回 InvalidStateError を投げ、showPopover() に届かず、二度と載せ直せなかった。
    const { host } = state;
    try {
      if (host.matches(":popover-open")) host.hidePopover();
    } catch {
      // すでに閉じている・popover でなくなった。show へ進む
    }
    try {
      if (host.popover !== "manual") host.popover = "manual"; // ページが popover 属性を外していても、載せられるように
      host.showPopover();
      state.promotionTimes.push(performance.now());
    } catch {
      // 載せ直せない（文書から外された、など。guardHost が扱う）。そのままにする
    }
  };
  function schedule(delay = 0): void {
    if (promoteTimer !== null || !active()) return;
    promoteTimer = window.setTimeout(promote, delay);
  }
  // 覆われたままなら、間を置いて、試し直す（IntersectionObserver は、見え方が変わったときしか、知らせない）。
  const retryWhileCovered = (): void => {
    if (retryTimer !== null) return;
    retryTimer = window.setTimeout(() => {
      retryTimer = null;
      if (!covered || !active()) return;
      schedule();
      retryWhileCovered();
    }, COVERED_RETRY_MS);
  };
  signal.addEventListener("abort", () => {
    if (promoteTimer !== null) window.clearTimeout(promoteTimer);
    if (retryTimer !== null) window.clearTimeout(retryTimer);
  }, { once: true });

  // 1. 覆われたこと（ページは、止められない）
  if (supportsVisibilityTracking()) {
    const visibility = new IntersectionObserver(
      (entries) => {
        const latest = entries[entries.length - 1] as VisibilityEntry | undefined;
        if (!latest) return;
        covered = latest.isVisible === false;
        if (covered) {
          schedule();
          retryWhileCovered();
        }
      },
      { threshold: [0], trackVisibility: true, delay: VISIBILITY_DELAY_MS } as IntersectionObserverInit,
    );
    visibility.observe(state.sentinel);
    signal.addEventListener("abort", () => visibility.disconnect(), { once: true });
  }

  // 2. ページの Top Layer の切り替え（速く反応するための経路。ページが止めても、1 が働く）
  const isTopLayerElement = (target: EventTarget | null): boolean =>
    target instanceof Element && target !== state.host && target.matches("[popover], dialog");
  addListener(document, "toggle", (event) => isTopLayerElement(event.target) && schedule(), { capture: true, signal });
  addListener(document, "fullscreenchange", () => schedule(), { capture: true, signal });
  // ページが、ホスト自身を hidePopover() で閉じた（#46）。自分の載せ直し（hide → show）では、閉じたままにならないので、
  // 閉じているときだけ反応する（載せ直しの繰り返しにならない）。
  addListener(
    state.host,
    "toggle",
    () => {
      if (!state.host.matches(":popover-open")) schedule();
    },
    { signal },
  );
  // <dialog> は、showModal() で、open 属性が付く。
  const root = docRoot(document);
  if (root) {
    const observer = new MutationObserver((records) => {
      if (records.some((record) => record.target instanceof HTMLDialogElement)) schedule();
    });
    observer.observe(root, { subtree: true, attributes: true, attributeFilter: ["open"] });
    signal.addEventListener("abort", () => observer.disconnect(), { once: true });
  }
  state.promoteNow = schedule;
}

// ---------- ホストの改変への備え（#46） ----------
// ホスト（<div id="pageviz-root">）は、ページの Light DOM にあるので、ページのスクリプトから触れる:
//   host.removeAttribute("popover")・host.style.setProperty("display", "none", "important")・host.inert = true・
//   host.hidden = true・class の追加 … 結果を隠す・操作できなくする（閉じるボタンも押せない）
//   host.remove()・別の要素への移動                                       … 結果を取り除く
// どれも、以前は見張っておらず、OVERLAY_CLOSED も送られないので、ポップアップは「図解を表示しています。」のまま、
// 画面だけを、ページの偽の画面に差し替えられた。
// 属性の変更は、元に戻し（popover は載せ直す）、文書からの取り外し・移動は、表示を終わりにして、OVERLAY_CLOSED を送る。
// 取り外された iframe は、読み込み直しになり、結果を失うので、元に戻せない（状態を正直にするほうを選ぶ）。
//
// 限界: ページが <html> に inert を付けると、ホストも操作できなくなる（inert は、Top Layer の要素にも、祖先から及ぶ）。
// 元のページの要素は書き換えない方針なので、これは、戻さない。

function restoreHostAttributes(state: OverlayState): boolean {
  const { host, hostAttributes } = state;
  let changed = false;
  for (const name of host.getAttributeNames()) {
    if (!hostAttributes.has(name)) {
      host.removeAttribute(name);
      changed = true;
    }
  }
  for (const [name, value] of hostAttributes) {
    if (host.getAttribute(name) !== value) {
      host.setAttribute(name, value);
      changed = true;
    }
  }
  return changed;
}

function guardHost(state: OverlayState): void {
  const { signal } = state.abortViewer;
  const active = (): boolean => overlay === state && state.phase !== "closing" && !signal.aborted;

  // 結果を失った。表示を終わりにして、伝える（ポップアップが「表示しています」のまま残らないように）。
  const close = (): void => {
    if (!active()) return;
    removeOverlay(state);
    if (!state.closedNotified) {
      state.closedNotified = true;
      state.notifyClosed(state.streamId);
    }
  };

  const check = (): void => {
    if (!active()) return;
    const root = docRoot(document);
    if (!isConnectedNode(state.host) || root === null || parentElementOf(state.host) !== root) {
      close(); // 取り外された・別の要素へ移された
      return;
    }
    // 属性を戻すと、popover 属性を外されていた場合は閉じているので、載せ直す。
    if (restoreHostAttributes(state) && state.inTopLayer && !state.host.matches(":popover-open")) {
      state.promoteNow?.();
    }
  };

  // 同じ場所へ付け直された（root.append(host) など）と、取り外しの記録と付け直しの記録が、まとめて届き、上の判定では
  // 気づけない。そのとき iframe は読み込み直しになる（結果が消え、白い画面になる）ので、2 回目の load で気づく。
  let frameLoads = 0;
  addListener(
    state.frame,
    "load",
    () => {
      frameLoads += 1;
      if (frameLoads > 1) close();
    },
    { signal },
  );

  const attributes = new MutationObserver(check);
  attributes.observe(state.host, { attributes: true });
  // 取り外し: ホストの親（<html>）の子の変化と、文書の子の変化（<html> ごと差し替え）を見る。
  const placement = new MutationObserver(check);
  placement.observe(document, { childList: true });
  const root = parentElementOf(state.host);
  if (root) placement.observe(root, { childList: true });
  signal.addEventListener(
    "abort",
    () => {
      attributes.disconnect();
      placement.disconnect();
    },
    { once: true },
  );
}

// 打ち切りの通知を出す（オーバーレイの Shadow DOM の中）。
function showTruncatedNotice(state: OverlayState): void {
  if (state.phase === "closing") return; // 引き戻しの途中に、出し直さない
  state.notice.hidden = false;
}

// 使い捨てのトークン（推測できない値）。crypto.randomUUID() は、https・localhost の外（http のページ）では使えないので、
// 乱数の列を 16 進数にする。
function createToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

// viewer の中でリンクが押されたとき、新しいタブで開く。viewer は、利用者本人のクリックだけを伝える（viewer/index.ts）が、
// ここでも、直前に、利用者の操作（ユーザーアクティベーション）があったときだけに限る。noopener で、開いた先から、このページを操作させない。
function openLinkFromViewer(url: string): void {
  if (!navigator.userActivation?.isActive) return;
  window.open(url, "_blank", "noopener,noreferrer");
}

interface ViewerConnection {
  port: MessagePort;
  /** viewer が、ポートの上で、準備完了を返したとき解決する。タイムアウト・中断では、拒否される。 */
  ready: Promise<void>;
}

// viewer へ接続する。iframe を、ページに追加する前に呼ぶこと（load を、取りこぼさないため）。
// iframe の load の後、VIEWER_INIT（トークンとポート）を、1 回だけ送る。以後は、すべてポートの上。
function connectViewer(frame: HTMLIFrameElement, token: string, signal: AbortSignal): ViewerConnection {
  const channel = new MessageChannel();
  const port = channel.port1;

  const ready = new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error("表示用ページの読み込みが中断されました。"));
      return;
    }
    const cleanup = (): void => {
      window.clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
    };
    const timer = window.setTimeout(() => {
      cleanup();
      reject(new Error("表示用ページの読み込みがタイムアウトしました。"));
    }, VIEWER_READY_TIMEOUT_MS);
    function onAbort(): void {
      cleanup();
      reject(new Error("表示用ページの読み込みが中断されました。"));
    }
    signal.addEventListener("abort", onAbort, { once: true });

    // 準備完了の返事は、ポートの上だけで受ける。その後は、リンクの通知だけを受ける。
    port.onmessage = (event: MessageEvent) => {
      if (!isViewerReady(event.data)) return;
      cleanup();
      port.onmessage = (next: MessageEvent) => {
        const link = parseViewerOpenLink(next.data);
        if (link) openLinkFromViewer(link.url);
      };
      resolve();
    };
  });

  // サンドボックスページの origin は不透明なため、targetOrigin は "*" になる。トークンを知らない者の送った合図は、viewer が無視する。
  frame.addEventListener(
    "load",
    () => {
      if (signal.aborted) return;
      const init: ViewerInitMessage = { type: VIEWER_INIT, token };
      frame.contentWindow?.postMessage(init, "*", [channel.port2]);
    },
    { once: true, signal },
  );

  return { port, ready };
}

// オーバーレイを作って重ね、表示用ページ（viewer）の準備ができるまで待つ。
// この時点では、結果の iframe も閉じるボタンも隠れていて、元のページが見える。
async function mountOverlay(
  onClosedByUser: (streamId?: string) => void,
  streamId?: string,
): Promise<OverlayState> {
  hideOverlay(); // 前のオーバーレイがあれば、演出なしで即座に取り除く

  // 文書の組み込みは、ページが名前つきの要素で覆い隠せる（<img name="createElement">・<form name="documentElement">。
  // #46）。./dom の関数で、プロトタイプのものを使う。
  const root = docRoot(document);
  if (!root) throw new Error("ページに表示先の要素がありません。");
  const host = createElementIn(document, "div");
  host.id = HOST_ID;
  host.style.cssText = HOST_STYLE;
  const shadow = host.attachShadow({ mode: "closed" });
  applyShadowStyle(shadow);

  // viewer の URL のフラグメントに、接続のトークンを入れる（ホストページは、cross-origin の iframe の URL を読めない）。
  // sandbox 属性: スクリプトだけを許す（allow-same-origin・allow-popups・allow-forms・allow-top-navigation は、与えない）。
  // マニフェストの sandbox CSP と二重にしておくことで、viewer の中のページが、別の文書へ移動できたとしても、
  // 移動先も、同じ制限を受ける。referrerPolicy: ページの URL を、送らない。
  const token = createToken();
  const abortViewer = new AbortController();
  const frame = createElementIn(document, "iframe");
  frame.className = "frame";
  frame.setAttribute("sandbox", "allow-scripts");
  frame.referrerPolicy = "no-referrer";
  // 読み込むのは、殻（shell.html）。AI の生成物を表示する viewer.html は、殻の子フレームになる（理由は src/shell/index.ts）。
  frame.src = `${chrome.runtime.getURL("shell.html")}#${token}`;
  const connection = connectViewer(frame, token, abortViewer.signal);

  const brush = createElementIn(document, "div");
  brush.className = "brush";

  const closeButton = createElementIn(document, "button");
  closeButton.className = "close";
  closeButton.type = "button";
  closeButton.dataset.loading = "true";
  closeButton.textContent = "元の表示に戻す";

  // 打ち切りの通知（最初は隠す）。結果が打ち切られたときだけ、出す。
  const notice = createElementIn(document, "div");
  notice.className = "notice";
  notice.setAttribute("role", "status");
  notice.hidden = true;
  const noticeText = createElementIn(document, "span");
  noticeText.textContent = TRUNCATED_NOTICE_TEXT;
  const noticeClose = createElementIn(document, "button");
  noticeClose.className = "notice-close";
  noticeClose.type = "button";
  noticeClose.setAttribute("aria-label", "通知を閉じる");
  noticeClose.textContent = "×";
  noticeClose.addEventListener("click", () => {
    notice.hidden = true;
  });
  notice.append(noticeText, noticeClose);

  // 覆われていないかの見張り（keepOnTopLayer。最前面に置く）
  const sentinel = createElementIn(document, "div");
  sentinel.className = "sentinel";

  // Top Layer に載せるため、popover にしておく（ページに追加した後に、showPopover する）。非対応なら、何もしない。
  if (supportsPopover(host)) host.popover = "manual";

  const docStyle = root.style;
  const previousOverflow = readDocumentOverflow(docStyle);
  root.append(host);
  docStyle.setProperty("overflow", "hidden", "important");

  const state: OverlayState = {
    host,
    frame,
    port: connection.port,
    brush,
    closeButton,
    notice,
    inTopLayer: enterTopLayer(host),
    sentinel,
    promotionTimes: [],
    previousOverflow,
    phase: "loading",
    animations: [],
    abortViewer,
    concealTimer: null,
    closedNotified: false,
    streamId,
    streamEnded: false,
    hostAttributes: new Map(host.getAttributeNames().map((name) => [name, host.getAttribute(name) ?? ""])),
    notifyClosed: onClosedByUser,
  };

  closeButton.addEventListener("click", () => {
    if (overlay !== state) return;
    if (state.phase !== "revealing" && state.phase !== "shown") return;
    if (state.closedNotified) return;
    state.closedNotified = true;
    hideOverlay(true);
    state.notifyClosed(state.streamId);
  });

  shadow.append(frame, brush, notice, closeButton, sentinel);
  overlay = state;
  if (state.inTopLayer) keepOnTopLayer(state);
  guardHost(state);

  try {
    await connection.ready;
  } catch (error) {
    // ページの CSP が拡張機能のフレームを禁じている場合や、待機中に置き換えられた場合。
    // 後から作られた別のオーバーレイを消さないよう、自分自身の state だけを取り除く。
    removeOverlay(state);
    throw error;
  }
  if (overlay !== state) {
    removeOverlay(state);
    throw new Error("表示が別の処理に置き換えられました。");
  }
  return state;
}

// viewer へメッセージを送る。接続のときに渡したポートの上で送るので、ホストページには、見えない。
function postToViewer(state: OverlayState, message: ViewerMessage): void {
  state.port.postMessage(message);
}

// オーバーレイを重ね、viewer に最初のメッセージを送って、塗り替えを始める（一括・逐次で共通）。
// animate: 描画アニメーションを使うか（「視覚効果を減らす」設定では、完成形をすぐ表示する）。
async function openOverlay(
  onClosedByUser: (streamId?: string) => void,
  streamId: string | undefined,
  firstMessage: (animate: boolean) => ViewerMessage,
): Promise<void> {
  const state = await mountOverlay(onClosedByUser, streamId);
  const animate = canAnimate();
  postToViewer(state, firstMessage(animate));
  playReveal(state, animate);
}

/** 完成した HTML を、1 回で表示する（一括）。 */
export function showOverlay(
  html: string,
  onClosedByUser: (streamId?: string) => void,
  streamId?: string,
): Promise<void> {
  return openOverlay(onClosedByUser, streamId, (animate) => ({ type: VIEWER_RENDER, html, animate }));
}

// ---------- 逐次の表示 ----------
// 生成の途中から、完結した単位ごとに追記していく。最初の単位が届いた時点で、塗り替えを始める
// （それまでは、元のページが見え続ける。生成の開始と同時に始めると、最初の内容が届くまで、
// 全面が白いキャンバスのままになるため）。

/** 逐次の表示を始める。html は、先頭から最初の単位の終わりまで。 */
export function startStreamOverlay(
  streamId: string,
  html: string,
  onClosedByUser: (streamId?: string) => void,
): Promise<void> {
  return openOverlay(onClosedByUser, streamId, (animate) => ({ type: VIEWER_STREAM_START, html, animate }));
}

// 追記・終了を送れる表示か（同じ処理の、閉じ始めていない表示のとき）。違えば、続きは捨てる。
function activeStream(streamId: string): OverlayState | null {
  const state = overlay;
  if (!state || state.streamId !== streamId || state.phase === "closing" || state.streamEnded) return null;
  return state;
}

/** 続きの単位を追記する。表示がすでに取り除かれている（別の処理に置き換わった等）なら false。 */
export function pushStreamChunk(streamId: string, html: string): boolean {
  const state = activeStream(streamId);
  if (!state) return false;
  postToViewer(state, { type: VIEWER_STREAM_CHUNK, html });
  return true;
}

/**
 * 残りを追記して、文書を閉じさせる。truncated は、途中で打ち切られたことで、オーバーレイの通知（Shadow DOM の中）で示す。
 * viewer（生成物の文書）には、伝えない（生成物の CSS・スクリプトで、通知を、隠したり消したりできないように）。
 */
export function endStream(streamId: string, html: string, truncated: boolean): boolean {
  const state = activeStream(streamId);
  if (!state) return false;
  state.streamEnded = true;
  postToViewer(state, { type: VIEWER_STREAM_END, html });
  if (truncated) showTruncatedNotice(state);
  return true;
}
