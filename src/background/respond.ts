// サービスワーカーの応答（ポップアップへの JobState）。index.ts から使う。
import type { JobState } from "../shared/messages";
import { getApiKey } from "../shared/storage";
import { errorState, toErrorState } from "./jobError";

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
  const safeError = async (error: unknown): Promise<JobState> => {
    try {
      const apiKey = await readApiKey();
      return toErrorState(error, apiKey ? [apiKey] : []);
    } catch {
      return errorState("UNKNOWN", "予期しないエラーが発生しました。");
    }
  };
  // 応答先が閉じている場合は再送しない。
  void promise.catch(safeError).then(sendResponse).catch(() => undefined);
  return true;
}
