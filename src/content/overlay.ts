// アーティファクトの上書き表示。
// 元のページには一切手を加えず、全画面のオーバーレイを重ねる。
// 解除はオーバーレイを取り除くだけなので、元の表示は必ず復元できる。
// AI が生成した HTML/JS は、拡張機能のサンドボックスページ（viewer.html）の中で
// 実行する。viewer はページとも拡張機能 API とも切り離され、ネットワークも使えない。
//
// viewer との接続は、使い捨てのトークン（iframe の URL のフラグメント）と MessageChannel で行う。
// ホストページは、closed Shadow DOM の中の iframe の URL を読めず、ポートも見えないので、
// window.postMessage で割り込んだり、やりとりを覗いたりできない（手順と理由は shared/messages.ts）。
import { ARTIFACT_PALETTE, CONCEAL_MS, EASE_CURVE, REVEAL_MS } from "../shared/constants";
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

const HOST_ID = "pageviz-root";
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
  previousOverflowValue: string;
  previousOverflowPriority: string;
  phase: Phase;
  animations: Animation[];
  abortViewer: AbortController;
  concealTimer: number | null;
  closedNotified: boolean;
  /** 処理ごとの識別子（古い処理からの RESTORE や OVERLAY_CLOSED が新しい表示を壊さないように使う） */
  streamId?: string;
  /** 逐次の表示を、終わりまで受け取った */
  streamEnded: boolean;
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

function restoreDocumentOverflow(state: OverlayState): void {
  const docStyle = document.documentElement.style;
  if (state.previousOverflowValue) {
    docStyle.setProperty("overflow", state.previousOverflowValue, state.previousOverflowPriority);
  } else {
    docStyle.removeProperty("overflow");
  }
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
  const style = document.createElement("style");
  style.textContent = SHADOW_STYLE;
  shadow.append(style);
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
      const init: ViewerInitMessage = { type: VIEWER_INIT, token };
      frame.contentWindow?.postMessage(init, "*", [channel.port2]);
    },
    { once: true },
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

  const host = document.createElement("div");
  host.id = HOST_ID;
  host.style.cssText =
    "all: initial !important; position: fixed !important; inset: 0 !important; width: 100vw !important; height: 100vh !important; z-index: 2147483647 !important; display: block !important; visibility: visible !important; opacity: 1 !important; pointer-events: auto !important;";
  const shadow = host.attachShadow({ mode: "closed" });
  applyShadowStyle(shadow);

  // viewer の URL のフラグメントに、接続のトークンを入れる（ホストページは、cross-origin の iframe の URL を読めない）。
  // sandbox 属性: スクリプトだけを許す（allow-same-origin・allow-popups・allow-forms・allow-top-navigation は、与えない）。
  // マニフェストの sandbox CSP と二重にしておくことで、viewer の中のページが、別の文書へ移動できたとしても、
  // 移動先も、同じ制限を受ける。referrerPolicy: ページの URL を、送らない。
  const token = createToken();
  const abortViewer = new AbortController();
  const frame = document.createElement("iframe");
  frame.className = "frame";
  frame.setAttribute("sandbox", "allow-scripts");
  frame.referrerPolicy = "no-referrer";
  // 読み込むのは、殻（shell.html）。AI の生成物を表示する viewer.html は、殻の子フレームになる（理由は src/shell/index.ts）。
  frame.src = `${chrome.runtime.getURL("shell.html")}#${token}`;
  const connection = connectViewer(frame, token, abortViewer.signal);

  const brush = document.createElement("div");
  brush.className = "brush";

  const closeButton = document.createElement("button");
  closeButton.className = "close";
  closeButton.type = "button";
  closeButton.dataset.loading = "true";
  closeButton.textContent = "元の表示に戻す";

  const docStyle = document.documentElement.style;
  const previousOverflowValue = docStyle.getPropertyValue("overflow");
  const previousOverflowPriority = docStyle.getPropertyPriority("overflow");
  document.documentElement.append(host);
  docStyle.setProperty("overflow", "hidden", "important");

  const state: OverlayState = {
    host,
    frame,
    port: connection.port,
    brush,
    closeButton,
    previousOverflowValue,
    previousOverflowPriority,
    phase: "loading",
    animations: [],
    abortViewer,
    concealTimer: null,
    closedNotified: false,
    streamId,
    streamEnded: false,
  };

  closeButton.addEventListener("click", () => {
    if (overlay !== state) return;
    if (state.phase !== "revealing" && state.phase !== "shown") return;
    if (state.closedNotified) return;
    state.closedNotified = true;
    hideOverlay(true);
    onClosedByUser(state.streamId);
  });

  shadow.append(frame, brush, closeButton);
  overlay = state;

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

/** 残りを追記して、文書を閉じさせる。truncated は、途中で打ち切られたことを、画面に示す。 */
export function endStream(streamId: string, html: string, truncated: boolean): boolean {
  const state = activeStream(streamId);
  if (!state) return false;
  state.streamEnded = true;
  postToViewer(state, { type: VIEWER_STREAM_END, html, truncated });
  return true;
}
