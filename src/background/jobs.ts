// 「ページを図解する」1回分の処理の、chrome.* との結線（#51）。
// 制御の本体は jobCoordinator.ts（chrome.* にも、モジュールの外の状態にも触れない）。ここは、保存・タブ・
// 通信・生成を実際の実装に結びつけ、サービスワーカー全体で 1 つの制御（coordinator）を作って、公開するだけ。
// エラーの型・状態の作り方は jobError.ts。
import type { ContentRequest, ContentResponse } from "../shared/messages";
import { parseContentResponse } from "../shared/messageGuard";
import { getApiKey, getJobState, getSettings, hasConsent, setJobState } from "../shared/storage";
import { generateArtifact } from "./gemini";
import { type JobDeps, createJobCoordinator } from "./jobCoordinator";
import { ensureStorageAccess } from "./storageAccess";

// 図解を表示したページの URL（# 以前）。サービスワーカーが止まって、メモリの記録が失われた後でも、
// 「表示中のページと同じページ内の移動（#hash）か」を見分けるために、storage.session にも置く。
// 状態が done のときだけ参照するので、古い値が残っていても害はない（次の done で上書きする）。
const pageUrlKey = (tabId: number): string => `jobUrl:${tabId}`;

async function sendToTab(tabId: number, request: ContentRequest): Promise<ContentResponse> {
  // コンテンツスクリプトの応答は、型の宣言を信用せず、実行時に形を確かめる（src/shared/messageGuard.ts）。
  const raw: unknown = await chrome.tabs.sendMessage(tabId, request);
  if (raw === undefined || raw === null) return { ok: false, message: "ページから応答がありませんでした。" };
  return parseContentResponse(raw) ?? { ok: false, message: "ページからの応答の形式が正しくありません。" };
}

const chromeDeps: JobDeps = {
  ensureStorageAccess,
  getJobState,
  setJobState,
  loadPageUrl: async (tabId) => {
    const key = pageUrlKey(tabId);
    const stored = await chrome.storage.session.get(key);
    const value = stored[key];
    return typeof value === "string" ? value : undefined;
  },
  savePageUrl: (tabId, url) => chrome.storage.session.set({ [pageUrlKey(tabId)]: url }),
  removePageUrl: (tabId) => chrome.storage.session.remove(pageUrlKey(tabId)),
  hasConsent,
  getApiKey,
  getModel: async () => (await getSettings()).model,
  getTabUrl: (tabId) =>
    chrome.tabs.get(tabId).then(
      (tab) => tab?.url,
      () => undefined,
    ),
  injectContentScript: async (tabId) => {
    await chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
  },
  sendToTab,
  generateArtifact,
  // 1 回の処理の識別子。暗号論的な乱数（UUID）を使う（Math.random は、予測できる）。
  // 表示の取り除き（RESTORE）や、古い処理の送信の無視は、これが一致するかで決まる。
  createStreamId: (tabId) => `${tabId}-${crypto.randomUUID()}`,
  now: () => Date.now(),
};

// 処理の状態（実行中の処理・世代番号・閉じたタブなど）は、このサービスワーカーで 1 つ。
// サービスワーカーが再起動すると、モジュールが読み込み直されて、空から始まる（storage.session の状態は残る）。
const coordinator = createJobCoordinator(chromeDeps);

export const startJob = coordinator.startJob;
export const abortRunningJob = coordinator.abortRunningJob;
export const cancelJob = coordinator.cancelJob;
export const getJobStateForPopup = coordinator.getState;
export const restoreJob = coordinator.restoreJob;
export const handleOverlayClosed = coordinator.handleOverlayClosed;
export const handleTabRemoved = coordinator.handleTabRemoved;
export const handleTabUpdated = coordinator.handleTabUpdated;
