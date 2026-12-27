// API キーの形式の確認（chrome.* にも DOM にも触れない）。
//
// キーは、HTTP ヘッダー（x-goog-api-key）として送る。印字可能な ASCII 以外（全角文字・途中の空白・改行）が混ざると、
// fetch が、通信する前に TypeError を投げる。呼び出し側がそれを「ネットワークエラー」と取り違えないよう、
// 送る前に、ここで確かめる（設定画面のモデル一覧の取得と、図解の生成の、両方で使う）。

// HTTP ヘッダーとして安全に送れる、印字可能な ASCII 文字（U+0021〜U+007E）だけ。
const VALID_HEADER_KEY = /^[\x21-\x7e]+$/;

export const INVALID_API_KEY_FORMAT_MESSAGE = "API キーが無効です。空白や全角文字が含まれていないか確認してください。";

/** キー（前後の空白を除いたもの）が、ヘッダーとして送れる形か。 */
export function isValidApiKeyFormat(apiKey: unknown): apiKey is string {
  return typeof apiKey === "string" && VALID_HEADER_KEY.test(apiKey);
}

/** 前後の空白を除き、ヘッダーに送れないキーなら null を返す。 */
export function normalizeApiKey(apiKey: unknown): string | null {
  const key = typeof apiKey === "string" ? apiKey.trim() : "";
  return isValidApiKeyFormat(key) ? key : null;
}
