// コンテンツスクリプト。サービスワーカーが chrome.scripting.executeScript で注入する。
// 何度注入されても、リスナーは一度しか登録しない。
import { assertNever } from "../shared/guards";
import type { ContentEvent, ContentRequest, ContentResponse } from "../shared/messages";
import { isTrustedBackgroundSender, parseContentRequest } from "../shared/messageGuard";
import { extractPage } from "./extract";
import { endStream, hideOverlay, isOverlayShown, pushStreamChunk, showOverlay, startStreamOverlay } from "./overlay";

// 重複注入の印。window の「自分のプロパティ」として持つ（#46）。
// window.__pagevizLoaded を読むだけだと、ホストページの <div id="__pagevizLoaded"> が、名前つきアクセスで
// 要素（truthy）として見え、リスナーを登録せずに終わった（PageViz が、そのページで動かなくなった）。
// 名前つきアクセスの値は、window のプロトタイプの側にあるので、Object.hasOwn では、見えない。
const LOADED_FLAG = "__pagevizLoaded";

function markLoaded(): boolean {
  if (Object.hasOwn(window, LOADED_FLAG)) return false;
  Object.defineProperty(window, LOADED_FLAG, { value: true, configurable: false, enumerable: false, writable: false });
  return true;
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
    case "PING":
      return { ok: true };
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
    default:
      return assertNever(request, "サービスワーカーからの依頼");
  }
}

if (markLoaded()) {

  // 受け取る依頼は、同じ拡張機能のサービスワーカーから、正しい形のものだけ（src/shared/messageGuard.ts）。
  // それ以外は、無視する（ページを操作せず、応答もしない）。
  chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
    if (!isTrustedBackgroundSender(sender, chrome.runtime.id)) return false;
    const request = parseContentRequest(message);
    if (!request) {
      sendResponse({ ok: false, message: "不正な依頼を受け取りました。" } satisfies ContentResponse);
      return false;
    }
    handle(request)
      .then(sendResponse)
      .catch((error: unknown) => {
        const text = error instanceof Error ? error.message : String(error);
        sendResponse({ ok: false, message: text } satisfies ContentResponse);
      });
    return true; // 非同期で応答する
  });
}
