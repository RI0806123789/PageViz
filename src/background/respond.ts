// サービスワーカーの応答（ポップアップへの JobState）。index.ts から使う。
import type { JobState } from "../shared/messages";
import { getApiKey } from "../shared/storage";
import { toErrorState } from "./jobError";

/**
 * promise の結果を sendResponse で返す（chrome.runtime.onMessage の、非同期の応答）。
 * 予期しない例外も、jobError.ts の toErrorState で作る（API キーを伏せる。#46。以前は、伏せずに、
 * エラーのメッセージをそのまま返していた）。
 */
export function respond(
  promise: Promise<JobState>,
  sendResponse: (state: JobState) => void,
  readApiKey: () => Promise<string | null> = getApiKey,
): true {
  promise.then(sendResponse).catch(async (error: unknown) => {
    const apiKey = await readApiKey().catch(() => null);
    sendResponse(toErrorState(error, apiKey ? [apiKey] : []));
  });
  return true;
}
