// コンテンツスクリプト。サービスワーカーが chrome.scripting.executeScript で注入する。
// 何度注入されても、リスナーは一度しか登録しない。
import type { ContentEvent, ContentRequest, ContentResponse } from "../shared/messages";
import { extractPage } from "./extract";
import { endStream, hideOverlay, isOverlayShown, pushStreamChunk, showOverlay, startStreamOverlay } from "./overlay";

declare global {
  interface Window {
    __pagevizLoaded?: boolean;
  }
}

function notifyOverlayClosed(streamId?: string): void {
  const event: ContentEvent = streamId !== undefined ? { type: "OVERLAY_CLOSED", streamId } : { type: "OVERLAY_CLOSED" };
  chrome.runtime.sendMessage(event).catch(() => {
    // サービスワーカーが応答しなくても、表示の解除自体は完了している。
  });
}

async function handle(request: ContentRequest): Promise<ContentResponse> {
  switch (request.type) {
    case "EXTRACT":
      return { ok: true, page: extractPage(document) };
    case "RENDER":
      await showOverlay(request.html, notifyOverlayClosed, request.streamId);
      return { ok: true };
    case "RENDER_START":
      await startStreamOverlay(request.streamId, request.html, notifyOverlayClosed);
      return { ok: true };
    case "RENDER_CHUNK":
      // 表示がすでに取り除かれていれば、closed を返す（サービスワーカーが、続きを送らず、生成を打ち切る）。
      return { ok: true, closed: !pushStreamChunk(request.streamId, request.html) };
    case "RENDER_END":
      return { ok: true, closed: !endStream(request.streamId, request.html, request.truncated) };
    case "RESTORE":
      // ユーザー操作による解除は逆向きの演出をつけ、SPA 遷移などの即時解除（immediate）ではすぐ取り除く。
      // streamId つきは、その処理の表示のときだけ（古い処理が、新しい処理の表示を取り除かないように）。
      if (isOverlayShown(request.streamId)) hideOverlay(!request.immediate);
      return { ok: true };
  }
}

if (!window.__pagevizLoaded) {
  window.__pagevizLoaded = true;

  chrome.runtime.onMessage.addListener((message: ContentRequest, _sender, sendResponse) => {
    handle(message)
      .then(sendResponse)
      .catch((error: unknown) => {
        const text = error instanceof Error ? error.message : String(error);
        sendResponse({ ok: false, message: text } satisfies ContentResponse);
      });
    return true; // 非同期で応答する
  });
}
