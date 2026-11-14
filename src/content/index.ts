// コンテンツスクリプト。サービスワーカーが chrome.scripting.executeScript で注入する。
// 何度注入されても、リスナーは一度しか登録しない。
import type { ContentEvent, ContentRequest, ContentResponse } from "../shared/messages";
import { extractPage } from "./extract";
import { hideOverlay, isOverlayShown, showOverlay } from "./overlay";

declare global {
  interface Window {
    __pagevizLoaded?: boolean;
  }
}

function notifyOverlayClosed(): void {
  const event: ContentEvent = { type: "OVERLAY_CLOSED" };
  chrome.runtime.sendMessage(event).catch(() => {
    // サービスワーカーが応答しなくても、表示の解除自体は完了している。
  });
}

async function handle(request: ContentRequest): Promise<ContentResponse> {
  switch (request.type) {
    case "EXTRACT":
      return { ok: true, page: extractPage(document) };
    case "RENDER":
      await showOverlay(request.html, notifyOverlayClosed);
      return { ok: true };
    case "RESTORE":
      // ユーザー操作による解除なので、結果を下から上へ引き戻す演出をつける。
      if (isOverlayShown()) hideOverlay(true);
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
