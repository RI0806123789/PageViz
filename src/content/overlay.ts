// アーティファクトの上書き表示。
// 元のページには一切手を加えず、全画面のオーバーレイを重ねる。
// 解除はオーバーレイを取り除くだけなので、元の表示は必ず復元できる。
// AI が生成した HTML/JS は、拡張機能のサンドボックスページ（viewer.html）の中で
// 実行する。viewer はページとも拡張機能 API とも切り離され、ネットワークも使えない。
import { VIEWER_READY, VIEWER_RENDER } from "../shared/messages";

const HOST_ID = "pageviz-root";
const VIEWER_READY_TIMEOUT_MS = 5_000;

interface OverlayState {
  host: HTMLElement;
  previousOverflow: string;
}

let overlay: OverlayState | null = null;

export function isOverlayShown(): boolean {
  return overlay !== null;
}

export function hideOverlay(): void {
  if (!overlay) return;
  overlay.host.remove();
  document.documentElement.style.overflow = overlay.previousOverflow;
  overlay = null;
}

// 切り替えのアニメーション: 結果を上から下へ塗り替えるように見せる。
// 結果の画面（iframe）を上端から下端へ向けて少しずつ見せ（クリップ）、その縁に光る「筆」を走らせる。
// 緩急は「ぬるっと始まり、ぬるっと止まる」形にする（弾ませない）。
const REVEAL_MS = 1400;
const REVEAL_EASING = "cubic-bezier(0.45, 0, 0.2, 1)";
const BRUSH_HEIGHT_PX = 96;

const SHADOW_STYLE = `
  :host { all: initial; }
  /* 結果が届くまでは完全に隠し、元のページをそのまま見せる（白い画面を一瞬かぶせない）。 */
  .frame {
    position: fixed; inset: 0; width: 100vw; height: 100vh; border: 0; background: #fff;
    clip-path: inset(0 0 100% 0);
  }
  .brush {
    position: fixed; top: 0; left: 0; right: 0; height: ${BRUSH_HEIGHT_PX}px;
    pointer-events: none; opacity: 0; z-index: 1;
    background: linear-gradient(to bottom,
      rgba(99, 102, 241, 0) 0%,
      rgba(99, 102, 241, 0.16) 36%,
      rgba(165, 180, 252, 0.6) 48.5%,
      rgba(255, 255, 255, 0.95) 50%,
      rgba(165, 180, 252, 0.45) 51.5%,
      rgba(99, 102, 241, 0.1) 70%,
      rgba(99, 102, 241, 0) 100%);
  }
  .close {
    position: fixed; top: 12px; right: 12px; z-index: 2;
    padding: 8px 14px; border: 0; border-radius: 999px;
    background: #1f2937; color: #fff; font: 600 13px/1 system-ui, sans-serif;
    box-shadow: 0 2px 8px rgba(0,0,0,.3); cursor: pointer;
  }
  .close:hover { background: #111827; }
`;

// 結果を上から下へ塗り替えるように表示する。アニメーションの完了は待たない
// （タブが裏にあっても、呼び出し元の処理を止めないため）。
function playReveal(frame: HTMLIFrameElement, brush: HTMLElement): void {
  const settle = (): void => {
    frame.style.clipPath = "none"; // 以降は通常の表示（クリップなし）
    brush.remove();
  };

  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (reduceMotion || typeof frame.animate !== "function") {
    settle();
    return;
  }

  const timing: KeyframeAnimationOptions = { duration: REVEAL_MS, easing: REVEAL_EASING, fill: "both" };
  const half = BRUSH_HEIGHT_PX / 2;

  const wipe = frame.animate(
    [{ clipPath: "inset(0 0 100% 0)" }, { clipPath: "inset(0 0 0 0)" }],
    timing,
  );
  // 筆の中心が、結果の見えている下端に重なるように動かす（同じ長さ・同じ緩急）。
  brush.animate(
    [
      { transform: `translateY(-${half}px)`, opacity: 0, offset: 0 },
      { opacity: 1, offset: 0.08 },
      { opacity: 1, offset: 0.92 },
      { transform: `translateY(calc(100vh - ${half}px))`, opacity: 0, offset: 1 },
    ],
    timing,
  );

  const finish = (): void => {
    settle();
    wipe.cancel();
  };
  wipe.finished.then(finish, finish);
}

function waitForViewer(frame: HTMLIFrameElement): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      window.removeEventListener("message", onMessage);
      reject(new Error("表示用ページの読み込みがタイムアウトしました。"));
    }, VIEWER_READY_TIMEOUT_MS);

    function onMessage(event: MessageEvent): void {
      if (event.source !== frame.contentWindow) return;
      if ((event.data as { type?: string } | null)?.type !== VIEWER_READY) return;
      window.clearTimeout(timer);
      window.removeEventListener("message", onMessage);
      resolve();
    }
    window.addEventListener("message", onMessage);
  });
}

export async function showOverlay(html: string, onClosedByUser: () => void): Promise<void> {
  hideOverlay();

  const host = document.createElement("div");
  host.id = HOST_ID;
  host.style.cssText = "all: initial; position: fixed; inset: 0; z-index: 2147483647;";
  const shadow = host.attachShadow({ mode: "closed" });

  const style = document.createElement("style");
  style.textContent = SHADOW_STYLE;

  const frame = document.createElement("iframe");
  frame.className = "frame";
  frame.src = chrome.runtime.getURL("viewer.html");

  const closeButton = document.createElement("button");
  closeButton.className = "close";
  closeButton.type = "button";
  closeButton.textContent = "元の表示に戻す";
  closeButton.addEventListener("click", () => {
    hideOverlay();
    onClosedByUser();
  });

  const brush = document.createElement("div");
  brush.className = "brush";

  shadow.append(style, frame, brush, closeButton);

  const previousOverflow = document.documentElement.style.overflow;
  document.documentElement.append(host);
  document.documentElement.style.overflow = "hidden";
  overlay = { host, previousOverflow };

  try {
    await waitForViewer(frame);
    // サンドボックスページの origin は不透明なため、targetOrigin は "*" になる。
    frame.contentWindow?.postMessage({ type: VIEWER_RENDER, html }, "*");
    playReveal(frame, brush);
  } catch (error) {
    // ページの CSP が拡張機能のフレームを禁じている場合など。元の表示に戻す。
    hideOverlay();
    throw error;
  }
}
