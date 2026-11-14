// 実行ボタンの表示名。設計書では空欄だったため、仮の名称。
export const ACTION_LABEL = "ページを図解する";

// 既定の Gemini モデル。設定画面から変更できる。
export const DEFAULT_MODEL = "gemini-flash-latest";

export const GEMINI_ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/models";

// Gemini API 呼び出しのタイムアウト（ミリ秒）。性能目標は約10秒だが、
// 長文では超えうるため、失敗とみなすまでの上限は余裕を持たせる。
export const API_TIMEOUT_MS = 60_000;

// 「処理中」のまま、これだけ時間が経った状態は、止まったものとみなして無視する。
// （API のタイムアウト + 抽出・表示の余裕。サービスワーカーが途中で止まった場合の保険）
export const STALE_JOB_MS = API_TIMEOUT_MS + 60_000;

// Gemini へ送る本文の最大文字数。超えた分は切り捨てる。
export const MAX_PAGE_CHARS = 60_000;

// 本文がこれより短いページは、図解する意味がないため処理しない。
export const MIN_PAGE_CHARS = 100;

// 同意文面を変更したときに上げる。上げると再同意が必要になる。
export const CONSENT_VERSION = 1;

// 拡張機能が動作しないページ（URL スキームと Chrome ウェブストア）
export const SUPPORTED_URL_PATTERN = /^https?:\/\//i;
export const BLOCKED_URL_PATTERNS: RegExp[] = [
  /^https:\/\/chromewebstore\.google\.com\//i,
  /^https:\/\/chrome\.google\.com\/webstore/i,
];
