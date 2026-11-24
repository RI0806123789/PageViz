// サービスワーカー。全体の処理を制御し、Gemini API との通信を担当する。
import type { BackgroundRequest, ContentEvent } from "../shared/messages";
import { getJobState, setJobState } from "../shared/storage";
import { seedDevApiKey } from "./dev-key";
import { abortRunningJob, cancelJob, restoreJob, startJob } from "./jobs";

// インストール・更新・再読み込みのとき（開発ビルドでのみ API キーを初期化する）
chrome.runtime.onInstalled.addListener(() => {
  void seedDevApiKey();
});

chrome.runtime.onMessage.addListener(
  (message: BackgroundRequest | ContentEvent, sender, sendResponse) => {
    switch (message.type) {
      case "START":
        startJob(message.tabId).then(sendResponse);
        return true; // 非同期で応答する
      case "RESTORE":
        restoreJob(message.tabId).then(sendResponse);
        return true;
      case "CANCEL":
        cancelJob(message.tabId).then(sendResponse);
        return true;
      case "GET_STATE":
        getJobState(message.tabId).then(sendResponse);
        return true;
      case "OVERLAY_CLOSED": {
        // ユーザーがページ上の「元の表示に戻す」ボタンで閉じた場合
        const tabId = sender.tab?.id;
        if (tabId !== undefined) void setJobState(tabId, { status: "idle" });
        return false;
      }
    }
  },
);

// タブが閉じられた、またはページが移動したら、そのタブの処理状態を捨てる。
// 実行中の処理も打ち切る（残すと、新しいページでの開始が妨げられる）。
chrome.tabs.onRemoved.addListener((tabId) => {
  abortRunningJob(tabId);
  void setJobState(tabId, { status: "idle" });
});
chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status !== "loading") return;
  abortRunningJob(tabId);
  void setJobState(tabId, { status: "idle" });
});
