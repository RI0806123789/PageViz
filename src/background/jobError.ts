// 処理（jobs）のエラーと、状態の値の作り方。chrome.* に触れない。
import { redactSecrets } from "../shared/geminiError";
import type { ErrorCode, JobState } from "../shared/messages";
import { safeString } from "../shared/text";
import { GeminiError } from "./gemini";

export class JobError extends Error {
  readonly code: ErrorCode;

  constructor(code: ErrorCode, message: string) {
    super(message);
    this.name = "JobError";
    this.code = code;
  }
}

export function errorState(code: ErrorCode, message: string): JobState {
  return { status: "error", code, message };
}

// 「このページでは実行できない」の文言（#96。前提の確認・注入・抽出の結果の確認で共通）。
export const UNSUPPORTED_PAGE_MESSAGE = "このページでは PageViz を実行できません。";

// 利用者に見せる（storage.session に保存する）エラーの状態。メッセージには、API キーが混ざらないよう、すべて、伏せ字を通す
// （予期しない例外のメッセージは、どこから来るか分からない。API 由来のメッセージも、二重に通す）。
export function toErrorState(error: unknown, secrets: string[] = []): JobState {
  if (error instanceof JobError || error instanceof GeminiError) {
    return errorState(error.code, redactSecrets(error.message, secrets));
  }
  const message = safeString(error instanceof Error ? error.message : error);
  return errorState("UNKNOWN", redactSecrets(`予期しないエラーが発生しました: ${message}`, secrets));
}
