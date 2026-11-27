// サービスワーカー。全体の処理を制御し、Gemini API との通信を担当する。
import type { BackgroundRequest, ContentEvent, JobState } from "../shared/messages";
import { getJobState } from "../shared/storage";
import { seedDevApiKey } from "./dev-key";
import {
  cancelJob,
  handleOverlayClosed,
  handleTabRemoved,
  handleTabUpdated,
  restoreJob,
  startJob,
} from "./jobs";

// インストール・更新・再読み込みのとき（開発ビルドでのみ API キーを初期化する）
chrome.runtime.onInstalled.addListener(() => {
  void seedDevApiKey().catch(() => undefined);
});

function respond(promise: Promise<JobState>, sendResponse: (state: JobState) => void): true {
  promise.then(sendResponse).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    sendResponse({ status: "error", code: "UNKNOWN", message: `予期しないエラーが発生しました: ${message}` });
  });
  return true;
}

chrome.runtime.onMessage.addListener(
  (message: BackgroundRequest | ContentEvent, sender, sendResponse) => {
    switch (message.type) {
      case "START":
        return respond(startJob(message.tabId), sendResponse);
      case "RESTORE":
        return respond(restoreJob(message.tabId), sendResponse);
      case "CANCEL":
        return respond(cancelJob(message.tabId), sendResponse);
      case "GET_STATE":
        return respond(getJobState(message.tabId), sendResponse);
      case "OVERLAY_CLOSED": {
        // ユーザーがページ上の「元の表示に戻す」ボタンで閉じた場合。
        // 生成の途中から表示（逐次）していたときは、続きを送らず、通信も打ち切る。
        // すでに新しい処理が始まっている場合は、その状態を壊さない。
        const tabId = sender.tab?.id;
        if (tabId !== undefined) {
          void handleOverlayClosed(tabId, message.streamId).catch(() => undefined);
        }
        return false;
      }
    }
  },
);

// タブが閉じられた、またはページが移動した（SPA の URL 変化を含む）ら、そのタブの処理状態を捨てる。
// 実行中の処理も打ち切る（残すと、新しいページでの開始が妨げられ、閉じたタブの孤立状態が残る）。
chrome.tabs.onRemoved.addListener((tabId) => {
  void handleTabRemoved(tabId).catch(() => undefined);
});
chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  void handleTabUpdated(tabId, changeInfo).catch(() => undefined);
});
