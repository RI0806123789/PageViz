// サービスワーカー。全体の処理を制御し、Gemini API との通信を担当する。
import type { BackgroundRequest, ContentEvent } from "../shared/messages";
import {
  isExtensionPageSender,
  isTopFrameContentSender,
  parseBackgroundRequest,
  parseContentEvent,
} from "../shared/messageGuard";
import { assertNever } from "../shared/guards";
import { seedDevApiKey } from "./dev-key";
import {
  cancelJob,
  getJobStateForPopup,
  handleOverlayClosed,
  handleTabRemoved,
  handleTabUpdated,
  restoreJob,
  startJob,
} from "./jobs";
import { respond } from "./respond";
import { ensureStorageAccess } from "./storageAccess";

// storage を、コンテンツスクリプト（ホストページと同じプロセス）から読み書きできないようにする（#46。storageAccess.ts）。
// サービスワーカーが起動するたびに設定する（トップレベル）。インストール・更新・ブラウザの起動のときも、念のため。
// 拒否を未処理にせず、元の Promise の失敗は保持する。START は jobs.ts を通じて同じ結果を待ち、失敗を表示する。
void ensureStorageAccess().catch(() => undefined);

// インストール・更新・再読み込みのとき（開発ビルドでのみ API キーを初期化する）
chrome.runtime.onInstalled.addListener(() => {
  void ensureStorageAccess().then(seedDevApiKey).catch(() => undefined);
});
chrome.runtime.onStartup.addListener(() => {
  void ensureStorageAccess().catch(() => undefined);
});


// 受け取るメッセージは、送信元と形を確かめてから使う（src/shared/messageGuard.ts）。確かめられないものは、無視する。
//  - START / RESTORE / CANCEL / GET_STATE: 同じ拡張機能のページ（ポップアップ・設定画面）から。tabId は 0 以上の整数
//  - OVERLAY_CLOSED: 同じ拡張機能のコンテンツスクリプトが、タブの最上位のフレームから
// （任意の tabId で、API キーを使った処理を始められたり、不正な値で状態を汚されたりしないように）
chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
  const extensionOrigin = chrome.runtime.getURL("");

  if (isExtensionPageSender(sender, chrome.runtime.id, extensionOrigin)) {
    const request: BackgroundRequest | null = parseBackgroundRequest(message);
    if (request) {
      switch (request.type) {
        case "START":
          return respond(startJob(request.tabId), sendResponse);
        case "RESTORE":
          return respond(restoreJob(request.tabId), sendResponse);
        case "CANCEL":
          return respond(cancelJob(request.tabId), sendResponse);
        case "GET_STATE":
          // 保存された状態をそのまま返さず、止まった旧サービスワーカーの「処理中」を片付けてから返す（#90）
          return respond(getJobStateForPopup(request.tabId), sendResponse);
        default:
          return assertNever(request, "ポップアップからの依頼");
      }
    }
  }

  if (isTopFrameContentSender(sender, chrome.runtime.id, extensionOrigin)) {
    // ユーザーがページ上の「元の表示に戻す」ボタンで閉じた場合。
    // 生成の途中から表示（逐次）していたときは、続きを送らず、通信も打ち切る。
    // すでに新しい処理が始まっている場合は、その状態を壊さない。
    const event: ContentEvent | null = parseContentEvent(message);
    if (event) {
      void handleOverlayClosed(sender.tab.id, event.streamId).catch(() => undefined);
    }
  }
  return false; // 受け付けないメッセージには、応答しない
});

// タブが閉じられた、またはページが移動した（SPA の URL 変化を含む）ら、そのタブの処理状態を捨てる。
// 実行中の処理も打ち切る（残すと、新しいページでの開始が妨げられ、閉じたタブの孤立状態が残る）。
chrome.tabs.onRemoved.addListener((tabId) => {
  void handleTabRemoved(tabId).catch(() => undefined);
});
// プリレンダーされたタブへの置き換えでは、onRemoved が発火しない。置き換えられた（消えた）側のタブの処理を片付ける。
chrome.tabs.onReplaced.addListener((_addedTabId, removedTabId) => {
  void handleTabRemoved(removedTabId).catch(() => undefined);
});
chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  void handleTabUpdated(tabId, changeInfo).catch(() => undefined);
});
