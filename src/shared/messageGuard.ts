// chrome.runtime.onMessage で受け取るメッセージの、送信元と中身の検証（純粋な関数。chrome.* に触れない）。
//
// 受け取る側は、TypeScript の型だけでは、実行時に何が届くかを保証できない。同じ拡張機能のコンテンツスクリプトが
// 注入されたタブや、侵害されたレンダラが、任意の tabId で START（API キーを使った課金と処理）・CANCEL・GET_STATE を
// 送れたり、null や不正な tabId で例外・「job:undefined」の汚染を起こせたりしないよう、
//   1. 送信元が、期待する種類か（拡張機能のページ / コンテンツスクリプト / サービスワーカー）
//   2. メッセージの形が正しいか（型・tabId が 0 以上の整数・文字列の長さ）
// を確かめて、満たすものだけを、型のついた値にして返す。満たさなければ、null。
//
// 送信元の判定は、sender.tab の有無ではなく、拡張機能のオリジン（chrome-extension://<id>/）で行う。
// popup.html は、E2E ではタブとして開かれ、sender.tab が付くため。
import { isRecord } from "./guards";
import type { BackgroundRequest, ContentEvent, ContentRequest, ContentResponse } from "./messages";

/** chrome.runtime.MessageSender のうち、検証に使う部分（テストで、同じ形の値を作れるように）。 */
export interface MessageSenderLike {
  id?: string;
  url?: string;
  tab?: { id?: number };
  frameId?: number;
}

// streamId は、サービスワーカーが作る短い文字列（<tabId>-<UUID>。jobs.ts の createStreamId）。異常に長いものは受け付けない。
const MAX_STREAM_ID_CHARS = 200;

/** タブの ID は、0 以上の整数。 */
export const isTabId = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0;

const isStreamId = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= MAX_STREAM_ID_CHARS;

// ---------- 送信元 ----------

/**
 * 同じ拡張機能のページ（ポップアップ・設定画面）から送られたか。
 * 拡張機能のオリジンで判定する（コンテンツスクリプトの sender.url は、注入先のページの URL になるので、区別できる）。
 */
export function isExtensionPageSender(sender: MessageSenderLike, extensionId: string, extensionOrigin: string): boolean {
  return sender.id === extensionId && typeof sender.url === "string" && sender.url.startsWith(extensionOrigin);
}

/**
 * 同じ拡張機能のコンテンツスクリプトが、タブの最上位のフレームから送ったか。
 * 重ねた表示（オーバーレイ）は、最上位の文書にだけある。拡張機能のページ（popup.html をタブで開いた場合など）は、除く。
 */
export function isTopFrameContentSender(sender: MessageSenderLike, extensionId: string, extensionOrigin: string): sender is MessageSenderLike & { tab: { id: number }; frameId: 0 } {
  return (
    sender.id === extensionId &&
    isTabId(sender.tab?.id) &&
    sender.frameId === 0 &&
    !(typeof sender.url === "string" && sender.url.startsWith(extensionOrigin))
  );
}

/**
 * コンテンツスクリプトが、同じ拡張機能のサービスワーカー（などの、タブに属さない拡張機能の文脈）から受け取ったか。
 * ページ内のほかのスクリプトは、chrome.runtime.sendMessage で届かない。ここは、多層防御。
 */
export function isTrustedBackgroundSender(sender: MessageSenderLike, extensionId: string): boolean {
  return sender.id === extensionId && sender.tab === undefined;
}

// ---------- 中身 ----------

/** ポップアップ → サービスワーカーの依頼。形が正しくなければ null。 */
export function parseBackgroundRequest(message: unknown): BackgroundRequest | null {
  if (!isRecord(message)) return null;
  const { type, tabId } = message;
  if (!isTabId(tabId)) return null;
  switch (type) {
    case "START":
    case "RESTORE":
    case "CANCEL":
    case "GET_STATE":
      return { type, tabId };
    default:
      return null;
  }
}

/** コンテンツスクリプト → サービスワーカーの通知。形が正しくなければ null。 */
export function parseContentEvent(message: unknown): ContentEvent | null {
  if (!isRecord(message) || message.type !== "OVERLAY_CLOSED") return null;
  if (message.streamId === undefined) return { type: "OVERLAY_CLOSED" };
  return isStreamId(message.streamId) ? { type: "OVERLAY_CLOSED", streamId: message.streamId } : null;
}

/** サービスワーカー → コンテンツスクリプトの依頼。形が正しくなければ null。 */
export function parseContentRequest(message: unknown): ContentRequest | null {
  if (!isRecord(message)) return null;
  const { type, html, streamId, truncated, immediate } = message;
  switch (type) {
    case "EXTRACT":
    case "PING":
      return { type };
    case "RENDER":
      if (typeof html !== "string") return null;
      if (streamId === undefined) return { type, html };
      return isStreamId(streamId) ? { type, html, streamId } : null;
    case "RENDER_START":
    case "RENDER_CHUNK":
      return typeof html === "string" && isStreamId(streamId) ? { type, html, streamId } : null;
    case "RENDER_END":
      return typeof html === "string" && isStreamId(streamId) && typeof truncated === "boolean"
        ? { type, html, streamId, truncated }
        : null;
    case "RESTORE": {
      if (streamId !== undefined && !isStreamId(streamId)) return null;
      if (immediate !== undefined && typeof immediate !== "boolean") return null;
      return {
        type,
        ...(streamId !== undefined ? { streamId } : {}),
        ...(immediate !== undefined ? { immediate } : {}),
      };
    }
    default:
      return null;
  }
}

/**
 * コンテンツスクリプト → サービスワーカーの応答。形が正しくなければ null。
 * 応答は、ホストページと同じプロセスで動くコンテンツスクリプトが作るので、型の宣言を信用せず、実行時に確かめる。
 * 余計なプロパティは捨てて、ContentResponse の形だけの、新しい値を返す。
 */
export function parseContentResponse(message: unknown): ContentResponse | null {
  if (!isRecord(message)) return null;
  if (message.ok === false) {
    return typeof message.message === "string" ? { ok: false, message: message.message } : null;
  }
  if (message.ok !== true) return null;
  if ("page" in message) {
    const { page } = message;
    if (!isRecord(page)) return null;
    const { title, url, text, truncated } = page;
    return typeof title === "string" && typeof url === "string" && typeof text === "string" && typeof truncated === "boolean"
      ? { ok: true, page: { title, url, text, truncated } }
      : null;
  }
  const { closed } = message;
  if (closed === undefined) return { ok: true };
  return typeof closed === "boolean" ? { ok: true, closed } : null;
}
