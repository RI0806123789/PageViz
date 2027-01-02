// アーティファクトの上書き表示。
// 元のページには一切手を加えず、全画面のオーバーレイを重ねる。
// 解除はオーバーレイを取り除くだけなので、元の表示は必ず復元できる。
// AI が生成した HTML/JS は、拡張機能のサンドボックスページ（viewer.html）の中で
// 実行する。viewer はページとも拡張機能 API とも切り離され、ネットワークも使えない。
//
// このファイルは、表示の状態機械（phase）・塗り替えのアニメーション・逐次の表示の窓口を持つ。
// 部品は、役割ごとに分けてある（#51。chrome.* に触れるのは、このファイルの chrome.runtime.getURL だけ）:
//   - overlayDom.ts   : Shadow DOM の CSS・要素の組み立て・動きの定義・スクロール固定
//   - topLayer.ts     : Top Layer（popover）への載せ直し
//   - hostGuard.ts    : ホスト要素の改変（属性・取り外し）への備え
//   - viewerChannel.ts: viewer との接続（使い捨てのトークンと MessageChannel）
//   - focusTrap.ts    : 表示中のフォーカスと、閉じたときの戻し先（#314）
import { CONCEAL_MS, EASE_CURVE, REVEAL_MS } from "../shared/constants";
import {
  VIEWER_PLAY,
  VIEWER_RENDER,
  VIEWER_STREAM_CHUNK,
  VIEWER_STREAM_END,
  VIEWER_STREAM_START,
  type ViewerMessage,
} from "../shared/messages";
import { activeElementOf, appendNodes, docRoot } from "./dom";
import { keepFocusInOverlay, restoreFocus } from "./focusTrap";
import { guardHost } from "./hostGuard";
import {
  type PreviousOverflow,
  brushFrames,
  buildOverlayElements,
  lockDocumentScroll,
  restoreDocumentOverflow,
  wipeFrames,
} from "./overlayDom";
import { type TopLayerHandle, enterTopLayer, keepOnTopLayer, preparePopover } from "./topLayer";
import { connectViewer, createToken, postToViewer } from "./viewerChannel";

// loading: 結果の到着待ち（隠れている） / revealing: 表示アニメーション中
// shown: 表示中 / closing: 解除アニメーション中
type Phase = "loading" | "revealing" | "shown" | "closing" | "removed";

interface OverlayState {
  host: HTMLElement;
  frame: HTMLIFrameElement;
  /** viewer とのやりとりの、こちら側のポート（ホストページには、見えない） */
  port: MessagePort;
  brush: HTMLElement;
  controls: HTMLElement;
  /** 打ち切りの通知（オーバーレイの Shadow DOM の中。生成物の文書の外なので、生成物は、隠せない） */
  notice: HTMLElement;
  /** Top Layer に載っているときだけ（載せ直しの窓口）。popover に対応していなければ、ない。 */
  topLayer?: TopLayerHandle;
  /** 元のページの overflow-x・overflow-y（片軸だけの指定でも、失われないよう、軸ごとに持つ。#50） */
  root: Element;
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
  /** 表示が取り除かれたことを、サービスワーカーへ伝える（利用者の解除・ページによる取り外し） */
  notifyClosed: (streamId?: string) => void;
  /** 表示が終わったときに、フォーカスを移す（取り除くまで、1 回だけ） */
  takeFocus: () => void;
  /** 表示の前にフォーカスがあった要素。takeFocus で移した後だけ、取り除くときに戻す */
  previousFocus: Element | null;
  tookFocus: boolean;
}

let overlay: OverlayState | null = null;

/** 表示が出ているか。streamId を渡したときは、その処理の表示が出ているときだけ true。 */
export function isOverlayShown(streamId?: string): boolean {
  if (overlay === null) return false;
  return streamId === undefined || overlay.streamId === streamId;
}

function canAnimate(): boolean {
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  return !reduceMotion && typeof HTMLElement.prototype.animate === "function";
}

// オーバーレイを即座に取り除き、タイマー・リスナー・ページのスクロール固定を元に戻す。何度呼んでも安全。
function removeOverlay(state: OverlayState): void {
  if (state.phase === "removed") return;
  state.phase = "removed";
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
    overlay = null;
    restoreDocumentOverflow(state.root, state.previousOverflow);
    if (state.tookFocus) restoreFocus(document, state.previousFocus);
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

// 演出を終え、通常の表示（クリップなし）にする。
function settle(state: OverlayState): void {
  state.phase = "shown";
  state.frame.style.clipPath = "none";
  state.animations.forEach((animation) => animation.cancel());
  state.animations = [];
  state.takeFocus();
}

// 結果を上から下へ塗り替えるように表示する。アニメーションの完了は待たない
// （タブが裏にあっても、呼び出し元の処理を止めないため）。
// 塗り替えている間、viewer は図表を描画前の状態で待っている（見えるのは白いキャンバスだけ）。
// 塗り替えが終わったら、描画の合図（VIEWER_PLAY）を送る。合図が来なくても、viewer が自分で完成形にする。
function playReveal(state: OverlayState, animate: boolean): void {
  state.phase = "revealing";
  if (!animate) {
    state.controls.hidden = false;
    settle(state);
    return;
  }

  const timing: KeyframeAnimationOptions = { duration: REVEAL_MS, easing: EASE_CURVE, fill: "both" };
  const wipe = state.frame.animate(wipeFrames(false), timing);
  const brush = state.brush.animate(brushFrames(false), timing);
  state.animations = [wipe, brush];
  // アニメーションの開始通知を妨げないよう、animate() 登録の後に注意書きと閉じるボタンを表示する。
  window.requestAnimationFrame(() => {
    if (overlay === state && (state.phase === "revealing" || state.phase === "shown")) {
      state.controls.hidden = false;
    }
  });

  // 途中で解除（逆再生）された場合は、phase が変わっているので何もしない（描画の合図も送らない）。
  const finish = (): void => {
    if (overlay !== state || state.phase !== "revealing") return;
    settle(state);
    postToViewer(state.port, { type: VIEWER_PLAY });
  };
  wipe.finished.then(finish, finish);
}

// 結果を下から上へ引き戻し、元のページを下から見せる。終わったらオーバーレイを取り除く。
function playConceal(state: OverlayState): void {
  const [wipe, brush] = state.animations;
  const stillRevealing =
    state.phase === "revealing" && wipe?.playState === "running" && brush?.playState === "running";

  state.phase = "closing";
  state.controls.hidden = true;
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

// 打ち切りの通知を出す（オーバーレイの Shadow DOM の中）。
function showTruncatedNotice(state: OverlayState): void {
  if (state.phase === "closing") return; // 引き戻しの途中に、出し直さない
  state.notice.hidden = false;
}

// オーバーレイを重ね、表示用ページ（viewer）の準備ができるまで待つ。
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

  // viewer の URL のフラグメントに、接続のトークンを入れる（ホストページは、cross-origin の iframe の URL を読めない）。
  // 読み込むのは、殻（shell.html）。AI の生成物を表示する viewer.html は、殻の子フレームになる（理由は src/shell/index.ts）。
  const token = createToken();
  const abortViewer = new AbortController();
  const { host, layer, edge, frame, brush, controls, closeButton, notice, sentinel } = buildOverlayElements(
    document,
    `${chrome.runtime.getURL("shell.html")}#${token}`,
  );
  // iframe は、ホストをページに付けたときに読み込まれる。load を取りこぼさないよう、付ける前に接続を用意する。
  const connection = connectViewer(frame, token, abortViewer.signal);

  // Top Layer に載せるため、Shadow DOM の中の層を popover にしておく（ページに追加した後に、showPopover する）。
  // 非対応なら、何もしない。
  preparePopover(layer);
  // ホストが持つべき属性（id・style）。ページが書き換えたら、これに戻す。ページに触れられる前（追加の前）に採る（#106）。
  const hostAttributes = new Map(host.getAttributeNames().map((name) => [name, host.getAttribute(name) ?? ""]));
  const previousFocus = activeElementOf(document);
  appendNodes(root, host);
  const previousOverflow = lockDocumentScroll(root);
  const inTopLayer = enterTopLayer(layer);

  const state: OverlayState = {
    host,
    frame,
    port: connection.port,
    brush,
    controls,
    notice,
    root,
    previousOverflow,
    phase: "loading",
    animations: [],
    abortViewer,
    concealTimer: null,
    closedNotified: false,
    streamId,
    streamEnded: false,
    notifyClosed: onClosedByUser,
    takeFocus: () => {
      if (state.tookFocus || overlay !== state) return;
      state.tookFocus = true;
      controls.hidden = false; // 次の描画を待つ前に終わったときも、見えるボタンへ移す
      keepFocusInOverlay({
        host,
        frame,
        edge,
        closeButton,
        signal: abortViewer.signal,
        isActive: () => overlay === state && state.phase === "shown",
      });
    },
    previousFocus,
    tookFocus: false,
  };

  closeButton.addEventListener("click", () => {
    if (overlay !== state) return;
    if (state.phase !== "revealing" && state.phase !== "shown") return;
    if (state.closedNotified) return;
    state.closedNotified = true;
    hideOverlay(true);
    state.notifyClosed(state.streamId);
  });

  overlay = state;
  const isActive = (): boolean => overlay === state && state.phase !== "closing";
  if (inTopLayer) {
    state.topLayer = keepOnTopLayer({ layer, sentinel, signal: abortViewer.signal, isActive });
  }
  guardHost({
    host,
    frame,
    hostAttributes,
    signal: abortViewer.signal,
    isActive,
    // 結果を失った。表示を終わりにして、伝える（ポップアップが「表示しています」のまま残らないように）。
    onLost: () => {
      const wasShown = state.phase === "revealing" || state.phase === "shown";
      removeOverlay(state);
      if (wasShown && !state.closedNotified) {
        state.closedNotified = true;
        state.notifyClosed(state.streamId);
      }
    },
    // ホストを隠している間に、ページが自分の要素を上に重ねた場合に備えて、載せ直す。
    onAttributesRestored: () => state.topLayer?.promoteNow(),
  });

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

// オーバーレイを重ね、viewer に最初のメッセージを送って、塗り替えを始める（一括・逐次で共通）。
// animate: 描画アニメーションを使うか（「視覚効果を減らす」設定では、完成形をすぐ表示する）。
async function openOverlay(
  onClosedByUser: (streamId?: string) => void,
  streamId: string | undefined,
  firstMessage: (animate: boolean) => ViewerMessage,
): Promise<void> {
  const state = await mountOverlay(onClosedByUser, streamId);
  const animate = canAnimate();
  postToViewer(state.port, firstMessage(animate));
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
  postToViewer(state.port, { type: VIEWER_STREAM_CHUNK, html });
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
  postToViewer(state.port, { type: VIEWER_STREAM_END, html });
  if (truncated) showTruncatedNotice(state);
  return true;
}
