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

const SHADOW_STYLE = `
  :host { all: initial; }
  .frame { position: fixed; inset: 0; width: 100vw; height: 100vh; border: 0; background: #fff; }
  .close {
    position: fixed; top: 12px; right: 12px; z-index: 1;
    padding: 8px 14px; border: 0; border-radius: 999px;
    background: #1f2937; color: #fff; font: 600 13px/1 system-ui, sans-serif;
    box-shadow: 0 2px 8px rgba(0,0,0,.3); cursor: pointer;
  }
  .close:hover { background: #111827; }
`;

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

  shadow.append(style, frame, closeButton);

  const previousOverflow = document.documentElement.style.overflow;
  document.documentElement.append(host);
  document.documentElement.style.overflow = "hidden";
  overlay = { host, previousOverflow };

  try {
    await waitForViewer(frame);
    // サンドボックスページの origin は不透明なため、targetOrigin は "*" になる。
    frame.contentWindow?.postMessage({ type: VIEWER_RENDER, html }, "*");
  } catch (error) {
    // ページの CSP が拡張機能のフレームを禁じている場合など。元の表示に戻す。
    hideOverlay();
    throw error;
  }
}
