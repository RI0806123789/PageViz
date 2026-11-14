// ポップアップ / サービスワーカー / コンテンツスクリプト間のメッセージ定義。

export type ErrorCode =
  | "NO_CONSENT" // 同意が未取得（ポップアップが同意画面を出す）
  | "NO_API_KEY" // API キー未設定（ポップアップが設定画面へ誘導する）
  | "UNSUPPORTED_PAGE" // chrome:// など拡張機能が動作しないページ
  | "EMPTY_PAGE" // 本文がほとんどない
  | "EXTRACT_FAILED"
  | "API_ERROR"
  | "TIMEOUT"
  | "RENDER_FAILED"
  | "UNKNOWN";

export type JobState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "done" }
  | { status: "error"; code: ErrorCode; message: string };

// ポップアップ → サービスワーカー
export type BackgroundRequest =
  | { type: "START"; tabId: number }
  | { type: "RESTORE"; tabId: number }
  | { type: "GET_STATE"; tabId: number };

// コンテンツスクリプト → サービスワーカー
export type ContentEvent = { type: "OVERLAY_CLOSED" };

// サービスワーカー → コンテンツスクリプト
export type ContentRequest =
  | { type: "EXTRACT" }
  | { type: "RENDER"; html: string }
  | { type: "RESTORE" };

export interface ExtractedPage {
  title: string;
  url: string;
  text: string;
  truncated: boolean;
}

export type ContentResponse =
  | { ok: true; page?: ExtractedPage }
  | { ok: false; message: string };

// コンテンツスクリプト ⇔ サンドボックス表示ページ（viewer）
export const VIEWER_READY = "PAGEVIZ_VIEWER_READY";
export const VIEWER_RENDER = "PAGEVIZ_VIEWER_RENDER";

export const jobStorageKey = (tabId: number): string => `job:${tabId}`;
