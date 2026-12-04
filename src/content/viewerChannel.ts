// viewer（生成物を表示する、サンドボックスのページ）との接続。overlay.ts から分けた（#51）。
//
// 接続は、使い捨てのトークン（iframe の URL のフラグメント）と MessageChannel で行う。
// ホストページは、closed Shadow DOM の中の iframe の URL を読めず、ポートも見えないので、
// window.postMessage で割り込んだり、やりとりを覗いたりできない（手順と理由は shared/messages.ts）。
import { VIEWER_INIT, type ViewerInitMessage, type ViewerMessage, isViewerReady, parseViewerOpenLink } from "../shared/messages";

/** viewer が、ポートの上で、準備完了を返すまでの上限 */
export const VIEWER_READY_TIMEOUT_MS = 5_000;

/**
 * 使い捨てのトークン（推測できない値）。crypto.randomUUID() は、https・localhost の外（http のページ）では
 * 使えないので、乱数の列を 16 進数にする。
 */
export function createToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * viewer の中でリンクが押されたとき、新しいタブで開く。viewer は、利用者本人のクリックだけを伝える（viewer/index.ts）が、
 * ここでも、直前に、利用者の操作（ユーザーアクティベーション）があったときだけに限る。
 * noopener で、開いた先から、このページを操作させない。
 */
export function openLinkFromViewer(url: string): void {
  if (!navigator.userActivation?.isActive) return;
  window.open(url, "_blank", "noopener,noreferrer");
}

export interface ViewerConnection {
  /** viewer とのやりとりの、こちら側のポート（ホストページには、見えない） */
  port: MessagePort;
  /** viewer が、ポートの上で、準備完了を返したとき解決する。タイムアウト・中断では、拒否される。 */
  ready: Promise<void>;
}

/**
 * viewer へ接続する。iframe を、ページに追加する前に呼ぶこと（load を、取りこぼさないため）。
 * iframe の load の後、VIEWER_INIT（トークンとポート）を、1 回だけ送る。以後は、すべてポートの上。
 * openLink: viewer から、リンクを押されたと伝えられたとき、URL を開く処理（既定は、openLinkFromViewer）。
 */
export function connectViewer(
  frame: HTMLIFrameElement,
  token: string,
  signal: AbortSignal,
  openLink: (url: string) => void = openLinkFromViewer,
): ViewerConnection {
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
        if (link) openLink(link.url);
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

/** viewer へメッセージを送る。接続のときに渡したポートの上で送るので、ホストページには、見えない。 */
export function postToViewer(port: MessagePort, message: ViewerMessage): void {
  port.postMessage(message);
}
