// 最上位レイヤー（Top Layer）への載せ直し。overlay.ts から分けた（#51。overlayState には依存しない）。
//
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
import { addListener, docRoot, elMatches } from "./dom";
import { promotionDelay } from "./promotion";

// 載せ直しの頻度の上限（時間の窓と、その中の回数）は、promotion.ts。
// 覆われたままのとき、試し直す間隔（IntersectionObserver は、見え方が変わったときしか、知らせないため）
export const COVERED_RETRY_MS = 250;
// IntersectionObserver v2 の、判定の間隔（仕様で、100ms 以上）
const VISIBILITY_DELAY_MS = 100;

// IntersectionObserver v2 の項目（TypeScript の DOM の型には、まだない）
type VisibilityEntry = IntersectionObserverEntry & { isVisible?: boolean };
const supportsVisibilityTracking = (): boolean =>
  typeof IntersectionObserver === "function" && "isVisible" in IntersectionObserverEntry.prototype;

export function supportsPopover(el: HTMLElement): boolean {
  return "popover" in el && typeof el.showPopover === "function" && typeof el.hidePopover === "function";
}

/** ホストを、popover にしておく（ページに追加した後に、enterTopLayer で載せる）。非対応なら、何もしない。 */
export function preparePopover(host: HTMLElement): void {
  if (supportsPopover(host)) host.popover = "manual";
}

/** ホストを、Top Layer に載せる。載せられなければ（非対応・例外）false。ページに追加した後に呼ぶ。 */
export function enterTopLayer(host: HTMLElement): boolean {
  if (!supportsPopover(host)) return false;
  try {
    host.showPopover();
    return true;
  } catch {
    return false;
  }
}

export interface TopLayerOptions {
  /** Top Layer に載っているホスト */
  host: HTMLElement;
  /** 覆われていないかを見張る、全画面・透明の要素（Shadow DOM の最前面） */
  sentinel: HTMLElement;
  /** 見張りの終わり（abort されたら、タイマー・観測を片付ける） */
  signal: AbortSignal;
  /** 載せ直してよい状態か（表示が現行で、引き戻し中でない）。false なら、何もしない。 */
  isActive: () => boolean;
}

export interface TopLayerHandle {
  /** すぐに載せ直す（頻度の上限の範囲で。超える分は、窓が空くまで遅らせる） */
  promoteNow: () => void;
}

/** ページが、Top Layer の要素を足したら、載せ直す（hide → show で、いちばん上に戻る）。 */
export function keepOnTopLayer(options: TopLayerOptions): TopLayerHandle {
  const { host, sentinel, signal } = options;
  // Top Layer に載せ直した時刻（直近の窓の中だけ。ページとの、載せ合いの頻度の上限に使う）
  const promotionTimes: number[] = [];
  let promoteTimer: number | null = null;
  let retryTimer: number | null = null;
  let covered = false;

  const active = (): boolean => options.isActive() && !signal.aborted;

  const promote = (): void => {
    promoteTimer = null;
    if (!active()) return;
    const wait = promotionDelay(promotionTimes, performance.now());
    if (wait > 0) {
      schedule(wait); // 上限を超えた。捨てずに、窓が空くまで遅らせる
      return;
    }
    // hide と show を、同じ処理の中で続けて行う。間に描画が挟まらないので、ホストの中のフォーカス（閉じるボタン・
    // 結果の iframe）は、外れない（実 Chromium で確かめた。e2e/security.mjs の E8）。
    // hide と show の失敗は、分けて扱う（#46）。以前は同じ try の中で、ページが host.hidePopover() で先に閉じると、
    // こちらの hidePopover() が毎回 InvalidStateError を投げ、showPopover() に届かず、二度と載せ直せなかった。
    try {
      if (host.matches(":popover-open")) host.hidePopover();
    } catch {
      // すでに閉じている・popover でなくなった。show へ進む
    }
    try {
      if (host.popover !== "manual") host.popover = "manual"; // ページが popover 属性を外していても、載せられるように
      host.showPopover();
      promotionTimes.push(performance.now());
    } catch {
      // 載せ直せない（文書から外された、など。hostGuard.ts が扱う）。そのままにする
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
  signal.addEventListener(
    "abort",
    () => {
      if (promoteTimer !== null) window.clearTimeout(promoteTimer);
      if (retryTimer !== null) window.clearTimeout(retryTimer);
    },
    { once: true },
  );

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
    visibility.observe(sentinel);
    signal.addEventListener("abort", () => visibility.disconnect(), { once: true });
  }

  // 2. ページの Top Layer の切り替え（速く反応するための経路。ページが止めても、1 が働く）
  const isTopLayerElement = (target: EventTarget | null): boolean =>
    target instanceof Element && target !== host && elMatches(target, "[popover], dialog");
  addListener(document, "toggle", (event) => isTopLayerElement(event.target) && schedule(), { capture: true, signal });
  addListener(document, "fullscreenchange", () => schedule(), { capture: true, signal });
  // ページが、ホスト自身を hidePopover() で閉じた（#46）。自分の載せ直し（hide → show）では、閉じたままにならないので、
  // 閉じているときだけ反応する（載せ直しの繰り返しにならない）。
  addListener(
    host,
    "toggle",
    () => {
      if (!host.matches(":popover-open")) schedule();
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
  return { promoteNow: schedule };
}
